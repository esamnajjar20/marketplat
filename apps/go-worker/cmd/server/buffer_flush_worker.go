package main

import (
	"context"
	"database/sql"
	"time"

	"marketplat/apps/go-worker/internal/activitybuffer"
	"marketplat/apps/go-worker/internal/analyticsbuffer"
	"marketplat/apps/go-worker/internal/observability"
	"marketplat/apps/go-worker/internal/viewsbuffer"
)

// bufferFlushJobTimeout bounds one in-process flush; it matches the HTTP path.
const bufferFlushJobTimeout = defaultLockedJobTimeout

// runBufferFlushWorker flushes the Redis view/analytics/activity buffers on an
// in-process timer, so a flush no longer depends on Express calling the HTTP
// job endpoints. It is opt-in (GO_WORKER_INTERNAL_FLUSH_ENABLED) and safe to run
// beside Express: every flush takes the same PostgreSQL advisory lock as the
// HTTP job, so at most one copy of a given flush runs at any time.
func (s *server) runBufferFlushWorker(ctx context.Context) {
	ticker := time.NewTicker(s.internalFlushInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			s.flushBuffersOnce(ctx)
		}
	}
}

func (s *server) flushBuffersOnce(ctx context.Context) {
	releaseLoad := s.load.Begin()
	defer releaseLoad()
	// Keep one DB connection free for ordinary requests, like the index worker.
	if !shouldRunIndexRefresh(s.db.Stats()) {
		return
	}
	s.runBackgroundLockedJob(ctx, viewsBufferLockID, "views buffer flush", func(jobCtx context.Context, conn *sql.Conn) (any, error) {
		redisConn, err := s.redisPool.Acquire(jobCtx)
		if err != nil {
			return nil, err
		}
		result, flushErr := viewsbuffer.Flush(jobCtx, conn, redisConn)
		s.redisPool.Release(redisConn, flushErr == nil)
		return result, flushErr
	})
	s.runBackgroundLockedJob(ctx, analyticsBufferLockID, "analytics buffer flush", func(jobCtx context.Context, conn *sql.Conn) (any, error) {
		redisConn, err := s.redisPool.Acquire(jobCtx)
		if err != nil {
			return nil, err
		}
		result, flushErr := analyticsbuffer.Flush(jobCtx, conn, redisConn)
		s.redisPool.Release(redisConn, flushErr == nil)
		return result, flushErr
	})
	s.runBackgroundLockedJob(ctx, activityBufferLockID, "activity buffer flush", func(jobCtx context.Context, conn *sql.Conn) (any, error) {
		redisConn, err := s.redisPool.Acquire(jobCtx)
		if err != nil {
			return nil, err
		}
		result, flushErr := activitybuffer.Flush(jobCtx, conn, redisConn)
		s.redisPool.Release(redisConn, flushErr == nil)
		observability.RecordActivityFlush(result.Inserted, result.Invalid, flushErr != nil)
		return result, flushErr
	})
}

// runBackgroundLockedJob is the non-HTTP twin of executeLockedJob: local gate,
// dedicated connection, advisory lock, run with a deadline, unlock, close. A job
// that is already running (here or in another instance) is skipped silently.
func (s *server) runBackgroundLockedJob(ctx context.Context, lockID int64, name string, run lockedJobRunner) {
	releaseGate, gateAcquired := s.tryLocalJobGate(lockID)
	if !gateAcquired {
		return
	}
	conn, err := s.db.Conn(ctx)
	if err != nil {
		releaseGate()
		s.logger.Warn("background "+name+" skipped: database unavailable", "error", err)
		return
	}
	var acquired bool
	if err := conn.QueryRowContext(ctx, `SELECT pg_try_advisory_lock($1)`, lockID).Scan(&acquired); err != nil || !acquired {
		_ = conn.Close()
		releaseGate()
		if err != nil {
			s.logger.Warn("background "+name+" skipped: could not acquire job lock", "error", err)
		}
		return
	}
	lock := &heldJobLock{conn: conn, lockID: lockID, name: name, logger: s.logger, locked: true, releaseGate: releaseGate}
	defer lock.close()

	jobCtx, cancel := context.WithTimeout(ctx, bufferFlushJobTimeout)
	startedAt := time.Now()
	result, runErr := run(jobCtx, lock.conn)
	cancel()
	observability.RecordJob(name, runErr == nil, time.Since(startedAt))
	lock.unlock()
	if runErr != nil {
		if ctx.Err() == nil {
			s.logger.Error("background "+name+" failed", "error", runErr, "result", result)
		}
		return
	}
	if !isEmptyBufferFlushResult(result) {
		s.logger.Info("background "+name+" completed", "result", result)
	}
}
