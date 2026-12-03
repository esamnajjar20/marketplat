// Package notificationqueue is the PostgreSQL-backed replacement for the
// BullMQ notification queue. It keeps request-path producers on a single
// durable INSERT and performs all device discovery and provider calls in Go.
package notificationqueue

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"database/sql"
	"marketplat/apps/go-worker/internal/emailoutbox"
	"marketplat/apps/go-worker/internal/fcmpush"
	"marketplat/apps/go-worker/internal/observability"
	"marketplat/apps/go-worker/internal/rediswire"
	"marketplat/apps/go-worker/internal/webpush"
)

const (
	pollMin                = time.Second
	pollMax                = 25 * time.Second
	lease                  = 10 * time.Minute
	maxAttempts            = 12
	batchSize              = 30
	targetConcurrency      = 3
	leaseHeartbeatInterval = 30 * time.Second
	leaseHeartbeatTimeout  = 5 * time.Second
)

type Payload struct {
	Title            string `json:"title"`
	Body             string `json:"body"`
	URL              string `json:"url,omitempty"`
	Tag              string `json:"tag,omitempty"`
	Image            string `json:"image,omitempty"`
	Type             string `json:"type,omitempty"`
	Urgent           bool   `json:"urgent,omitempty"`
	BypassQuietHours bool   `json:"bypassQuietHours,omitempty"`
}

type Config struct {
	FCM                     *fcmpush.Client
	WebPush                 *webpush.Client
	APIBaseURL              string
	APIToken                string
	NativeEmailFallback     bool
	FrontendURL             string
	EmailFallbackGapMinutes int
	EmailOutbox             *emailoutbox.Worker
	PresenceRedis           *rediswire.Pool
}

type Worker struct {
	db                      *sql.DB
	logger                  *slog.Logger
	fcm                     *fcmpush.Client
	web                     *webpush.Client
	apiBaseURL              string
	apiToken                string
	httpClient              *http.Client
	workerID                string
	lastCleanup             time.Time
	nativeEmailFallback     bool
	frontendURL             string
	emailFallbackGapMinutes int
	emailOutbox             *emailoutbox.Worker
	presenceRedis           *rediswire.Pool
}

func New(db *sql.DB, logger *slog.Logger, cfg Config) *Worker {
	if logger == nil {
		logger = slog.Default()
	}
	gapMinutes := cfg.EmailFallbackGapMinutes
	if gapMinutes < 1 || gapMinutes > 10080 {
		gapMinutes = 60
	}
	return &Worker{db: db, logger: logger, fcm: cfg.FCM, web: cfg.WebPush, apiBaseURL: strings.TrimRight(strings.TrimSpace(cfg.APIBaseURL), "/"), apiToken: strings.TrimSpace(cfg.APIToken), nativeEmailFallback: cfg.NativeEmailFallback, frontendURL: strings.TrimRight(strings.TrimSpace(cfg.FrontendURL), "/"), emailFallbackGapMinutes: gapMinutes, emailOutbox: cfg.EmailOutbox, presenceRedis: cfg.PresenceRedis, httpClient: &http.Client{Timeout: 20 * time.Second, CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }}, workerID: fmt.Sprintf("go-notify-%d", time.Now().UnixNano())}
}

func (w *Worker) CheckReady(ctx context.Context) error {
	if w.db == nil {
		return errors.New("notification queue database is required")
	}
	var ready bool
	err := w.db.QueryRowContext(ctx, `SELECT to_regclass('go_notification_jobs') IS NOT NULL AND to_regclass('go_notification_delivery_targets') IS NOT NULL`).Scan(&ready)
	if err != nil {
		return fmt.Errorf("check Go notification queue schema: %w", err)
	}
	if !ready {
		return errors.New("Go notification queue migration is missing")
	}
	return nil
}

