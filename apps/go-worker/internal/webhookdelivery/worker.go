// Package webhookdelivery delivers a privacy-minimal, signed projection of
// selected completed MarketPlat outbox events to one operator-configured HTTPS
// endpoint. It never forwards the original outbox payload.
package webhookdelivery

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"
)

const (
	DefaultPollInterval = 2 * time.Second
	ClaimBatchSize      = 5
	MaxAttempts         = 12
	LeaseDuration       = 2 * time.Minute
	RequestTimeout      = 10 * time.Second
	MaxResponseBytes    = 2048
	MaxBackoff          = 6 * time.Hour
	DeliveredRetention  = 30 * 24 * time.Hour
	PruneInterval       = 10 * time.Minute
)

var eventTypes = []string{
	"FOLLOWED_ACTIVITY_NOTIFICATION",
	"SAVED_SEARCH_MATCH_NOTIFICATION",
	"MARKETPLACE_ORDER_NOTIFICATION",
}

// Config is intentionally environment-backed. The destination and signing
// secret are deployment-owned, not user-controlled, which avoids turning this
// worker into an arbitrary-URL fetch service.
type Config struct {
	URL    string
	Secret string
}

type Worker struct {
	db          *sql.DB
	logger      *slog.Logger
	endpoint    string
	secret      []byte
	httpClient  *http.Client
	workerID    string
	poll        time.Duration
	lastPruneAt time.Time
}

type delivery struct {
	ID         string
	EventID    string
	EventType  string
	Payload    []byte
	Attempts   int
	LeaseToken string
}

type Status struct {
	Pending         int64      `json:"pending"`
	Processing      int64      `json:"processing"`
	Delivered       int64      `json:"delivered"`
	Dead            int64      `json:"dead"`
	OldestPendingAt *time.Time `json:"oldestPendingAt"`
}

func ValidateConfig(cfg Config) error {
	endpoint := strings.TrimSpace(cfg.URL)
	secret := strings.TrimSpace(cfg.Secret)
	if endpoint == "" && secret == "" {
		return nil
	}
	if endpoint == "" || secret == "" {
		return errors.New("GO_WORKER_WEBHOOK_URL and GO_WORKER_WEBHOOK_SECRET must be configured together")
	}
	if len(secret) < 32 {
		return errors.New("GO_WORKER_WEBHOOK_SECRET must contain at least 32 characters")
	}
	parsed, err := url.Parse(endpoint)
	if err != nil || parsed == nil || parsed.Hostname() == "" || parsed.User != nil || parsed.Fragment != "" || parsed.RawQuery != "" {
		return errors.New("GO_WORKER_WEBHOOK_URL must be an absolute HTTPS URL without userinfo, query, or fragment")
	}
	if parsed.Scheme != "https" {
		host := strings.Trim(strings.ToLower(parsed.Hostname()), "[]")
		ip := net.ParseIP(host)
		if host != "localhost" && (ip == nil || !ip.IsLoopback()) {
			return errors.New("GO_WORKER_WEBHOOK_URL must use HTTPS (HTTP is allowed only for loopback development endpoints)")
		}
	}
	return nil
}

func New(db *sql.DB, logger *slog.Logger, cfg Config) *Worker {
	if logger == nil {
		logger = slog.Default()
	}
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.MaxIdleConns = 8
	transport.MaxIdleConnsPerHost = 4
	return &Worker{
		db: db, logger: logger, endpoint: strings.TrimSpace(cfg.URL), secret: []byte(strings.TrimSpace(cfg.Secret)),
		httpClient: &http.Client{
			Transport: transport,
			Timeout:   RequestTimeout,
			CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
				return http.ErrUseLastResponse
			},
		},
		workerID: fmt.Sprintf("go-webhook-%d-%d", os.Getpid(), time.Now().UnixNano()),
		poll:     DefaultPollInterval,
	}
}

func (w *Worker) CheckReady(ctx context.Context) error {
	if w == nil || w.db == nil {
		return errors.New("webhook delivery database is required")
	}
	if w.endpoint == "" || len(w.secret) < 32 {
		return errors.New("webhook delivery endpoint and signing secret are not configured")
	}
	if err := w.db.PingContext(ctx); err != nil {
		return fmt.Errorf("webhook delivery database is unavailable: %w", err)
	}
	var ready bool
	if err := w.db.QueryRowContext(ctx, `
		SELECT to_regclass('"outbox_events"') IS NOT NULL
		   AND to_regclass('"webhook_deliveries"') IS NOT NULL
	`).Scan(&ready); err != nil {
		return fmt.Errorf("check webhook delivery schema: %w", err)
	}
	if !ready {
		return errors.New("outbox_events or webhook_deliveries table is missing")
	}
	return nil
}

