package main

import (
	"context"
	"database/sql"
	"errors"
	"sync"
	"time"

	"marketplat/apps/go-worker/internal/aggregationqueue"
	"marketplat/apps/go-worker/internal/emailoutbox"
	"marketplat/apps/go-worker/internal/failedtaskreplay"
	"marketplat/apps/go-worker/internal/marketplaceexpiry"
	"marketplat/apps/go-worker/internal/notificationqueue"
	"marketplat/apps/go-worker/internal/outboxworker"
	"marketplat/apps/go-worker/internal/platformjobs"
	"marketplat/apps/go-worker/internal/pushdispatch"
)

const (
	pushDispatchReadyRetryDelay = 10 * time.Second
	outboxReadyRetryDelay       = 10 * time.Second
	emailOutboxReadyRetryDelay  = 30 * time.Second
)

// startBackgroundWorkers launches every enabled long-running consumer and
// returns a channel that closes once all of them have exited. Each worker
// stops when ctx is cancelled.
func (s *server) startBackgroundWorkers(ctx context.Context) <-chan struct{} {
	var workers sync.WaitGroup
	start := func(run func(context.Context)) {
		workers.Add(1)
		go func() {
			defer workers.Done()
			run(ctx)
		}()
	}
	// Derived aggregates are database-backed and do not depend on Redis or
	// optional feature flags. The durable queue is installed by Prisma migration.
	start(s.runAggregationWorker)
	if s.adminStatsSnapshotEnabled {
		start(s.runAdminStatsSnapshotWorker)
	}
	if s.outboxEnabled {
		start(s.runOutboxWorker)
	}
	if s.searchIndexEnabled || s.recommendationIndexEnabled {
		start(s.runSearchIndexWorker)
	}
	if s.pushDispatchEnabled {
		start(s.runPushDispatchWorker)
	}
	if s.emailOutboxEnabled {
		start(s.runEmailOutboxWorker)
	}
	if s.notificationQueueEnabled {
		start(s.runNotificationQueueWorker)
	}
	if s.marketplaceOrderPendingTTLHours > 0 && s.apiBaseURL != "" && s.token != "" {
		start(s.runMarketplaceOrderExpiryWorker)
	}
	if s.failedTaskReplayEnabled && s.apiBaseURL != "" && s.token != "" {
		start(s.runFailedTaskReplayWorker)
	}
	if s.webhookEnabled {
		start(s.runWebhookDeliveryWorker)
	}
	if s.internalFlushEnabled {
		start(s.runBufferFlushWorker)
	}
	if s.internalSchedulerEnabled {
		start(s.runInternalSchedulerWorker)
	}

	done := make(chan struct{})
	go func() {
		workers.Wait()
		close(done)
	}()
	return done
}

func (s *server) runOutboxWorker(ctx context.Context) {
	worker := outboxworker.New(s.db, s.cacheRedisPool, s.logger, outboxworker.Config{APIBaseURL: s.apiBaseURL, APIToken: s.token, LoadTracker: s.load, EdgePurgeURL: s.outboxEdgePurgeURL, EdgePurgeToken: s.outboxEdgePurgeToken})
	for ctx.Err() == nil {
		readyCtx, readyCancel := context.WithTimeout(ctx, 5*time.Second)
		readyErr := worker.CheckReady(readyCtx)
		readyCancel()
		if readyErr == nil {
			break
		}
		s.logger.Warn("Go outbox worker is not ready; Express fallback remains active", "error", readyErr)
		select {
		case <-ctx.Done():
			return
		case <-time.After(outboxReadyRetryDelay):
		}
	}
	if ctx.Err() != nil {
		return
	}
	s.outboxWorkerActive.Store(true)
	defer s.outboxWorkerActive.Store(false)
	if err := worker.Run(ctx); err != nil && ctx.Err() == nil {
		s.logger.Error("Go transactional outbox worker exited unexpectedly; Express fallback remains active", "error", err)
	}
}

// runPushDispatchWorker waits until the schema/config readiness check passes
// before flagging itself active, so Express keeps dispatching pushes until Go
// can genuinely take over.
func (s *server) runPushDispatchWorker(ctx context.Context) {
	worker := pushdispatch.New(s.db, s.logger, pushdispatch.Config{APIBaseURL: s.apiBaseURL, APIToken: s.token, FCM: s.fcmPush, WebPush: s.webPush, LoadTracker: s.load})
	for ctx.Err() == nil {
		readyCtx, readyCancel := context.WithTimeout(ctx, 5*time.Second)
		readyErr := worker.CheckReady(readyCtx)
		readyCancel()
		if readyErr == nil {
			break
		}
		s.logger.Warn("Go push dispatch worker is not ready; Express fallback remains active", "error", readyErr)
		select {
		case <-ctx.Done():
			return
		case <-time.After(pushDispatchReadyRetryDelay):
		}
	}
	if ctx.Err() != nil {
		return
	}
	s.pushDispatchActive.Store(true)
	defer s.pushDispatchActive.Store(false)
	if err := worker.Run(ctx); err != nil && ctx.Err() == nil {
		s.logger.Error("Go notification push dispatch worker exited unexpectedly; Express fallback remains active", "error", err)
	}
}

