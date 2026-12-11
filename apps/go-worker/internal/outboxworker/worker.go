package outboxworker

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"strings"
	"time"

	"marketplat/apps/go-worker/internal/loadtracker"
	"marketplat/apps/go-worker/internal/observability"
	"marketplat/apps/go-worker/internal/outboxevents"
	"marketplat/apps/go-worker/internal/rediswire"
	"marketplat/apps/go-worker/internal/resilience"
)

const (
	leaseDuration                 = 120 * time.Second
	leaseHeartbeatInterval        = 30 * time.Second
	processingTimeout             = 90 * time.Second
	maxProcessingAttempts         = 25
	maxBackoff                    = time.Hour
	processedRetention            = 30 * 24 * time.Hour
	retentionInterval             = 10 * time.Minute
	retentionBatchSize            = 500
	healthReportInterval          = 5 * time.Minute // BANDWIDTH-02: was 1m
	staleEventAge                 = 5 * time.Minute
	callbackBatchSize             = 50
	callbackMaxPayloadSize        = 40 * 1024
	notificationFanoutTimeout     = 5 * time.Minute
	maxNotificationFanoutAttempts = 12
)

// BANDWIDTH-01: idle polling is billed as outbound bytes (query text sent to the
// remote database). Back off to 20s when the queue stays empty; the streak resets
// to 1s as soon as work appears, so busy periods are unchanged.
//
// BANDWIDTH-02: the claim loop now tops out at 30s and the post-commit fan-out
// recovery loop (a safety net that only matters after a lost callback) at 60s.
var idleBackoff = []time.Duration{time.Second, 2 * time.Second, 5 * time.Second, 10 * time.Second, 20 * time.Second, 30 * time.Second}

var fanoutIdleBackoff = []time.Duration{5 * time.Second, 15 * time.Second, 30 * time.Second, 60 * time.Second}

// EventTypes is deliberately allowlisted. New event types remain available to
// the Express fallback until their Go handler has been implemented and tested.
var EventTypes = []string{
	outboxevents.UserActivityEvent,
	outboxevents.FollowedActivityEvent,
	outboxevents.SavedSearchMatchEvent,
	outboxevents.SavedSearchMatchScanEvent,
	outboxevents.MarketplaceOrderEvent,
	outboxevents.CacheGenerationBumpEvent,
}

var notificationFanoutEventTypes = []string{
	outboxevents.FollowedActivityEvent,
	outboxevents.SavedSearchMatchEvent,
	outboxevents.SavedSearchMatchScanEvent,
	outboxevents.MarketplaceOrderEvent,
}

type Config struct {
	APIBaseURL  string
	APIToken    string
	LoadTracker *loadtracker.Tracker
	// EdgePurgeURL/EdgePurgeToken enable claiming EDGE_CACHE_PURGE events.
	// Without both, those events are left for the Express fallback worker.
	EdgePurgeURL   string
	EdgePurgeToken string
}

type Worker struct {
	db             *sql.DB
	cacheRedisPool *rediswire.Pool
	logger         *slog.Logger
	apiBaseURL     string
	apiToken       string
	edgePurgeURL   string
	edgePurgeToken string
	httpClient     *http.Client
	workerID       string
	loadTracker    *loadtracker.Tracker
	fanoutBreaker  *resilience.CircuitBreaker
}

type claimedEvent struct {
	ID        string
	EventType string
	Attempts  int
}

type claimedFanout struct {
	ID       string
	Attempts int
	Cursor   string
}

type publishRequest struct {
	EventID       string                      `json:"eventId"`
	Notifications []outboxevents.Notification `json:"notifications"`
}

func New(db *sql.DB, cacheRedisPool *rediswire.Pool, logger *slog.Logger, config Config) *Worker {
	if logger == nil {
		logger = slog.Default()
	}
	return &Worker{
		db:             db,
		cacheRedisPool: cacheRedisPool,
		logger:         logger,
		apiBaseURL:     strings.TrimRight(strings.TrimSpace(config.APIBaseURL), "/"),
		apiToken:       strings.TrimSpace(config.APIToken),
		edgePurgeURL:   strings.TrimSpace(config.EdgePurgeURL),
		edgePurgeToken: strings.TrimSpace(config.EdgePurgeToken),
		httpClient:     &http.Client{Timeout: 8 * time.Second},
		workerID:       fmt.Sprintf("go-outbox-%d-%d", os.Getpid(), time.Now().UnixNano()),
		loadTracker:    config.LoadTracker,
		fanoutBreaker:  resilience.NewCircuitBreaker(5, 30*time.Second),
	}
}

