package main

import (
	"context"
	"database/sql"
	"fmt"
	"os"
	"time"

	"marketplat/apps/go-worker/internal/adexpiry"
	"marketplat/apps/go-worker/internal/analyticsretention"
	"marketplat/apps/go-worker/internal/appointmentreminders"
	"marketplat/apps/go-worker/internal/authtokenretention"
	"marketplat/apps/go-worker/internal/failedtaskretention"
	"marketplat/apps/go-worker/internal/marketplaceexpiry"
	"marketplat/apps/go-worker/internal/mediacleanup"
	"marketplat/apps/go-worker/internal/notificationdigest"
	"marketplat/apps/go-worker/internal/notificationretention"
	"marketplat/apps/go-worker/internal/observability"
	"marketplat/apps/go-worker/internal/platformjobs"
	"marketplat/apps/go-worker/internal/requestexpiry"
	"marketplat/apps/go-worker/internal/salesjobs"
	"marketplat/apps/go-worker/internal/sellerresponse"
	"marketplat/apps/go-worker/internal/serviceexpiry"
	"marketplat/apps/go-worker/internal/staleboosts"
	"marketplat/apps/go-worker/internal/storycleanup"
	"marketplat/apps/go-worker/internal/weeklyreports"
)

// nativeScheduledJob is a scheduled job that Go executes itself instead of
// delegating to the Express script adapter.
//
// Domain writes and heavy computation run in Go. The only API callback allowed
// from these jobs is the bounded post-commit SSE/unread-cache publisher; it never
// performs domain work. Every entry shares the existing PostgreSQL advisory lock
// with the Express fallback, so mixed-version deployments cannot double-run jobs.
type nativeScheduledJob struct {
	lockID  int64
	label   string
	timeout time.Duration
	// ready reports whether Go has everything it needs to run the job
	// (for example Cloudinary credentials). A job that is not ready is
	// delegated to the Express adapter exactly as before.
	ready func() bool
	// skipWhenNotReady marks intentionally opt-in Go-only jobs. When disabled,
	// the scheduler records a deliberate skip instead of calling an API adapter
	// that does not implement this job.
	skipWhenNotReady bool
	// goOnly jobs must never be delegated to Express after a Go execution error.
	goOnly bool
	run    func(ctx context.Context, conn *sql.Conn, now time.Time) (any, error)
}

