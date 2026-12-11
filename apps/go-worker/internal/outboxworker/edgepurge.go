package outboxworker

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"

	"marketplat/apps/go-worker/internal/outboxevents"
)

// maxEdgePurgeTags mirrors the Express producer/consumer bound in
// apps/api/src/shared/cache/edgePurge.ts and outbox.worker.ts.
const maxEdgePurgeTags = 100

type edgePurgePayload struct {
	Tags []string `json:"tags"`
}

// processEdgeCachePurge delivers one EDGE_CACHE_PURGE outbox event to the
// edge worker's purge endpoint and acknowledges the event. Delivery semantics
// mirror the Express consumer (deliverEdgePurgeTags): a permanent rejection
// (4xx other than 429, or a response the endpoint explicitly refuses) is
// logged and acknowledged, because a purge is harmless to lose — every cached
// entry still carries its own TTL — while 429/5xx/network failures are
// returned as errors so the normal outbox retry backoff applies.
func (w *Worker) processEdgeCachePurge(ctx context.Context, event *claimedEvent) error {
	var raw []byte
	err := w.db.QueryRowContext(ctx, `
		SELECT "payload" FROM "outbox_events"
		WHERE "id" = $1 AND "lockedBy" = $2 AND "processedAt" IS NULL AND "deadLetterAt" IS NULL
	`, event.ID, w.workerID).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return outboxevents.ErrEventNotOwned
	}
	if err != nil {
		return fmt.Errorf("load edge-cache purge payload: %w", err)
	}

	var payload edgePurgePayload
	if err := json.Unmarshal(raw, &payload); err != nil {
		return fmt.Errorf("decode edge-cache purge payload: %w", err)
	}
	if len(payload.Tags) < 1 || len(payload.Tags) > maxEdgePurgeTags {
		return errors.New("edge-cache purge payload has an invalid tag count")
	}
	for _, tag := range payload.Tags {
		if !validEdgePurgeTag(tag) {
			return errors.New("edge-cache purge payload contains an invalid tag")
		}
	}

	body, err := json.Marshal(payload)
	if err != nil {
		return fmt.Errorf("encode edge-cache purge request: %w", err)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, w.edgePurgeURL, bytes.NewReader(body))
	if err != nil {
		return fmt.Errorf("build edge-cache purge request: %w", err)
	}
	req.Header.Set("content-type", "application/json")
	req.Header.Set("x-purge-token", w.edgePurgeToken)

	res, err := w.httpClient.Do(req)
	if err != nil {
		return fmt.Errorf("deliver edge-cache purge: %w", err)
	}
	defer res.Body.Close()
	var reply struct {
		OK    *bool  `json:"ok"`
		Error string `json:"error"`
	}
	_ = json.NewDecoder(res.Body).Decode(&reply)

	if res.StatusCode >= 200 && res.StatusCode < 300 && reply.OK != nil && *reply.OK {
		return w.ackEdgeCachePurge(ctx, event)
	}
	if res.StatusCode >= 400 && res.StatusCode < 500 && res.StatusCode != http.StatusTooManyRequests {
		// Permanent rejection: acknowledge so the queue drains, same contract as
		// the Express consumer. The purge itself is harmless to lose.
		w.logger.Warn("Edge-cache purge rejected permanently; acknowledging event without delivery",
			"eventId", event.ID, "status", res.StatusCode, "detail", reply.Error)
		return w.ackEdgeCachePurge(ctx, event)
	}
	return fmt.Errorf("edge-cache purge endpoint returned HTTP %d: %s", res.StatusCode, reply.Error)
}

func (w *Worker) ackEdgeCachePurge(ctx context.Context, event *claimedEvent) error {
	result, err := w.db.ExecContext(ctx, `
		UPDATE "outbox_events"
		SET "processedAt" = NOW(), "lockedAt" = NULL, "lockedBy" = NULL, "lastError" = NULL
		WHERE "id" = $1 AND "lockedBy" = $2 AND "processedAt" IS NULL
	`, event.ID, w.workerID)
	if err != nil {
		return fmt.Errorf("acknowledge edge-cache purge event: %w", err)
	}
	changed, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if changed != 1 {
		return outboxevents.ErrEventNotOwned
	}
	return nil
}

func validEdgePurgeTag(tag string) bool {
	if tag == "" || len(tag) > 256 {
		return false
	}
	for _, r := range tag {
		if r < 0x21 || r > 0x7E {
			return false
		}
	}
	return true
}