// CheckReady verifies the dependencies needed before Express is allowed to
// pause its fallback poller. Until this passes, the API must keep consuming the
// queue itself.
func (w *Worker) CheckReady(ctx context.Context) error {
	if w.db == nil {
		return errors.New("outbox worker database is required")
	}
	if w.apiBaseURL == "" || w.apiToken == "" {
		return errors.New("outbox worker API callback URL and token are required")
	}
	if err := w.db.PingContext(ctx); err != nil {
		return fmt.Errorf("outbox worker database is not ready: %w", err)
	}
	var outboxTableReady bool
	if err := w.db.QueryRowContext(ctx, `SELECT to_regclass('"outbox_events"') IS NOT NULL`).Scan(&outboxTableReady); err != nil {
		return fmt.Errorf("check outbox schema readiness: %w", err)
	}
	if !outboxTableReady {
		return errors.New("outbox_events table is not available")
	}
	var fanoutColumnReady bool
	if err := w.db.QueryRowContext(ctx, `
		SELECT EXISTS (
			SELECT 1 FROM information_schema.columns
			WHERE table_schema = current_schema()
			  AND table_name = 'outbox_events'
			  AND column_name = 'notificationsPublishedAt'
		)
	`).Scan(&fanoutColumnReady); err != nil {
		return fmt.Errorf("check outbox notification-fanout schema readiness: %w", err)
	}
	if !fanoutColumnReady {
		return errors.New("outbox notification-fanout migration is not available")
	}
	var fanoutStateReady bool
	if err := w.db.QueryRowContext(ctx, `
		SELECT COUNT(*) = 5 FROM information_schema.columns
		WHERE table_schema = current_schema() AND table_name = 'outbox_events'
		  AND column_name = ANY($1::text[])
	`, []string{"notificationFanoutAttempts", "notificationFanoutAvailableAt", "notificationFanoutCursor", "notificationFanoutDeadLetterAt", "notificationFanoutLastError"}).Scan(&fanoutStateReady); err != nil {
		return fmt.Errorf("check outbox notification-fanout retry schema: %w", err)
	}
	if !fanoutStateReady {
		return errors.New("outbox notification-fanout retry migration is not available")
	}
	if err := w.checkCacheRedis(ctx); err != nil {
		return fmt.Errorf("outbox worker cache Redis is not ready: %w", err)
	}
	return nil
}

func (w *Worker) checkCacheRedis(ctx context.Context) error {
	if w.cacheRedisPool == nil {
		return errors.New("cache Redis pool is required")
	}
	conn, err := w.cacheRedisPool.Acquire(ctx)
	if err != nil {
		return err
	}
	response, commandErr := conn.Do(ctx, "PING")
	healthy := commandErr == nil && response == "PONG"
	w.cacheRedisPool.Release(conn, healthy)
	if commandErr != nil {
		return commandErr
	}
	if response != "PONG" {
		return fmt.Errorf("unexpected Redis PING response: %v", response)
	}
	return nil
}

func (w *Worker) Run(ctx context.Context) error {
	if w.db == nil {
		return errors.New("outbox worker database is required")
	}
	if w.apiBaseURL == "" || w.apiToken == "" {
		return errors.New("outbox worker API callback URL and token are required")
	}
	w.logger.Info("Go transactional outbox worker started", "workerId", w.workerID, "leaseSeconds", int(leaseDuration.Seconds()))
	fanoutDone := make(chan struct{})
	go func() {
		defer close(fanoutDone)
		w.runNotificationFanoutLoop(ctx)
	}()
	defer func() { <-fanoutDone }()
	lastHealthReport, lastRetentionRun := time.Time{}, time.Time{}
	idleStreak := 0
	for ctx.Err() == nil {
		processed, err := w.processOne(ctx)
		if err != nil && ctx.Err() == nil {
			w.logger.Error("Go outbox worker iteration failed", "error", err)
		}
		now := time.Now()
		if lastHealthReport.IsZero() || now.Sub(lastHealthReport) >= healthReportInterval {
			lastHealthReport = now
			if err := w.reportHealth(ctx); err != nil && ctx.Err() == nil {
				w.logger.Error("Go outbox health report failed", "error", err)
			}
		}
		if lastRetentionRun.IsZero() || now.Sub(lastRetentionRun) >= retentionInterval {
			lastRetentionRun = now
			deleted, err := w.pruneProcessed(ctx)
			if err != nil && ctx.Err() == nil {
				w.logger.Error("Go outbox retention failed", "error", err)
			} else if deleted > 0 {
				w.logger.Info("Go pruned processed outbox rows", "deleted", deleted, "retentionDays", 30)
			}
		}
		if processed {
			idleStreak = 0
			continue
		}
		idleStreak++
		index := idleStreak - 1
		if index >= len(idleBackoff) {
			index = len(idleBackoff) - 1
		}
		if !sleep(ctx, idleBackoff[index]) {
			break
		}
	}
	w.logger.Info("Go transactional outbox worker stopped", "workerId", w.workerID)
	return nil
}