func (w *Worker) Run(ctx context.Context) error {
	if err := w.CheckReady(ctx); err != nil {
		return err
	}
	w.logger.Info("Go PostgreSQL notification queue started", "workerId", w.workerID)
	delay := pollMin
	for ctx.Err() == nil {
		if w.lastCleanup.IsZero() || time.Since(w.lastCleanup) >= 12*time.Hour {
			cleanupCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
			if err := w.cleanup(cleanupCtx); err != nil && ctx.Err() == nil {
				w.logger.Warn("Go notification queue retention cleanup failed", "error", err)
			}
			cancel()
			w.lastCleanup = time.Now()
		}
		startedAt := time.Now()
		worked, err := w.processOne(ctx)
		if worked {
			observability.RecordNotificationQueueJob(err == nil, time.Since(startedAt))
		}
		if err != nil && ctx.Err() == nil {
			w.logger.Error("Go notification queue job failed", "error", err)
		}
		if worked {
			delay = pollMin
		} else if delay < pollMax {
			delay *= 2
			if delay > pollMax {
				delay = pollMax
			}
		}
		timer := time.NewTimer(delay)
		select {
		case <-ctx.Done():
			timer.Stop()
			return nil
		case <-timer.C:
		}
	}
	return nil
}

type job struct {
	id, userID, kind string
	payload          []byte
	attempts         int
}
type target struct {
	id, channel, targetID string
	attempts              int
}

// cleanup bounds durable queue growth: successful deliveries are retained for
// 30 days for operations/debugging, dead letters for 90 days. The FK cascades
// delivery target rows, so one bounded parent delete cleans both tables.
func (w *Worker) cleanup(ctx context.Context) error {
	_, err := w.db.ExecContext(ctx, `WITH victims AS (
		SELECT "id" FROM "go_notification_jobs"
		WHERE ("completedAt" IS NOT NULL AND "completedAt" < NOW() - INTERVAL '30 days')
		   OR ("deadLetterAt" IS NOT NULL AND "deadLetterAt" < NOW() - INTERVAL '90 days')
		ORDER BY COALESCE("completedAt", "deadLetterAt") ASC
		LIMIT 300 FOR UPDATE SKIP LOCKED
	) DELETE FROM "go_notification_jobs" j USING victims v WHERE j."id"=v."id"`)
	return err
}

func (w *Worker) processOne(ctx context.Context) (bool, error) {
	var j job
	err := w.db.QueryRowContext(ctx, `
		WITH candidate AS (
			SELECT "id" FROM "go_notification_jobs"
			WHERE "completedAt" IS NULL AND "deadLetterAt" IS NULL AND "availableAt" <= NOW()
			  AND ("lockedAt" IS NULL OR "lockedAt" < NOW() - ($1 * INTERVAL '1 second'))
			ORDER BY "availableAt", "createdAt" LIMIT 1 FOR UPDATE SKIP LOCKED
		)
		UPDATE "go_notification_jobs" j SET "lockedAt"=NOW(), "lockedBy"=$2, "attempts"=j."attempts"+1
		FROM candidate c WHERE j."id"=c."id"
		RETURNING j."id", j."userId", j."jobType", j."payload", j."attempts"
	`, int(lease.Seconds()), w.workerID).Scan(&j.id, &j.userID, &j.kind, &j.payload, &j.attempts)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	workCtx, cancelWork := context.WithCancel(ctx)
	stopHeartbeat := w.startLeaseHeartbeat(workCtx, j, cancelWork)
	defer func() { stopHeartbeat(); cancelWork() }()

	if j.kind == "EMAIL_FALLBACK" {
		return true, w.processEmailFallback(workCtx, j)
	}
	var payload Payload
	if err := json.Unmarshal(j.payload, &payload); err != nil {
		return true, w.deadLetter(workCtx, j, "invalid push payload: "+err.Error())
	}
	if strings.TrimSpace(payload.Title) == "" || len(payload.Title) > 256 || len(payload.Body) > 4096 || len(payload.URL) > 2048 || len(payload.Tag) > 256 {
		return true, w.deadLetter(workCtx, j, "push payload validation failed")
	}
	quiet, err := w.quietHours(workCtx, j.userID, payload.Urgent)
	if err != nil {
		w.logger.Warn("Quiet-hours lookup failed; allowing push", "userId", j.userID, "error", err)
	}
	if quiet.Blocked && !payload.BypassQuietHours {
		result, updateErr := w.db.ExecContext(workCtx, `UPDATE "go_notification_jobs" SET "availableAt"=$3 + ($4 * INTERVAL '1 millisecond'), "attempts"=GREATEST("attempts"-1,0), "lockedAt"=NULL,"lockedBy"=NULL WHERE "id"=$1 AND "lockedBy"=$2`, j.id, w.workerID, time.Now().UTC(), quiet.ResumeInMs)
		return true, requireOneOwnedRow(result, updateErr, "defer quiet-hours notification job")
	}
	if (w.web == nil) && (w.fcm == nil || !w.fcm.Configured()) {
		return true, w.deadLetter(workCtx, j, "no Web Push or FCM provider configured on Go worker")
	}
	if err := w.seedTargets(workCtx, j.id, j.userID); err != nil {
		return true, w.retry(workCtx, j, err)
	}
	targets, err := w.claimTargets(workCtx, j.id)
	if err != nil {
		return true, w.retry(workCtx, j, err)
	}
	if err := w.deliverTargets(workCtx, j, payload, targets); err != nil {
		// Target persistence may have failed after a provider accepted the
		// request. Keep its target lease as the duplicate-delivery fence and
		// do not hot-loop the parent job while that lease is active.
		return true, w.retryAfterTargetLease(workCtx, j, err)
	}
	var pending int
	if err := w.db.QueryRowContext(workCtx, `SELECT COUNT(*) FROM "go_notification_delivery_targets" WHERE "jobId"=$1 AND "status"='PENDING'`, j.id).Scan(&pending); err != nil {
		return true, w.retry(workCtx, j, err)
	}
	if pending > 0 {
		result, updateErr := w.db.ExecContext(workCtx, `UPDATE "go_notification_jobs" SET "availableAt"=NOW()+INTERVAL '2 seconds',"lockedAt"=NULL,"lockedBy"=NULL WHERE "id"=$1 AND "lockedBy"=$2`, j.id, w.workerID)
		return true, requireOneOwnedRow(result, updateErr, "release notification job with pending targets")
	}
	result, updateErr := w.db.ExecContext(workCtx, `UPDATE "go_notification_jobs" SET "completedAt"=NOW(),"lockedAt"=NULL,"lockedBy"=NULL,"lastError"=NULL WHERE "id"=$1 AND "lockedBy"=$2`, j.id, w.workerID)
	return true, requireOneOwnedRow(result, updateErr, "complete notification job")
}