func (w *Worker) Run(ctx context.Context) error {
	if err := w.CheckReady(ctx); err != nil {
		return err
	}
	w.logger.Info("signed webhook delivery worker started", "workerId", w.workerID, "endpointHost", safeHost(w.endpoint))
	defer w.logger.Info("signed webhook delivery worker stopped", "workerId", w.workerID)
	idle := 0
	// BANDWIDTH-01: webhooks are not user-facing, so idle polling backs off to 60s (BANDWIDTH-02).
	idleBackoff := [...]time.Duration{2 * time.Second, 5 * time.Second, 10 * time.Second, 20 * time.Second, 30 * time.Second, 60 * time.Second}
	for ctx.Err() == nil {
		processed, err := w.ProcessBatch(ctx)
		if err != nil && ctx.Err() == nil {
			w.logger.Error("webhook delivery batch failed", "error", err)
		}
		if processed > 0 {
			idle = 0
			continue
		}
		idle++
		index := idle - 1
		if index >= len(idleBackoff) {
			index = len(idleBackoff) - 1
		}
		delay := idleBackoff[index]
		if !sleep(ctx, delay) {
			return nil
		}
	}
	return nil
}

// ProcessBatch first projects completed, allowlisted outbox rows into the
// durable delivery table, then claims a bounded page. Repeated calls are safe:
// eventId is unique and claims use SKIP LOCKED plus expiring leases.
func (w *Worker) ProcessBatch(ctx context.Context) (int, error) {
	if w == nil || w.db == nil {
		return 0, errors.New("webhook delivery database is required")
	}
	if _, err := w.enqueueCompletedEvents(ctx); err != nil {
		return 0, fmt.Errorf("enqueue completed outbox events for webhook delivery: %w", err)
	}
	now := time.Now().UTC()
	if w.lastPruneAt.IsZero() || now.Sub(w.lastPruneAt) >= PruneInterval {
		if err := w.pruneDelivered(ctx, now.Add(-DeliveredRetention)); err != nil {
			return 0, fmt.Errorf("prune delivered webhook history: %w", err)
		}
		w.lastPruneAt = now
	}
	items, err := w.claimBatch(ctx, now, ClaimBatchSize)
	if err != nil {
		return 0, fmt.Errorf("claim webhook deliveries: %w", err)
	}
	for _, item := range items {
		w.deliverOne(ctx, item)
	}
	return len(items), nil
}

func (w *Worker) enqueueCompletedEvents(ctx context.Context) (int64, error) {
	result, err := w.db.ExecContext(ctx, `
		INSERT INTO "webhook_deliveries"
		  ("eventId", "eventType", "aggregateType", "aggregateId", "payload", "status", "nextAttemptAt", "createdAt", "updatedAt")
		SELECT e."id", e."eventType", e."aggregateType", e."aggregateId",
		       jsonb_build_object(
		         'id', e."id",
		         'version', 1,
		         'type', e."eventType",
		         'aggregate', jsonb_build_object('type', e."aggregateType", 'id', e."aggregateId"),
		         'occurredAt', e."createdAt"
		       ),
		       'PENDING', NOW(), NOW(), NOW()
		FROM "outbox_events" e
		WHERE e."processedAt" IS NOT NULL
		  AND e."eventType" = ANY($1::text[])
		  AND e."createdAt" >= NOW() - INTERVAL '30 days'
		  AND NOT EXISTS (
		    SELECT 1 FROM "webhook_deliveries" d WHERE d."eventId" = e."id"
		  )
		ORDER BY e."createdAt" ASC, e."id" ASC
		LIMIT $2
		ON CONFLICT ("eventId") DO NOTHING
	`, eventTypes, ClaimBatchSize*5)
	if err != nil {
		return 0, err
	}
	return result.RowsAffected()
}

func (w *Worker) pruneDelivered(ctx context.Context, cutoff time.Time) error {
	_, err := w.db.ExecContext(ctx, `
		DELETE FROM "webhook_deliveries"
		WHERE "id" IN (
		  SELECT "id" FROM "webhook_deliveries"
		  WHERE "status" = 'DELIVERED' AND "deliveredAt" < $1
		  ORDER BY "deliveredAt" ASC
		  LIMIT 500
		  FOR UPDATE SKIP LOCKED
		)
	`, cutoff)
	return err
}