func (w *Worker) processOne(ctx context.Context) (bool, error) {
	claimCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	event, err := w.claim(claimCtx)
	cancel()
	if err != nil || event == nil {
		return false, err
	}
	releaseLoad := w.loadTracker.Begin()
	defer releaseLoad()
	w.logger.Debug("Go claimed outbox event", "eventId", event.ID, "eventType", event.EventType, "attempt", event.Attempts)

	workCtx, workCancel := context.WithTimeout(ctx, processingTimeout)
	leaseCtx, stopHeartbeat := w.startLeaseHeartbeat(workCtx, event.ID)
	var runErr error
	if event.EventType == outboxevents.EdgeCachePurgeEvent {
		runErr = w.processEdgeCachePurge(leaseCtx, event)
	} else {
		_, runErr = outboxevents.RunWithCacheRedisPool(leaseCtx, w.db, outboxevents.Request{
			EventID: event.ID, WorkerID: w.workerID, DeferNotificationFanout: true,
		}, w.cacheRedisPool)
	}
	stopHeartbeat()
	workCancel()
	if runErr != nil {
		observability.RecordOutboxEvent(false)
		if ctx.Err() == nil {
			if retryErr := w.markRetry(event, runErr); retryErr != nil {
				w.logger.Error("Go could not persist outbox retry; lease recovery will reclaim event", "eventId", event.ID, "error", retryErr)
			}
		}
		return true, runErr
	}
	observability.RecordOutboxEvent(true)
	w.logger.Info("Go processed outbox event; post-commit fan-out is queued independently", "eventId", event.ID, "eventType", event.EventType, "notificationFanoutPending", isNotificationFanoutEvent(event.EventType))
	return true, nil
}

func isNotificationFanoutEvent(eventType string) bool {
	return outboxevents.IsNotificationFanoutEvent(eventType)
}

// runNotificationFanoutLoop runs independently from event execution so a large
// recipient fan-out cannot hold up claims for unrelated Outbox events.
func (w *Worker) runNotificationFanoutLoop(ctx context.Context) {
	idleStreak := 0
	for ctx.Err() == nil {
		processed, err := w.processPendingNotificationFanout(ctx)
		if err != nil && ctx.Err() == nil {
			w.logger.Error("Go outbox notification-fanout worker iteration failed", "error", err)
		}
		if processed {
			idleStreak = 0
			continue
		}
		idleStreak++
		index := idleStreak - 1
		if index >= len(fanoutIdleBackoff) {
			index = len(fanoutIdleBackoff) - 1
		}
		if !sleep(ctx, fanoutIdleBackoff[index]) {
			return
		}
	}
}