// startLeaseHeartbeat extends the job and its claimed target leases. If
// ownership cannot be renewed, cancellation prevents a stale worker from
// continuing provider calls while another instance may reclaim the work.
func (w *Worker) startLeaseHeartbeat(ctx context.Context, j job, cancel context.CancelFunc) func() {
	stop := make(chan struct{})
	done := make(chan struct{})
	go func() {
		defer close(done)
		ticker := time.NewTicker(leaseHeartbeatInterval)
		defer ticker.Stop()
		for {
			select {
			case <-stop:
				return
			case <-ctx.Done():
				return
			case <-ticker.C:
				heartbeatCtx, heartbeatCancel := context.WithTimeout(ctx, leaseHeartbeatTimeout)
				var ownedID string
				err := w.db.QueryRowContext(heartbeatCtx, `UPDATE "go_notification_jobs"
					SET "lockedAt"=NOW()
					WHERE "id"=$1 AND "lockedBy"=$2 AND "completedAt" IS NULL AND "deadLetterAt" IS NULL
					RETURNING "id"`, j.id, w.workerID).Scan(&ownedID)
				if err == nil {
					_, err = w.db.ExecContext(heartbeatCtx, `UPDATE "go_notification_delivery_targets"
						SET "lockedAt"=NOW()
						WHERE "jobId"=$1 AND "lockedBy"=$2 AND "status"='PENDING'`, j.id, w.workerID)
				}
				heartbeatCancel()
				if err != nil {
					w.logger.Error("Notification queue lease heartbeat failed; cancelling delivery", "jobId", j.id, "error", err)
					cancel()
					return
				}
			}
		}
	}()
	return func() {
		close(stop)
		<-done
	}
}