func (w *Worker) claimBatch(ctx context.Context, now time.Time, limit int) ([]delivery, error) {
	rows, err := w.db.QueryContext(ctx, `
		WITH candidates AS (
		  SELECT "id" FROM "webhook_deliveries"
		  WHERE ("status" = 'PENDING' AND "nextAttemptAt" <= $1::timestamp)
		     OR ("status" = 'PROCESSING' AND "lockedAt" <= $1::timestamp - ($2 * INTERVAL '1 second'))
		  ORDER BY "nextAttemptAt" ASC, "createdAt" ASC, "id" ASC
		  LIMIT $3
		  FOR UPDATE SKIP LOCKED
		), claimed AS (
		  UPDATE "webhook_deliveries" d
		  SET "status" = 'PROCESSING', "attempts" = d."attempts" + 1,
		      "lockedAt" = $1, "leaseToken" = gen_random_uuid(), "updatedAt" = $1
		  FROM candidates c
		  WHERE d."id" = c."id"
		  RETURNING d."id", d."eventId", d."eventType", d."payload", d."attempts", d."leaseToken"
		)
		SELECT "id"::text, "eventId", "eventType", "payload", "attempts", "leaseToken"::text
		FROM claimed
	`, now, int64(LeaseDuration.Seconds()), limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]delivery, 0, limit)
	for rows.Next() {
		var item delivery
		if err := rows.Scan(&item.ID, &item.EventID, &item.EventType, &item.Payload, &item.Attempts, &item.LeaseToken); err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return items, nil
}

func (w *Worker) deliverOne(parent context.Context, item delivery) {
	ctx, cancel := context.WithTimeout(parent, RequestTimeout)
	defer cancel()
	timestamp := fmt.Sprintf("%d", time.Now().UTC().Unix())
	signature := SignPayload(w.secret, timestamp, item.Payload)
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, w.endpoint, bytes.NewReader(item.Payload))
	if err != nil {
		w.failDelivery(item, 0, err, false)
		return
	}
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("User-Agent", "MarketPlat-Webhooks/1.0")
	request.Header.Set("X-MarketPlat-Event", item.EventType)
	request.Header.Set("X-MarketPlat-Delivery", item.ID)
	request.Header.Set("X-MarketPlat-Timestamp", timestamp)
	request.Header.Set("X-MarketPlat-Signature", "sha256="+signature)
	request.Header.Set("Idempotency-Key", item.EventID)

	response, err := w.httpClient.Do(request)
	if err != nil {
		w.failDelivery(item, 0, err, true)
		return
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, MaxResponseBytes))
	_ = response.Body.Close()
	if response.StatusCode >= 200 && response.StatusCode < 300 {
		if err := w.markDelivered(ctx, item, response.StatusCode); err != nil {
			w.logger.Error("could not acknowledge successful webhook delivery", "deliveryId", item.ID, "eventId", item.EventID, "error", err)
		}
		return
	}
	retryable := isRetryableStatus(response.StatusCode)
	w.failDelivery(item, response.StatusCode, fmt.Errorf("webhook endpoint returned HTTP %d", response.StatusCode), retryable)
}

func (w *Worker) markDelivered(ctx context.Context, item delivery, status int) error {
	result, err := w.db.ExecContext(ctx, `
		UPDATE "webhook_deliveries"
		SET "status" = 'DELIVERED', "deliveredAt" = NOW(), "responseStatus" = $3,
		    "lockedAt" = NULL, "leaseToken" = NULL, "lastError" = NULL, "updatedAt" = NOW()
		WHERE "id" = $1::uuid AND "leaseToken" = $2::uuid AND "status" = 'PROCESSING'
	`, item.ID, item.LeaseToken, status)
	if err != nil {
		return err
	}
	updated, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if updated != 1 {
		w.logger.Warn("webhook delivery lease was lost before acknowledgement", "deliveryId", item.ID, "eventId", item.EventID)
	}
	return nil
}