// processPendingNotificationFanout recovers durable post-commit publication.
// The cursor is persisted only after Express confirms a page, so a restart
// resumes at the last acknowledged page rather than replaying the entire list.
func (w *Worker) processPendingNotificationFanout(ctx context.Context) (bool, error) {
	if !w.fanoutBreaker.Allow(time.Now()) {
		openUntil := w.fanoutBreaker.OpenUntil()
		observability.SetNotificationFanoutCircuitOpen(!openUntil.IsZero() && time.Now().Before(openUntil))
		return false, nil
	}
	claimCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	event, err := w.claimNotificationFanout(claimCtx)
	cancel()
	if err != nil {
		w.fanoutBreaker.Abandon()
		return false, err
	}
	if event == nil {
		// No downstream call was made; release a possible half-open probe
		// without erasing the accumulated failure count.
		w.fanoutBreaker.Abandon()
		return false, nil
	}

	workCtx, workCancel := context.WithTimeout(ctx, notificationFanoutTimeout)
	workCtx, stopHeartbeat := w.startNotificationFanoutHeartbeat(workCtx, event.ID)
	count, fanoutErr := w.publishEventNotifications(workCtx, event.ID, event.Cursor)
	stopHeartbeat()
	workCancel()
	if fanoutErr != nil {
		observability.RecordNotificationFanout(false)
		w.fanoutBreaker.Abandon()
		if retryErr := w.scheduleNotificationFanoutRetry(event.ID, event.Attempts, fanoutErr); retryErr != nil {
			return true, fmt.Errorf("publish outbox event %s (%d notifications): %v; schedule retry: %w", event.ID, count, fanoutErr, retryErr)
		}
		w.logger.Warn("Go outbox notification fan-out failed; durable notifications remain queued", "eventId", event.ID, "attempt", event.Attempts, "count", count, "error", fanoutErr)
		return true, fanoutErr
	}
	if err := w.markNotificationFanoutPublished(event.ID); err != nil {
		return true, fmt.Errorf("acknowledge outbox notification fan-out %s: %w", event.ID, err)
	}
	w.fanoutBreaker.Success()
	observability.SetNotificationFanoutCircuitOpen(false)
	observability.RecordNotificationFanout(true)
	w.logger.Info("Go completed outbox notification fan-out", "eventId", event.ID, "attempt", event.Attempts, "notifications", count)
	return true, nil
}

func (w *Worker) claimNotificationFanout(ctx context.Context) (*claimedFanout, error) {
	var event claimedFanout
	err := w.db.QueryRowContext(ctx, `
		WITH candidate AS (
			SELECT "id" FROM "outbox_events"
			WHERE "processedAt" IS NOT NULL
			  AND "notificationsPublishedAt" IS NULL
			  AND "notificationFanoutDeadLetterAt" IS NULL
			  AND "eventType" = ANY($1::text[])
			  AND "notificationFanoutAvailableAt" <= NOW()
			  AND ("lockedAt" IS NULL OR "lockedAt" < NOW() - ($2 * INTERVAL '1 second'))
			ORDER BY "processedAt" ASC, "createdAt" ASC
			LIMIT 1 FOR UPDATE SKIP LOCKED
		)
		UPDATE "outbox_events" AS event
		SET "lockedAt" = NOW(), "lockedBy" = $3,
		    "notificationFanoutAttempts" = event."notificationFanoutAttempts" + 1
		FROM candidate
		WHERE event."id" = candidate."id"
		RETURNING event."id", event."notificationFanoutAttempts", COALESCE(event."notificationFanoutCursor", '')
	`, notificationFanoutEventTypes, int(leaseDuration.Seconds()), w.workerID).Scan(&event.ID, &event.Attempts, &event.Cursor)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("claim pending outbox notification fan-out: %w", err)
	}
	return &event, nil
}

func (w *Worker) startNotificationFanoutHeartbeat(parent context.Context, eventID string) (context.Context, func()) {
	workCtx, cancelWork := context.WithCancel(parent)
	done, stop := make(chan struct{}), make(chan struct{})
	go func() {
		defer close(done)
		ticker := time.NewTicker(leaseHeartbeatInterval)
		defer ticker.Stop()
		for {
			select {
			case <-parent.Done():
				return
			case <-stop:
				return
			case <-ticker.C:
				heartbeatCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				var ownedID string
				err := w.db.QueryRowContext(heartbeatCtx, `
					UPDATE "outbox_events" SET "lockedAt" = NOW()
					WHERE "id" = $1 AND "lockedBy" = $2
					  AND "processedAt" IS NOT NULL AND "notificationsPublishedAt" IS NULL
					  AND "notificationFanoutDeadLetterAt" IS NULL
					RETURNING "id"
				`, eventID, w.workerID).Scan(&ownedID)
				cancel()
				if errors.Is(err, sql.ErrNoRows) {
					w.logger.Warn("Go notification-fanout lease ownership was lost; cancelling callback", "eventId", eventID)
					cancelWork()
					return
				}
				if err != nil {
					w.logger.Warn("Go notification-fanout lease heartbeat failed", "eventId", eventID, "error", err)
				}
			}
		}
	}()
	return workCtx, func() {
		close(stop)
		cancelWork()
		<-done
	}
}