// deliverTargets runs a small fixed worker pool. This keeps provider traffic and
// concurrent database reads bounded even when a user owns many devices.
func (w *Worker) deliverTargets(ctx context.Context, j job, payload Payload, targets []target) error {
	if len(targets) == 0 {
		return nil
	}
	workers := min(targetConcurrency, len(targets))
	jobs := make(chan target)
	deliveryCtx, cancelDelivery := context.WithCancel(ctx)
	defer cancelDelivery()
	var wg sync.WaitGroup
	var firstErr error
	var errOnce sync.Once
	worker := func() {
		defer wg.Done()
		for t := range jobs {
			if deliveryCtx.Err() != nil {
				return
			}
			sendStartedAt := time.Now()
			outcome, sendErr := w.send(deliveryCtx, j.userID, payload, t)
			observability.RecordNotificationQueueTarget(t.channel, sendErr == nil, time.Since(sendStartedAt))
			if sendErr != nil {
				w.logger.Warn("Push target delivery failed", "channel", t.channel, "error", sendErr)
			}
			// Persist with the parent context: cancellation of sibling sends
			// after a lost lease must not prevent recording this target result.
			if err := w.persistTarget(ctx, j.id, t, outcome, sendErr); err != nil {
				errOnce.Do(func() {
					firstErr = err
					cancelDelivery()
				})
				return
			}
		}
	}
	wg.Add(workers)
	for range workers {
		go worker()
	}
	for _, t := range targets {
		select {
		case <-deliveryCtx.Done():
			close(jobs)
			wg.Wait()
			if firstErr != nil {
				return firstErr
			}
			return deliveryCtx.Err()
		case jobs <- t:
		}
	}
	close(jobs)
	wg.Wait()
	if firstErr != nil {
		return firstErr
	}
	return ctx.Err()
}

func requireOneOwnedRow(result sql.Result, err error, operation string) error {
	if err != nil {
		return err
	}
	if result == nil {
		return fmt.Errorf("%s: missing database result", operation)
	}
	rows, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("%s: inspect affected rows: %w", operation, err)
	}
	if rows != 1 {
		return fmt.Errorf("%s: worker no longer owns the job", operation)
	}
	return nil
}

func (w *Worker) seedTargets(ctx context.Context, jobID, userID string) error {
	if w.web != nil {
		if _, err := w.db.ExecContext(ctx, `INSERT INTO "go_notification_delivery_targets" ("id","jobId","channel","targetId") SELECT md5(random()::text||clock_timestamp()::text||s."id"),$1,'WEB_PUSH',s."id" FROM "push_subscriptions" s WHERE s."userId"=$2 ON CONFLICT ("jobId","channel","targetId") DO NOTHING`, jobID, userID); err != nil {
			return err
		}
	}
	if w.fcm != nil && w.fcm.Configured() {
		if _, err := w.db.ExecContext(ctx, `INSERT INTO "go_notification_delivery_targets" ("id","jobId","channel","targetId") SELECT md5(random()::text||clock_timestamp()::text||f."id"),$1,'FCM',f."id" FROM "fcm_device_tokens" f WHERE f."userId"=$2 ON CONFLICT ("jobId","channel","targetId") DO NOTHING`, jobID, userID); err != nil {
			return err
		}
	}
	return nil
}