func (s *server) nativeScheduledJobs() map[string]nativeScheduledJob {
	return map[string]nativeScheduledJob{
		"report:expire-ads": {
			lockID: adExpiryLockID, label: "expire ads", timeout: maintenanceJobTimeout,
			run: func(ctx context.Context, conn *sql.Conn, now time.Time) (any, error) {
				return adexpiry.Run(ctx, conn, adexpiry.DefaultBatchSize, now)
			},
		},
		"report:notification-digest": {
			lockID: notificationDigestLockID, label: "notification digest", timeout: maintenanceJobTimeout,
			run: func(ctx context.Context, conn *sql.Conn, now time.Time) (any, error) {
				return notificationdigest.Run(ctx, conn, notificationdigest.DefaultBatchSize, now)
			},
		},
		"report:cleanup-notifications": {
			lockID: notificationRetentionLockID, label: "notification retention", timeout: maintenanceJobTimeout,
			run: func(ctx context.Context, conn *sql.Conn, now time.Time) (any, error) {
				return notificationretention.Run(ctx, conn, notificationretention.DefaultRetentionDays, notificationretention.DefaultBatchSize, now)
			},
		},
		"report:expire-service-requests": {
			lockID: serviceRequestExpiryLockID, label: "expire stale service requests", timeout: maintenanceJobTimeout,
			run: func(ctx context.Context, conn *sql.Conn, now time.Time) (any, error) {
				return serviceexpiry.Run(ctx, conn, serviceexpiry.DefaultTTLDays, serviceexpiry.DefaultBatchSize, now)
			},
		},
		"report:demote-stale-boosts": {
			lockID: staleBoostDemotionLockID, label: "demote stale boosts", timeout: defaultLockedJobTimeout,
			run: func(ctx context.Context, conn *sql.Conn, now time.Time) (any, error) {
				return staleboosts.Run(ctx, conn, staleboosts.DefaultStaleDays, staleboosts.DefaultBatchSize, false, now)
			},
		},
		"report:weekly-ad-views": {
			lockID: weeklyAdViewsLockID, label: "weekly ad views", timeout: maintenanceJobTimeout,
			run: func(ctx context.Context, conn *sql.Conn, now time.Time) (any, error) {
				return weeklyreports.Run(ctx, conn, weeklyreports.Ads, now)
			},
		},
		"report:weekly-store-views": {
			lockID: weeklyStoreViewsLockID, label: "weekly store views", timeout: maintenanceJobTimeout,
			run: func(ctx context.Context, conn *sql.Conn, now time.Time) (any, error) {
				return weeklyreports.Run(ctx, conn, weeklyreports.Stores, now)
			},
		},
		"report:weekly-service-views": {
			lockID: weeklyServiceViewsLockID, label: "weekly service views", timeout: maintenanceJobTimeout,
			run: func(ctx context.Context, conn *sql.Conn, now time.Time) (any, error) {
				return weeklyreports.Run(ctx, conn, weeklyreports.Services, now)
			},
		},
		"report:cleanup-analytics": {
			lockID: analyticsRetentionLockID, label: "analytics retention", timeout: maintenanceJobTimeout,
			ready: func() bool { return s.retentionDays > 0 && s.batchSize > 0 },
			run: func(ctx context.Context, conn *sql.Conn, now time.Time) (any, error) {
				return analyticsretention.Run(ctx, conn, s.retentionDays, s.batchSize, now)
			},
		},
		"report:cleanup-failed-tasks": {
			lockID: failedTaskRetentionLockID, label: "failed background task retention", timeout: maintenanceJobTimeout,
			ready: func() bool { return s.failedTaskRetentionDays > 0 },
			run: func(ctx context.Context, conn *sql.Conn, now time.Time) (any, error) {
				result, err := failedtaskretention.Run(ctx, conn, s.failedTaskRetentionDays, failedtaskretention.DefaultBatchSize, now)
				if err != nil {
					return result, err
				}
				rows, err := conn.QueryContext(ctx, `
					SELECT "taskType", COUNT(*)
					FROM "failed_background_tasks"
					WHERE "resolved" = FALSE
					GROUP BY "taskType"
					ORDER BY "taskType" ASC
				`)
				if err != nil {
					return result, fmt.Errorf("load unresolved background-task backlog: %w", err)
				}
				byType := make(map[string]int64)
				var total int64
				for rows.Next() {
					var taskType string
					var count int64
					if err := rows.Scan(&taskType, &count); err != nil {
						_ = rows.Close()
						return result, fmt.Errorf("scan unresolved background-task backlog: %w", err)
					}
					byType[taskType] = count
					total += count
				}
				rowsErr, closeErr := rows.Err(), rows.Close()
				if rowsErr != nil {
					return result, fmt.Errorf("iterate unresolved background-task backlog: %w", rowsErr)
				}
				if closeErr != nil {
					return result, fmt.Errorf("close unresolved background-task backlog: %w", closeErr)
				}
				s.logger.Info("failed-background-task unresolved backlog", "unresolvedTotal", total, "unresolvedByType", byType)
				return result, nil
			},
		},
		"report:cleanup-stories": {
			lockID: storyCleanupLockID, label: "cleanup expired stories", timeout: 8 * time.Minute,
			ready: func() bool { return s.cloudinary != nil && s.cloudinary.Configured() },
			run: func(ctx context.Context, conn *sql.Conn, now time.Time) (any, error) {
				return storycleanup.Run(ctx, conn, s.cloudinary, storycleanup.DefaultBatchSize, now)
			},
		},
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
				return appointmentreminders.Run(ctx, conn, now)
			},
		},
		"report:admin-stats-snapshot": {
			lockID: adminStatsSnapshotLockID, label: "admin statistics snapshot", timeout: maintenanceJobTimeout,
			skipWhenNotReady: true, goOnly: true,
			ready: func() bool { return s.adminStatsSnapshotEnabled },
			run: func(ctx context.Context, conn *sql.Conn, now time.Time) (any, error) {
				return platformjobs.RunAdminStatsSnapshot(ctx, conn, now)
			},
		},
		"report:admin-trend-snapshot": {
			lockID: adminTrendSnapshotLockID, label: "admin trend snapshot", timeout: maintenanceJobTimeout,
			skipWhenNotReady: true, goOnly: true,
			ready: func() bool { return s.adminStatsSnapshotEnabled },
			run: func(ctx context.Context, conn *sql.Conn, now time.Time) (any, error) {
				return platformjobs.RunAdminTrendSnapshot(ctx, conn, now)
			},
		},
		"report:counter-reconciliation": {
			lockID: counterReconciliationLockID, label: "counter reconciliation", timeout: maintenanceJobTimeout,
			run: func(ctx context.Context, conn *sql.Conn, now time.Time) (any, error) {
				return platformjobs.RunCounterReconciliation(ctx, conn, 2500, now)
			},
		},
		"report:conversation-retention": {
			lockID: conversationRetentionLockID, label: "conversation retention", timeout: maintenanceJobTimeout,
			ready: func() bool { return s.conversationRetentionDays >= 30 },
			run: func(ctx context.Context, conn *sql.Conn, now time.Time) (any, error) {
				return platformjobs.RunConversationRetention(ctx, conn, s.conversationRetentionDays, 500, now)
			},
		},
		"report:coupon-expiry": {
			lockID: couponExpiryLockID, label: "coupon expiry", timeout: maintenanceJobTimeout,
			run: func(ctx context.Context, conn *sql.Conn, now time.Time) (any, error) {
				return platformjobs.RunCouponExpiry(ctx, conn, 500, now)
			},
		},
		"report:marketplace-order-expiry": {
			lockID: marketplaceOrderExpiryLockID, label: "marketplace order expiry", timeout: 10 * time.Minute,
			// TTL=0 disables pending-order expiry deliberately, and the Express
			// adapter implements no script for this job, so it must skip when
			// not ready and never delegate.
			skipWhenNotReady: true, goOnly: true,
			ready: func() bool { return s.marketplaceOrderPendingTTLHours > 0 && s.apiBaseURL != "" && s.token != "" },
			run: func(ctx context.Context, conn *sql.Conn, now time.Time) (any, error) {
				return marketplaceexpiry.Run(ctx, conn, marketplaceexpiry.Config{
					APIBaseURL: s.apiBaseURL, APIToken: s.token,
					TTLHours: s.marketplaceOrderPendingTTLHours, BatchSize: marketplaceexpiry.DefaultBatchSize,
				}, now)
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
	if !ok {
		return false, nil
	}
	if job.ready != nil && !job.ready() {
		if job.skipWhenNotReady {
			s.logger.Info("Go-only scheduled job skipped because its feature flag is disabled", "jobName", name, "scheduledFor", dateKey)
			return true, nil
		}
		return false, nil
	}
	result, ran, runErr := s.runLockedJobDirect(ctx, lockedJob{lockID: job.lockID, name: job.label, timeout: job.timeout, run: func(ctx context.Context, conn *sql.Conn) (any, error) {
		return job.run(ctx, conn, time.Now().UTC())
	}})
	if runErr != nil {
		if job.goOnly {
			s.logger.Error("Go-only scheduled job failed; no Express fallback exists", "jobName", name, "scheduledFor", dateKey, "error", runErr)
			return true, runErr
		}
		s.logger.Warn("Go native scheduled job failed; delegating to Express adapter", "jobName", name, "scheduledFor", dateKey, "error", runErr)
		return false, nil
	}
	if !ran {
		s.logger.Info("Go native scheduled job skipped; another runner owns its advisory lock", "jobName", name, "scheduledFor", dateKey)
		return true, nil
	}
	s.publishNativeJobNotifications(ctx, result)
	s.logger.Info("Go native scheduled job completed", "jobName", name, "scheduledFor", dateKey, "result", result)
	return true, nil
}

// publishNativeJobNotifications keeps Express as the narrowly scoped live-event/cache
// adapter after Go has committed notifications and durable push intents. Provider
// dispatch itself remains in Go; this callback is not a job execution fallback.
func (s *server) publishNativeJobNotifications(ctx context.Context, result any) {
	var ids []string
	switch value := result.(type) {
	case adexpiry.Result:
		ids = value.NotificationIDs
	case serviceexpiry.Result:
		ids = value.NotificationIDs
	case notificationdigest.Result:
		ids = value.NotificationIDs
	case weeklyreports.Result:
		ids = value.NotificationIDs
	case salesjobs.Result:
		ids = value.NotificationIDs
	case appointmentreminders.Result:
		ids = value.NotificationIDs
	}
	if len(ids) == 0 {
		return
	}
	s.publishCreatedNotificationIDs(ctx, ids)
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