func (w *Worker) publishEventNotifications(ctx context.Context, eventID, cursor string) (int, error) {
	const pageSize = 50
	published := 0
	for {
		notifications, nextCursor, err := outboxevents.LoadNotifications(ctx, w.db, eventID, cursor, pageSize)
		if err != nil {
			return published, err
		}
		if len(notifications) == 0 {
			return published, nil
		}
		if err := w.publishNotifications(ctx, eventID, notifications); err != nil {
			return published + len(notifications), err
		}
		if err := w.persistNotificationFanoutCursor(eventID, nextCursor); err != nil {
			return published + len(notifications), err
		}
		published += len(notifications)
		if len(notifications) < pageSize || nextCursor == cursor {
			return published, nil
		}
		cursor = nextCursor
	}
}

func (w *Worker) persistNotificationFanoutCursor(eventID, cursor string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	result, err := w.db.ExecContext(ctx, `
		UPDATE "outbox_events" SET "notificationFanoutCursor" = $3
		WHERE "id" = $1 AND "lockedBy" = $2
		  AND "processedAt" IS NOT NULL AND "notificationsPublishedAt" IS NULL
		  AND "notificationFanoutDeadLetterAt" IS NULL
	`, eventID, w.workerID, cursor)
	if err != nil {
		return fmt.Errorf("persist notification fan-out cursor: %w", err)
	}
	changed, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if changed != 1 {
		return errors.New("notification fan-out lease was lost before cursor acknowledgement")
	}
	return nil
}

func (w *Worker) markNotificationFanoutPublished(eventID string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	result, err := w.db.ExecContext(ctx, `
		UPDATE "outbox_events"
		SET "notificationsPublishedAt" = NOW(), "lockedAt" = NULL, "lockedBy" = NULL, "lastError" = NULL
		WHERE "id" = $1 AND "lockedBy" = $2
		  AND "processedAt" IS NOT NULL AND "notificationsPublishedAt" IS NULL
		  AND "notificationFanoutDeadLetterAt" IS NULL
	`, eventID, w.workerID)
	if err != nil {
		return fmt.Errorf("mark notification fan-out published: %w", err)
	}
	changed, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if changed != 1 {
		return errors.New("notification fan-out lease was lost before acknowledgement")
	}
	return nil
}