func (w *Worker) claimTargets(ctx context.Context, jobID string) ([]target, error) {
	// A process crash must not leave targets at the retry ceiling pending forever.
	if _, err := w.db.ExecContext(ctx, `UPDATE "go_notification_delivery_targets"
		SET "status"='FAILED',"processedAt"=NOW(),"lockedAt"=NULL,"lockedBy"=NULL,
		    "lastError"=COALESCE("lastError",'maximum delivery attempts exhausted')
		WHERE "jobId"=$1 AND "status"='PENDING' AND "attempts">=$2
		  AND ("lockedAt" IS NULL OR "lockedAt"<NOW()-($3*INTERVAL '1 second'))`, jobID, maxAttempts, int(lease.Seconds())); err != nil {
		return nil, err
	}
	rows, err := w.db.QueryContext(ctx, `WITH candidates AS (SELECT "id" FROM "go_notification_delivery_targets" WHERE "jobId"=$1 AND "status"='PENDING' AND "availableAt"<=NOW() AND "attempts"<$3 AND ("lockedAt" IS NULL OR "lockedAt"<NOW()-($4*INTERVAL '1 second')) ORDER BY "createdAt" LIMIT $2 FOR UPDATE SKIP LOCKED) UPDATE "go_notification_delivery_targets" t SET "lockedAt"=NOW(),"lockedBy"=$5,"attempts"=t."attempts"+1 FROM candidates c WHERE t."id"=c."id" RETURNING t."id",t."channel",t."targetId",t."attempts"`, jobID, batchSize, maxAttempts, int(lease.Seconds()), w.workerID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []target
	for rows.Next() {
		var t target
		if err := rows.Scan(&t.id, &t.channel, &t.targetID, &t.attempts); err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

func (w *Worker) send(ctx context.Context, userID string, p Payload, t target) (string, error) {
	switch t.channel {
	case "WEB_PUSH":
		if w.web == nil {
			return "FAILED", errors.New("Web Push provider is not configured")
		}
		var sub webpush.Subscription
		err := w.db.QueryRowContext(ctx, `SELECT "endpoint","p256dh","auth" FROM "push_subscriptions" WHERE "id"=$1 AND "userId"=$2`, t.targetID, userID).Scan(&sub.Endpoint, &sub.P256DH, &sub.Auth)
		if errors.Is(err, sql.ErrNoRows) {
			return "GONE", nil
		}
		if err != nil {
			return "PENDING", err
		}
		body, _ := json.Marshal(p)
		ttl := 24 * time.Hour
		if p.Urgent {
			ttl = 3 * time.Hour
		}
		topic := ""
		if p.Tag != "" {
			sum := sha256.Sum256([]byte(p.Tag))
			topic = base64.RawURLEncoding.EncodeToString(sum[:])[:32]
		}
		outcome := w.web.Send(ctx, sub, body, ttl, p.Urgent, topic)
		switch outcome {
		case webpush.OutcomeSent:
			return "SENT", nil
		case webpush.OutcomeGone:
			_, _ = w.db.ExecContext(ctx, `DELETE FROM "push_subscriptions" WHERE "id"=$1 AND "userId"=$2`, t.targetID, userID)
			return "GONE", nil
		case webpush.OutcomeTransient:
			return "PENDING", errors.New("transient web push provider error")
		default:
			return "FAILED", errors.New("permanent web push provider error")
		}
	case "FCM":
		if w.fcm == nil || !w.fcm.Configured() {
			return "FAILED", errors.New("FCM provider is not configured")
		}
		var token string
		err := w.db.QueryRowContext(ctx, `SELECT "token" FROM "fcm_device_tokens" WHERE "id"=$1 AND "userId"=$2`, t.targetID, userID).Scan(&token)
		if errors.Is(err, sql.ErrNoRows) {
			return "GONE", nil
		}
		if err != nil {
			return "PENDING", err
		}
		outcome := w.fcm.Send(ctx, token, fcmpush.Payload{Title: p.Title, Body: p.Body, URL: p.URL, Tag: p.Tag})
		switch outcome {
		case fcmpush.OutcomeSent:
			return "SENT", nil
		case fcmpush.OutcomeGone:
			_, _ = w.db.ExecContext(ctx, `DELETE FROM "fcm_device_tokens" WHERE "id"=$1 AND "userId"=$2`, t.targetID, userID)
			return "GONE", nil
		case fcmpush.OutcomeTransient:
			return "PENDING", errors.New("transient FCM provider error")
		default:
			return "FAILED", errors.New("permanent FCM provider error")
		}
	default:
		return "FAILED", errors.New("unknown notification channel")
	}
}

func (w *Worker) persistTarget(ctx context.Context, jobID string, t target, status string, sendErr error) error {
	message := ""
	if sendErr != nil {
		message = sendErr.Error()
	}
	if status == "PENDING" && t.attempts < maxAttempts {
		delay := time.Duration(1<<min(t.attempts, 8)) * time.Second
		result, err := w.db.ExecContext(ctx, `UPDATE "go_notification_delivery_targets" SET "availableAt"=NOW()+($4*INTERVAL '1 second'),"lastError"=$5,"lockedAt"=NULL,"lockedBy"=NULL WHERE "id"=$1 AND "jobId"=$2 AND "lockedBy"=$3 AND "status"='PENDING'`, t.id, jobID, w.workerID, int(delay.Seconds()), message)
		return requireOneOwnedRow(result, err, "release notification delivery target")
	}
	if status == "PENDING" {
		status = "FAILED"
	}
	result, err := w.db.ExecContext(ctx, `UPDATE "go_notification_delivery_targets" SET "status"=$4,"processedAt"=NOW(),"lastError"=NULLIF($5,''),"lockedAt"=NULL,"lockedBy"=NULL WHERE "id"=$1 AND "jobId"=$2 AND "lockedBy"=$3 AND "status"='PENDING'`, t.id, jobID, w.workerID, status, message)
	return requireOneOwnedRow(result, err, "persist notification delivery target")
}

func (w *Worker) quietHours(ctx context.Context, userID string, urgent bool) (quietDecision, error) {
	var raw []byte
	if err := w.db.QueryRowContext(ctx, `SELECT "notificationPreferences" FROM "users" WHERE "id"=$1`, userID).Scan(&raw); err != nil {
		return quietDecision{}, err
	}
	var preferences map[string]any
	if len(raw) > 0 {
		_ = json.Unmarshal(raw, &preferences)
	}
	return evaluateQuietHours(preferences, urgent), nil
}

type quietDecision struct {
	Blocked    bool
	ResumeInMs int64
}

func parseClock(v any, dh, dm int) (int, int) {
	s, ok := v.(string)
	if !ok || len(s) < 4 || len(s) > 5 {
		return dh, dm
	}
	parts := strings.Split(s, ":")
	if len(parts) != 2 || len(parts[1]) != 2 || len(parts[0]) < 1 || len(parts[0]) > 2 {
		return dh, dm
	}
	h, hourErr := strconv.Atoi(parts[0])
	m, minuteErr := strconv.Atoi(parts[1])
	if hourErr != nil || minuteErr != nil {
		return dh, dm
	}
	for _, part := range parts {
		for _, r := range part {
			if r < '0' || r > '9' {
				return dh, dm
			}
		}
	}
	if h < 0 || m < 0 {
		return dh, dm
	}
	if h > 23 {
		h = 23
	}
	if m > 59 {
		m = 59
	}
	return h, m
}
func (w *Worker) retryAfterTargetLease(ctx context.Context, j job, cause error) error {
	msg := "target delivery persistence failed: " + cause.Error()
	delay := int(lease.Seconds()) + 30
	result, err := w.db.ExecContext(ctx, `UPDATE "go_notification_jobs"
		SET "availableAt"=NOW()+($3*INTERVAL '1 second'),
		    "attempts"=GREATEST("attempts"-1,0),
		    "lockedAt"=NULL,"lockedBy"=NULL,"lastError"=$4
		WHERE "id"=$1 AND "lockedBy"=$2`, j.id, w.workerID, delay, msg)
	return requireOneOwnedRow(result, err, "defer notification job until target leases expire")
}

func (w *Worker) retry(ctx context.Context, j job, cause error) error {
	msg := cause.Error()
	if j.attempts >= maxAttempts {
		return w.deadLetter(ctx, j, "maximum job attempts exhausted: "+msg)
	}
	delay := min(1<<min(j.attempts, 8), 300)
	result, err := w.db.ExecContext(ctx, `UPDATE "go_notification_jobs" SET "availableAt"=NOW()+($3*INTERVAL '1 second'),"lockedAt"=NULL,"lockedBy"=NULL,"lastError"=$4 WHERE "id"=$1 AND "lockedBy"=$2`, j.id, w.workerID, delay, msg)
	return requireOneOwnedRow(result, err, "retry notification job")
}
func (w *Worker) deadLetter(ctx context.Context, j job, msg string) error {
	result, err := w.db.ExecContext(ctx, `UPDATE "go_notification_jobs" SET "deadLetterAt"=NOW(),"lockedAt"=NULL,"lockedBy"=NULL,"lastError"=$3 WHERE "id"=$1 AND "lockedBy"=$2`, j.id, w.workerID, msg)
	return requireOneOwnedRow(result, err, "dead-letter notification job")
}
func (w *Worker) processEmailFallback(ctx context.Context, j job) error {
	var payload struct {
		Deferrals int `json:"deferrals"`
	}
	if err := json.Unmarshal(j.payload, &payload); err != nil || payload.Deferrals < 0 || payload.Deferrals > emailFallbackMaxDelay {
		return w.deadLetter(ctx, j, "invalid email fallback payload")
	}
	if w.nativeEmailFallback {
		return w.processEmailFallbackNative(ctx, j, payload.Deferrals)
	}
	if w.apiBaseURL == "" || w.apiToken == "" {
		return w.retry(ctx, j, errors.New("email fallback API callback is not configured"))
	}
	body, _ := json.Marshal(map[string]any{"userId": j.userID, "deferrals": payload.Deferrals, "jobId": j.id})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, w.apiBaseURL+"/internal/go-worker/process-email-fallback", bytes.NewReader(body))
	if err != nil {
		return w.retry(ctx, j, err)
	}
	req.Header.Set("Authorization", "Bearer "+w.apiToken)
	req.Header.Set("Content-Type", "application/json")
	resp, err := w.httpClient.Do(req)
	if err != nil {
		return w.retry(ctx, j, err)
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	_ = resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return w.retry(ctx, j, fmt.Errorf("email fallback API returned HTTP %d", resp.StatusCode))
	}
	return w.completeEmailFallback(ctx, j)
}
