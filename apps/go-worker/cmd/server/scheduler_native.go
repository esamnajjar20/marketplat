package main

import (
	"context"
	"database/sql"
	"fmt"
	"os"
	"time"

	"marketplat/apps/go-worker/internal/appointmentreminders"
	"marketplat/apps/go-worker/internal/authtokenretention"
	"marketplat/apps/go-worker/internal/mediacleanup"
	"marketplat/apps/go-worker/internal/observability"
	"marketplat/apps/go-worker/internal/requestexpiry"
	"marketplat/apps/go-worker/internal/sellerresponse"
)

// nativeScheduledJob is a scheduled job that Go executes itself instead of
// delegating to the Express script adapter.
//
// Only jobs with NO Express-owned post-commit effects (SSE publish, unread
// cache refresh, ads cache bump, edge purge) may be listed here. Those effects
// live in the Express wrapper scripts, so a job that needs them must keep going
// through invokeAPIScheduledJob. Jobs whose retention window is read from the
// Express environment (failed-task and analytics retention) are also excluded
// so the policy cannot drift between two services' env vars.
type nativeScheduledJob struct {
	lockID  int64
	label   string
	timeout time.Duration
	// ready reports whether Go has everything it needs to run the job
	// (for example Cloudinary credentials). A job that is not ready is
	// delegated to the Express adapter exactly as before.
	ready func() bool
	run   func(ctx context.Context, conn *sql.Conn, now time.Time) (any, error)
}

func (s *server) nativeScheduledJobs() map[string]nativeScheduledJob {
	return map[string]nativeScheduledJob{
		"report:cleanup-tokens": {
			lockID: authTokenRetentionLockID, label: "auth token retention", timeout: maintenanceJobTimeout,
			run: func(ctx context.Context, conn *sql.Conn, now time.Time) (any, error) {
				return authtokenretention.Run(ctx, conn, authtokenretention.DefaultBatchSize, now)
			},
		},
		"report:seller-response-metrics": {
			lockID: sellerResponseMetricsLockID, label: "seller response metrics", timeout: defaultLockedJobTimeout,
			run: func(ctx context.Context, conn *sql.Conn, now time.Time) (any, error) {
				return sellerresponse.Run(ctx, conn, now, sellerresponse.DefaultWindowDays)
			},
		},
		"report:expire-open-requests": {
			lockID: openRequestExpiryLockID, label: "expire open requests", timeout: defaultLockedJobTimeout,
			run: func(ctx context.Context, conn *sql.Conn, now time.Time) (any, error) {
				return requestexpiry.Run(ctx, conn, requestexpiry.DefaultBatchSize, now)
			},
		},
		// Opt-in: needs the Go push-dispatch worker (the notifications it creates
		// carry durable push intents) and the API callback for live fan-out.
		"report:appointment-reminders": {
			lockID: appointmentreminders.AdvisoryLockID, label: "appointment reminders", timeout: 10 * time.Minute,
			ready: func() bool {
				return os.Getenv("GO_WORKER_APPOINTMENT_REMINDERS_ENABLED") == "true" && s.pushDispatchEnabled && s.apiBaseURL != ""
			},
			run: func(ctx context.Context, conn *sql.Conn, now time.Time) (any, error) {
				result, err := appointmentreminders.Run(ctx, conn, now)
				if err != nil {
					return result, err
				}
				s.publishCreatedNotificationIDs(ctx, result.NotificationIDs)
				return result, nil
			},
		},
		"report:cleanup-media-assets": {
			lockID: mediaCleanupLockID, label: "cleanup queued Cloudinary media", timeout: 8 * time.Minute,
			ready: func() bool { return s.cloudinary != nil && s.cloudinary.Configured() },
			run: func(ctx context.Context, conn *sql.Conn, now time.Time) (any, error) {
				return mediacleanup.Run(ctx, conn, s.cloudinary, mediacleanup.DefaultBatchSize, now)
			},
		},
	}
}

// runLockedJobDirect is the non-HTTP twin of executeLockedJob: local gate,
// dedicated connection, advisory lock, run with a deadline, unlock, close.
// ran is false (with a nil error) when another runner owns the lock.
func (s *server) runLockedJobDirect(ctx context.Context, job lockedJob) (result any, ran bool, err error) {
	releaseGate, gateAcquired := s.tryLocalJobGate(job.lockID)
	if !gateAcquired {
		return nil, false, nil
	}
	conn, err := s.db.Conn(ctx)
	if err != nil {
		releaseGate()
		return nil, false, fmt.Errorf("database unavailable: %w", err)
	}
	var acquired bool
	if err := conn.QueryRowContext(ctx, `SELECT pg_try_advisory_lock($1)`, job.lockID).Scan(&acquired); err != nil {
		_ = conn.Close()
		releaseGate()
		return nil, false, fmt.Errorf("could not acquire job lock: %w", err)
	}
	if !acquired {
		_ = conn.Close()
		releaseGate()
		return nil, false, nil
	}
	lock := &heldJobLock{conn: conn, lockID: job.lockID, name: job.name, logger: s.logger, locked: true, releaseGate: releaseGate}
	defer lock.close()

	runCtx, cancel := context.WithTimeout(ctx, job.timeout)
	startedAt := time.Now()
	result, err = job.run(runCtx, lock.conn)
	cancel()
	observability.RecordJob(job.name, err == nil, time.Since(startedAt))
	lock.unlock()
	return result, true, err
}

// runNativeScheduledJob returns handled=true when the scheduler should treat
// the job as finished (success, or skipped because another runner holds the
// lock) and handled=false when the caller must fall back to the Express adapter.
func (s *server) runNativeScheduledJob(ctx context.Context, name, dateKey string) (handled bool, err error) {
	job, ok := s.nativeScheduledJobs()[name]
	if !ok || (job.ready != nil && !job.ready()) {
		return false, nil
	}
	result, ran, runErr := s.runLockedJobDirect(ctx, lockedJob{lockID: job.lockID, name: job.label, timeout: job.timeout, run: func(ctx context.Context, conn *sql.Conn) (any, error) {
		return job.run(ctx, conn, time.Now().UTC())
	}})
	if runErr != nil {
		s.logger.Warn("Go native scheduled job failed; delegating to Express adapter", "jobName", name, "scheduledFor", dateKey, "error", runErr)
		return false, nil
	}
	if !ran {
		s.logger.Info("Go native scheduled job skipped; another runner owns its advisory lock", "jobName", name, "scheduledFor", dateKey)
		return true, nil
	}
	s.logger.Info("Go native scheduled job completed", "jobName", name, "scheduledFor", dateKey, "result", result)
	return true, nil
}

// publishCreatedNotificationIDs asks Express to run the live fan-out (SSE,
// unread cache) for notifications Go already committed. Failures are logged
// only: the rows and push intents are durable and the client refetches.
func (s *server) publishCreatedNotificationIDs(ctx context.Context, ids []string) {
	const chunk = 200
	for start := 0; start < len(ids); start += chunk {
		end := start + chunk
		if end > len(ids) {
			end = len(ids)
		}
		publishCtx, cancel := context.WithTimeout(ctx, 6*time.Second)
		err := s.publishInventoryNotifications(publishCtx, s.apiBaseURL, ids[start:end])
		cancel()
		if err != nil {
			s.logger.Warn("notifications committed but live fan-out failed", "error", err, "notifications", end-start)
		}
	}
}