func (w *Worker) scheduleNotificationFanoutRetry(eventID string, attempts int, cause error) error {
	message := cause.Error()
	if len(message) > 1000 {
		message = message[:1000]
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	deadLetter := attempts >= maxNotificationFanoutAttempts
	delay := retryDelay(attempts)
	result, err := w.db.ExecContext(ctx, `
		UPDATE "outbox_events"
		SET "lockedAt" = NULL, "lockedBy" = NULL,
		    "notificationFanoutAttempts" = GREATEST("notificationFanoutAttempts", $6),
		    "notificationFanoutAvailableAt" = CASE WHEN $3 THEN "notificationFanoutAvailableAt" ELSE NOW() + ($4 * INTERVAL '1 millisecond') END,
		    "notificationFanoutDeadLetterAt" = CASE WHEN $3 THEN NOW() ELSE NULL END,
		    "notificationFanoutLastError" = $5
		WHERE "id" = $1 AND "lockedBy" = $2
		  AND "processedAt" IS NOT NULL AND "notificationsPublishedAt" IS NULL
		  AND "notificationFanoutDeadLetterAt" IS NULL
	`, eventID, w.workerID, deadLetter, delay.Milliseconds(), message, attempts)
	if err != nil {
		return err
	}
	changed, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if changed != 1 {
		return errors.New("notification fan-out retry was not persisted because lease ownership changed")
	}
	if deadLetter {
		observability.RecordNotificationFanoutDeadLetter()
		w.logger.Error("Outbox notification fan-out moved to dead-letter state", "eventId", eventID, "attempts", attempts, "error", message)
	}
	return nil
}

// claimableEventTypes adds EDGE_CACHE_PURGE only when the purge transport is
// configured on this service. Without URL+token the events stay claimable by
// the Express fallback worker instead of being acked here without delivery.
func (w *Worker) claimableEventTypes() []string {
	if w.edgePurgeURL == "" || w.edgePurgeToken == "" {
		return EventTypes
	}
	types := make([]string, 0, len(EventTypes)+1)
	types = append(types, EventTypes...)
	return append(types, outboxevents.EdgeCachePurgeEvent)
}

func (w *Worker) claim(ctx context.Context) (*claimedEvent, error) {
	var event claimedEvent
	err := w.db.QueryRowContext(ctx, `
		WITH candidate AS (
			SELECT "id" FROM "outbox_events"
			WHERE "processedAt" IS NULL AND "deadLetterAt" IS NULL
			  AND "availableAt" <= NOW()
			  AND ("lockedAt" IS NULL OR "lockedAt" < NOW() - ($1 * INTERVAL '1 second'))
			  AND "eventType" = ANY($2::text[])
			ORDER BY "createdAt" ASC LIMIT 1 FOR UPDATE SKIP LOCKED
		)
		UPDATE "outbox_events" AS event
		SET "lockedAt" = NOW(), "lockedBy" = $3, "attempts" = event."attempts" + 1
		FROM candidate WHERE event."id" = candidate."id"
		RETURNING event."id", event."eventType", event."attempts"
	`, int(leaseDuration.Seconds()), w.claimableEventTypes(), w.workerID).Scan(&event.ID, &event.EventType, &event.Attempts)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &event, nil
}

func (w *Worker) startLeaseHeartbeat(parent context.Context, eventID string) (context.Context, func()) {
	workCtx, cancelWork := context.WithCancel(parent)
	done, stop := make(chan struct{}), make(chan struct{})
	go func() {
		defer close(done)
		ticker := time.NewTicker(leaseHeartbeatInterval)
		defer ticker.Stop()
		for {
			select {
			case <-parent.Done():
				return
			case <-stop:
				return
			case <-ticker.C:
				heartbeatCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				var ownedID string
				err := w.db.QueryRowContext(heartbeatCtx, `
					UPDATE "outbox_events" SET "lockedAt" = NOW()
					WHERE "id" = $1 AND "lockedBy" = $2
					  AND "processedAt" IS NULL AND "deadLetterAt" IS NULL
					RETURNING "id"
				`, eventID, w.workerID).Scan(&ownedID)
				cancel()
				if errors.Is(err, sql.ErrNoRows) {
					w.logger.Warn("Go outbox lease ownership was lost; cancelling processing", "eventId", eventID)
					cancelWork()
					return
				}
				if err != nil {
					// A transient heartbeat failure does not extend the lease. Keep
					// trying until ownership is explicitly lost or work completes.
					w.logger.Warn("Go outbox lease heartbeat failed", "eventId", eventID, "error", err)
				}
			}
		}
	}()
	return workCtx, func() {
		close(stop)
		cancelWork()
		<-done
	}
}

func (w *Worker) markRetry(event *claimedEvent, cause error) error {
	message := cause.Error()
	if len(message) > 1000 {
		message = message[:1000]
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if event.Attempts >= maxProcessingAttempts {
		result, err := w.db.ExecContext(ctx, `
			UPDATE "outbox_events"
			SET "deadLetterAt" = NOW(), "lockedAt" = NULL, "lockedBy" = NULL, "lastError" = $3
			WHERE "id" = $1 AND "lockedBy" = $2 AND "processedAt" IS NULL AND "deadLetterAt" IS NULL
		`, event.ID, w.workerID, message)
		if err != nil {
			return err
		}
		changed, err := result.RowsAffected()
		if err != nil {
			return err
		}
		if changed == 1 {
			w.logger.Error("Go quarantined outbox event after bounded retries; payload retained", "eventId", event.ID, "eventType", event.EventType, "attempts", event.Attempts, "error", message)
		} else if changed == 0 {
			w.logger.Warn("Go did not quarantine event because lease ownership or state changed", "eventId", event.ID)
		}
		return nil
	}
	delay := retryDelay(event.Attempts)
	result, err := w.db.ExecContext(ctx, `
		UPDATE "outbox_events"
		SET "lockedAt" = NULL, "lockedBy" = NULL,
		    "availableAt" = NOW() + ($3 * INTERVAL '1 millisecond'), "lastError" = $4
		WHERE "id" = $1 AND "lockedBy" = $2 AND "processedAt" IS NULL AND "deadLetterAt" IS NULL
	`, event.ID, w.workerID, delay.Milliseconds(), message)
	if err != nil {
		return err
	}
	changed, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if changed != 1 {
		w.logger.Warn("Go retry was not persisted because lease ownership or event state changed", "eventId", event.ID, "attempts", event.Attempts)
		return nil
	}
	w.logger.Error("Go outbox processing failed; retry persisted", "eventId", event.ID, "eventType", event.EventType, "attempts", event.Attempts, "retryDelayMs", delay.Milliseconds(), "error", message)
	return nil
}

func retryDelay(attempt int) time.Duration {
	exponent := attempt - 1
	if exponent < 0 {
		exponent = 0
	}
	if exponent > 12 {
		exponent = 12
	}
	delay := time.Second * time.Duration(1<<exponent)
	if delay > maxBackoff {
		return maxBackoff
	}
	return delay
}

func (w *Worker) publishNotifications(ctx context.Context, eventID string, notifications []outboxevents.Notification) error {
	batches, err := splitNotificationBatches(eventID, notifications, callbackBatchSize, callbackMaxPayloadSize)
	if err != nil {
		return err
	}
	for _, batch := range batches {
		payload, err := json.Marshal(publishRequest{EventID: eventID, Notifications: batch})
		if err != nil {
			return fmt.Errorf("encode notification callback: %w", err)
		}
		requestCtx, cancel := context.WithTimeout(ctx, 6*time.Second)
		request, err := http.NewRequestWithContext(requestCtx, http.MethodPost, w.apiBaseURL+"/internal/go-worker/publish-outbox-notifications", bytes.NewReader(payload))
		if err != nil {
			cancel()
			return err
		}
		request.Header.Set("Authorization", "Bearer "+w.apiToken)
		request.Header.Set("Content-Type", "application/json")
		request.Header.Set("Accept", "application/json")
		response, err := w.httpClient.Do(request)
		if err != nil {
			cancel()
			w.fanoutBreaker.Failure(time.Now())
			openUntil := w.fanoutBreaker.OpenUntil()
			observability.SetNotificationFanoutCircuitOpen(!openUntil.IsZero() && time.Now().Before(openUntil))
			return fmt.Errorf("send notification callback: %w", err)
		}
		// Drain a bounded response body so keep-alive connections can be reused
		// without allowing an unexpected large API response to consume memory.
		_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, 4096))
		_ = response.Body.Close()
		cancel()
		if response.StatusCode < 200 || response.StatusCode >= 300 {
			if response.StatusCode == http.StatusTooManyRequests || response.StatusCode >= 500 {
				w.fanoutBreaker.Failure(time.Now())
				openUntil := w.fanoutBreaker.OpenUntil()
				observability.SetNotificationFanoutCircuitOpen(!openUntil.IsZero() && time.Now().Before(openUntil))
			} else {
				w.fanoutBreaker.Success()
				observability.SetNotificationFanoutCircuitOpen(false)
			}
			return fmt.Errorf("notification callback returned HTTP %d", response.StatusCode)
		}
		w.fanoutBreaker.Success()
		observability.SetNotificationFanoutCircuitOpen(false)
	}
	return nil
}