func (s *server) runAggregationWorker(ctx context.Context) {
	retryDelay := 15 * time.Second
	for ctx.Err() == nil {
		readyCtx, readyCancel := context.WithTimeout(ctx, 4*time.Second)
		readyErr := aggregationqueue.CheckReady(readyCtx, s.db)
		readyCancel()
		if readyErr == nil {
			break
		}
		s.logger.Warn("Go aggregate worker is waiting for the durable queue migration or a free database connection", "retryIn", retryDelay.String(), "error", readyErr)
		select {
		case <-ctx.Done():
			return
		case <-time.After(retryDelay):
		}
		retryDelay *= 2
		if retryDelay > 2*time.Minute {
			retryDelay = 2 * time.Minute
		}
	}
	if ctx.Err() != nil {
		return
	}
	if err := aggregationqueue.Run(ctx, s.db, s.logger); err != nil && ctx.Err() == nil {
		s.logger.Error("Go aggregate worker exited unexpectedly", "error", err)
	}
}

func (s *server) runEmailOutboxWorker(ctx context.Context) {
	worker, err := emailoutbox.New(s.db, s.logger, s.emailOutboxConfig)
	if err != nil {
		s.logger.Error("Go email outbox worker configuration is invalid; queued delivery remains disabled until this is fixed", "error", err)
		return
	}
	for ctx.Err() == nil {
		readyCtx, readyCancel := context.WithTimeout(ctx, 5*time.Second)
		readyErr := worker.CheckReady(readyCtx)
		readyCancel()
		if readyErr == nil {
			break
		}
		s.logger.Warn("Go email outbox worker is waiting for its migration/schema; queued emails remain durable", "error", readyErr)
		select {
		case <-ctx.Done():
			return
		case <-time.After(emailOutboxReadyRetryDelay):
		}
	}
	if ctx.Err() != nil {
		return
	}
	s.emailOutboxWorkerActive.Store(true)
	defer s.emailOutboxWorkerActive.Store(false)
	if err := worker.Run(ctx); err != nil && ctx.Err() == nil {
		s.logger.Error("Go email outbox worker exited unexpectedly", "error", err)
	}
}

func (s *server) runNotificationQueueWorker(ctx context.Context) {
	nativeEmailFallback := s.nativeEmailFallbackEnabled
	var nativeEmailOutbox *emailoutbox.Worker
	if nativeEmailFallback {
		var err error
		nativeEmailOutbox, err = emailoutbox.New(s.db, s.logger, s.emailOutboxConfig)
		if err == nil {
			readyCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
			err = nativeEmailOutbox.CheckReady(readyCtx)
			if err == nil {
				var limitsTableReady bool
				err = s.db.QueryRowContext(readyCtx, `SELECT to_regclass('notification_email_fallback_limits') IS NOT NULL`).Scan(&limitsTableReady)
				if err == nil && !limitsTableReady {
					err = errors.New("notification_email_fallback_limits migration is missing")
				}
			}
			cancel()
		}
		if err != nil {
			s.logger.Warn("Native Go email fallback is not ready; keeping the Express callback path", "error", err)
			nativeEmailFallback = false
			nativeEmailOutbox = nil
			s.nativeEmailFallbackExpressFallback.Store(true)
		}
	}

	worker := notificationqueue.New(s.db, s.logger, notificationqueue.Config{
		FCM: s.fcmPush, WebPush: s.webPush, APIBaseURL: s.apiBaseURL, APIToken: s.token,
		NativeEmailFallback: nativeEmailFallback, FrontendURL: s.frontendURL,
		EmailFallbackGapMinutes: s.emailFallbackGapMinutes, EmailOutbox: nativeEmailOutbox,
		PresenceRedis: s.presenceRedisPool,
	})
	for ctx.Err() == nil {
		readyCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		err := worker.CheckReady(readyCtx)
		cancel()
		if err == nil {
			break
		}
		s.logger.Warn("Go PostgreSQL notification queue is waiting for its migration", "error", err)
		select {
		case <-ctx.Done():
			return
		case <-time.After(15 * time.Second):
		}
	}
	if ctx.Err() != nil {
		return
	}
	s.notificationQueueWorkerActive.Store(true)
	defer s.notificationQueueWorkerActive.Store(false)
	if nativeEmailFallback {
		s.nativeEmailFallbackActive.Store(true)
		s.nativeEmailFallbackExpressFallback.Store(false)
		s.logger.Info("Native Go email fallback enabled; Express email fallback callback is bypassed")
	}
	defer s.nativeEmailFallbackActive.Store(false)
	if err := worker.Run(ctx); err != nil && ctx.Err() == nil {
		s.logger.Error("Go PostgreSQL notification queue worker exited", "error", err)
	}
}