func (w *Worker) failDelivery(item delivery, status int, failure error, retryable bool) {
	message := strings.TrimSpace(failure.Error())
	if len(message) > 900 {
		message = message[:900]
	}
	dead := !retryable || item.Attempts >= MaxAttempts
	nextStatus := "PENDING"
	delay := BackoffForAttempt(item.Attempts)
	if dead {
		nextStatus = "DEAD"
		delay = 0
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	_, err := w.db.ExecContext(ctx, `
		UPDATE "webhook_deliveries"
		SET "status" = $3, "nextAttemptAt" = NOW() + ($4 * INTERVAL '1 second'),
		    "responseStatus" = NULLIF($5, 0), "lastError" = $6,
		    "lockedAt" = NULL, "leaseToken" = NULL, "updatedAt" = NOW()
		WHERE "id" = $1::uuid AND "leaseToken" = $2::uuid AND "status" = 'PROCESSING'
	`, item.ID, item.LeaseToken, nextStatus, int64(delay.Seconds()), status, message)
	if err != nil {
		w.logger.Error("could not persist webhook retry state; lease recovery will reclaim delivery", "deliveryId", item.ID, "error", err)
		return
	}
	if dead {
		w.logger.Error("webhook delivery moved to dead letter", "deliveryId", item.ID, "eventId", item.EventID, "eventType", item.EventType, "httpStatus", status, "error", message)
	} else {
		w.logger.Warn("webhook delivery scheduled for retry", "deliveryId", item.ID, "eventId", item.EventID, "attempt", item.Attempts, "retryAfterSeconds", int64(delay.Seconds()), "httpStatus", status)
	}
}

func ReadStatus(ctx context.Context, db *sql.DB) (Status, error) {
	if db == nil {
		return Status{}, errors.New("webhook delivery database is required")
	}
	var status Status
	var oldest sql.NullTime
	err := db.QueryRowContext(ctx, `
		SELECT COUNT(*) FILTER (WHERE "status" = 'PENDING'),
		       COUNT(*) FILTER (WHERE "status" = 'PROCESSING'),
		       COUNT(*) FILTER (WHERE "status" = 'DELIVERED'),
		       COUNT(*) FILTER (WHERE "status" = 'DEAD'),
		       MIN("createdAt") FILTER (WHERE "status" = 'PENDING')
		FROM "webhook_deliveries"
	`).Scan(&status.Pending, &status.Processing, &status.Delivered, &status.Dead, &oldest)
	if err != nil {
		return Status{}, err
	}
	if oldest.Valid {
		value := oldest.Time.UTC()
		status.OldestPendingAt = &value
	}
	return status, nil
}

func SignPayload(secret []byte, timestamp string, body []byte) string {
	mac := hmac.New(sha256.New, secret)
	_, _ = mac.Write([]byte(timestamp + "."))
	_, _ = mac.Write(body)
	return hex.EncodeToString(mac.Sum(nil))
}

func VerifySignature(secret []byte, timestamp string, body []byte, provided string) bool {
	provided = strings.TrimSpace(strings.TrimPrefix(provided, "sha256="))
	decoded, err := hex.DecodeString(provided)
	if err != nil || len(decoded) != sha256.Size {
		return false
	}
	expected, err := hex.DecodeString(SignPayload(secret, timestamp, body))
	if err != nil {
		return false
	}
	return hmac.Equal(decoded, expected)
}

func isRetryableStatus(status int) bool {
	return status == http.StatusRequestTimeout || status == http.StatusTooManyRequests || status >= 500
}

func BackoffForAttempt(attempt int) time.Duration {
	if attempt < 1 {
		attempt = 1
	}
	delay := 30 * time.Second
	for n := 1; n < attempt && delay < MaxBackoff; n++ {
		delay *= 2
	}
	if delay > MaxBackoff {
		delay = MaxBackoff
	}
	return delay
}

func sleep(ctx context.Context, duration time.Duration) bool {
	timer := time.NewTimer(duration)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}

func safeHost(endpoint string) string {
	parsed, err := url.Parse(endpoint)
	if err != nil {
		return "invalid"
	}
	return parsed.Hostname()
}

// Keep the payload type explicit for consumers and for tests that assert the
// webhook contract never includes the raw outbox payload.
type EventEnvelope struct {
	ID         string         `json:"id"`
	Version    int            `json:"version"`
	Type       string         `json:"type"`
	Aggregate  EventAggregate `json:"aggregate"`
	OccurredAt time.Time      `json:"occurredAt"`
}

type EventAggregate struct {
	Type string `json:"type"`
	ID   string `json:"id"`
}

// MarshalEnvelope is used by tests and adapters that need to create the same
// privacy-minimal wire shape as the SQL projection.
func MarshalEnvelope(eventID, eventType, aggregateType, aggregateID string, occurredAt time.Time) ([]byte, error) {
	if strings.TrimSpace(eventID) == "" || strings.TrimSpace(eventType) == "" || strings.TrimSpace(aggregateType) == "" || strings.TrimSpace(aggregateID) == "" {
		return nil, errors.New("event identity and aggregate are required")
	}
	return json.Marshal(EventEnvelope{
		ID: eventID, Version: 1, Type: eventType,
		Aggregate:  EventAggregate{Type: aggregateType, ID: aggregateID},
		OccurredAt: occurredAt.UTC(),
	})
}