// splitNotificationBatches keeps the serialized callback below Express's
// 50KB global JSON parser limit, with 10KB of headroom for parser/encoding
// differences. Item count remains capped independently by the route contract.
func splitNotificationBatches(eventID string, notifications []outboxevents.Notification, maxItems, maxBytes int) ([][]outboxevents.Notification, error) {
	if maxItems < 1 || maxBytes < 1 {
		return nil, errors.New("notification callback batch limits must be positive")
	}
	batches := make([][]outboxevents.Notification, 0)
	current := make([]outboxevents.Notification, 0, maxItems)
	for _, notification := range notifications {
		candidate := append(current, notification)
		payload, err := json.Marshal(publishRequest{EventID: eventID, Notifications: candidate})
		if err != nil {
			return nil, fmt.Errorf("encode notification callback batch: %w", err)
		}
		if len(candidate) > maxItems || len(payload) > maxBytes {
			if len(current) == 0 {
				return nil, fmt.Errorf("single notification callback exceeds %d-byte limit", maxBytes)
			}
			batches = append(batches, current)
			current = []outboxevents.Notification{notification}
			payload, err = json.Marshal(publishRequest{EventID: eventID, Notifications: current})
			if err != nil {
				return nil, fmt.Errorf("encode notification callback item: %w", err)
			}
			if len(payload) > maxBytes {
				return nil, fmt.Errorf("single notification callback exceeds %d-byte limit", maxBytes)
			}
			continue
		}
		current = candidate
	}
	if len(current) > 0 {
		batches = append(batches, current)
	}
	return batches, nil
}