// Refresh admin statistics independently of the daily maintenance workflow.
// A single connection is borrowed only for the short snapshot transaction;
// no additional database pool is created. A 10-minute interval keeps the
// admin API off the expensive live-count path while avoiding high-frequency
// full-table counts on the small Aiven connection budget.
func (s *server) runAdminStatsSnapshotWorker(ctx context.Context) {
	for ctx.Err() == nil {
		readyCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		var ready bool
		err := s.db.QueryRowContext(readyCtx, `SELECT to_regclass('admin_stats_snapshots') IS NOT NULL`).Scan(&ready)
		cancel()
		if err == nil && ready {
			break
		}
		if err != nil {
			s.logger.Warn("Go admin statistics snapshot worker is waiting for database readiness", "error", err)
		} else {
			s.logger.Warn("Go admin statistics snapshot worker is waiting for migration")
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(30 * time.Second):
		}
	}
	for ctx.Err() == nil {
		_, ran, err := s.runLockedJobDirect(ctx, lockedJob{
			lockID: adminStatsSnapshotLockID, name: "admin statistics snapshot refresh", timeout: 90 * time.Second,
			run: func(runCtx context.Context, conn *sql.Conn) (any, error) {
				now := time.Now().UTC()
				stats, err := platformjobs.RunAdminStatsSnapshot(runCtx, conn, now)
				if err != nil {
					return nil, err
				}
				today, err := platformjobs.RunAdminTodayTrendSnapshot(runCtx, conn, now)
				if err != nil {
					return nil, err
				}
				return map[string]any{"stats": stats, "todayTrend": today}, nil
			},
		})
		if err != nil && ctx.Err() == nil {
			s.logger.Warn("Go admin statistics snapshot refresh failed; API live-query fallback remains available", "error", err)
		} else if ran {
			s.logger.Debug("Go admin statistics snapshot refreshed")
		}
		timer := time.NewTimer(10 * time.Minute)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
	}
}

// Pending Marketplace orders are checked every ten minutes so configured
// expiry is not delayed by the daily maintenance scheduler. The same advisory
// lock is used by the daily safety-net job.
func (s *server) runMarketplaceOrderExpiryWorker(ctx context.Context) {
	for ctx.Err() == nil {
		_, ran, err := s.runLockedJobDirect(ctx, lockedJob{
			lockID: marketplaceOrderExpiryLockID, name: "marketplace order expiry", timeout: 10 * time.Minute,
			run: func(runCtx context.Context, conn *sql.Conn) (any, error) {
				return marketplaceexpiry.Run(runCtx, conn, marketplaceexpiry.Config{
					APIBaseURL: s.apiBaseURL, APIToken: s.token,
					TTLHours: s.marketplaceOrderPendingTTLHours, BatchSize: marketplaceexpiry.DefaultBatchSize,
				}, time.Now().UTC())
			},
		})
		if err != nil && ctx.Err() == nil {
			s.logger.Warn("Go Marketplace order expiry batch failed", "error", err)
		} else if ran {
			s.logger.Debug("Go Marketplace order expiry batch completed")
		}
		timer := time.NewTimer(10 * time.Minute)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
	}
}

// Replay only the allowlisted, idempotent failed notification fan-outs. Unknown
// task types are moved to NEEDS_REVIEW by the Go job and remain visible to ops.
func (s *server) runFailedTaskReplayWorker(ctx context.Context) {
	for ctx.Err() == nil {
		_, ran, err := s.runLockedJobDirect(ctx, lockedJob{
			lockID: failedTaskReplayLockID, name: "failed background task replay", timeout: 3 * time.Minute,
			run: func(runCtx context.Context, conn *sql.Conn) (any, error) {
				return failedtaskreplay.Run(runCtx, conn, failedtaskreplay.Config{
					APIBaseURL: s.apiBaseURL, APIToken: s.token,
					BatchSize: failedtaskreplay.DefaultBatchSize,
				}, time.Now().UTC())
			},
		})
		if err != nil && ctx.Err() == nil {
			s.logger.Warn("Failed background task replay batch failed", "error", err)
		} else if ran {
			s.logger.Debug("Failed background task replay batch completed")
		}
		timer := time.NewTimer(30 * time.Second)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
	}
}