func (w *Worker) pruneProcessed(parent context.Context) (int64, error) {
	ctx, cancel := context.WithTimeout(parent, 10*time.Second)
	defer cancel()
	result, err := w.db.ExecContext(ctx, `
		WITH candidates AS (
			SELECT "id" FROM "outbox_events"
			WHERE "processedAt" IS NOT NULL
			  AND "notificationsPublishedAt" IS NOT NULL
			  AND "processedAt" < NOW() - ($1 * INTERVAL '1 millisecond')
			ORDER BY "processedAt" ASC LIMIT $2 FOR UPDATE SKIP LOCKED
		)
		DELETE FROM "outbox_events" AS event USING candidates
		WHERE event."id" = candidates."id"
	`, processedRetention.Milliseconds(), retentionBatchSize)
	if err != nil {
		return 0, err
	}
	return result.RowsAffected()
}

func (w *Worker) reportHealth(parent context.Context) error {
	ctx, cancel := context.WithTimeout(parent, 5*time.Second)
	defer cancel()
	var pending, staleReady, expiredLeases, deadLetters, highAttempts int64
	var pendingFanout, staleFanout int64
	var oldest sql.NullTime
	err := w.db.QueryRowContext(ctx, `
		SELECT
			COUNT(*) FILTER (WHERE "processedAt" IS NULL AND "deadLetterAt" IS NULL),
			MIN("createdAt") FILTER (WHERE "processedAt" IS NULL AND "deadLetterAt" IS NULL),
			COUNT(*) FILTER (WHERE "processedAt" IS NULL AND "deadLetterAt" IS NULL AND "availableAt" <= NOW()
			  AND "createdAt" < NOW() - ($2 * INTERVAL '1 second')
			  AND ("lockedAt" IS NULL OR "lockedAt" < NOW() - ($1 * INTERVAL '1 second'))),
			COUNT(*) FILTER (WHERE "processedAt" IS NULL AND "deadLetterAt" IS NULL AND "lockedAt" IS NOT NULL
			  AND "lockedAt" < NOW() - ($1 * INTERVAL '1 second')),
			COUNT(*) FILTER (WHERE "processedAt" IS NULL AND "deadLetterAt" IS NOT NULL),
			COUNT(*) FILTER (WHERE "processedAt" IS NULL AND "deadLetterAt" IS NULL AND "attempts" >= $3),
			COUNT(*) FILTER (WHERE "processedAt" IS NOT NULL AND "notificationsPublishedAt" IS NULL),
			COUNT(*) FILTER (WHERE "processedAt" IS NOT NULL AND "notificationsPublishedAt" IS NULL
			  AND "notificationFanoutDeadLetterAt" IS NULL
			  AND "notificationFanoutAvailableAt" <= NOW()
			  AND "processedAt" < NOW() - ($2 * INTERVAL '1 second')
			  AND ("lockedAt" IS NULL OR "lockedAt" < NOW() - ($1 * INTERVAL '1 second')))
		FROM "outbox_events"
	`, int(leaseDuration.Seconds()), int(staleEventAge.Seconds()), 10).Scan(
		&pending, &oldest, &staleReady, &expiredLeases, &deadLetters, &highAttempts, &pendingFanout, &staleFanout,
	)
	if err != nil {
		return err
	}
	if staleReady == 0 && expiredLeases == 0 && deadLetters == 0 && highAttempts == 0 && staleFanout == 0 {
		return nil
	}
	var oldestValue any
	if oldest.Valid {
		oldestValue = oldest.Time
	}
	w.logger.Warn("Go outbox queue health anomaly",
		"pendingCount", pending,
		"oldestPendingCreatedAt", oldestValue,
		"staleReadyCount", staleReady,
		"expiredLeaseCount", expiredLeases,
		"deadLetterCount", deadLetters,
		"highAttemptCount", highAttempts,
		"pendingNotificationFanoutCount", pendingFanout,
		"staleNotificationFanoutCount", staleFanout,
	)
	return nil
}

func sleep(ctx context.Context, delay time.Duration) bool {
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}
