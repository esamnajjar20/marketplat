// Package analyticsbuffer buffers non-critical telemetry in Redis and writes it
// to PostgreSQL in bounded, idempotent batches. Business mutations never use
// this queue: it is exclusively for analytics_events.
package analyticsbuffer

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"time"

	"marketplat/apps/go-worker/internal/analyticsingest"
	"marketplat/apps/go-worker/internal/rediswire"
)

const (
	PendingKey                 = "analytics_buffer:pending"
	InflightKey                = "analytics_buffer:inflight"
	DeadLetterKey              = "analytics_buffer:dead_letter"
	BatchSize                  = 500
	MaxPendingEvents           = 5000
	MaxBatchesPerFlush         = 5
	MaxInflightBatchesPerFlush = 5
)

// stageBatchScript durably copies a bounded prefix to the inflight hash before
// trimming the source list. A crash can therefore cause replay, never loss.
const stageBatchScript = `
local pendingType = redis.call('TYPE', KEYS[1])
if type(pendingType) == 'table' then pendingType = pendingType.ok end
local inflightType = redis.call('TYPE', KEYS[2])
if type(inflightType) == 'table' then inflightType = inflightType.ok end
if pendingType ~= 'none' and pendingType ~= 'list' then
  return redis.error_reply('analytics pending key must be a Redis list')
end
if inflightType ~= 'none' and inflightType ~= 'hash' then
  return redis.error_reply('analytics inflight key must be a Redis hash')
end
local limit = tonumber(ARGV[2])
if not limit or limit < 1 then
  return redis.error_reply('analytics batch size must be positive')
end
local entries = redis.call('LRANGE', KEYS[1], 0, limit - 1)
-- Redis Lua cjson encodes an empty table as an object; callers require a JSON array.
if #entries == 0 then return '[]' end
if #entries > 0 then
  redis.call('HSET', KEYS[2], ARGV[1], cjson.encode(entries))
  redis.call('LTRIM', KEYS[1], #entries, -1)
end
return cjson.encode(entries)
`

const enqueueScript = `
local pendingType = redis.call('TYPE', KEYS[1])
if type(pendingType) == 'table' then pendingType = pendingType.ok end
if pendingType ~= 'none' and pendingType ~= 'list' then
  return redis.error_reply('analytics pending key must be a Redis list')
end
local current = redis.call('LLEN', KEYS[1])
local limit = tonumber(ARGV[1])
if not limit or limit < 1 then
  return redis.error_reply('analytics queue limit must be positive')
end
if current + (#ARGV - 1) > limit then
  return redis.error_reply('analytics queue is full')
end
for i = 2, #ARGV do
  redis.call('RPUSH', KEYS[1], ARGV[i])
end
return redis.call('LLEN', KEYS[1])
`

type Execer interface {
	ExecContext(context.Context, string, ...any) (sql.Result, error)
}

type Entry struct {
	Event     analyticsingest.Event `json:"event"`
	UserID    *string               `json:"userId"`
	CreatedAt time.Time             `json:"createdAt"`
}

type Result struct {
	Accepted       int64 `json:"accepted"`
	Queued         int64 `json:"queued"`
	Stored         int64 `json:"stored"`
	Backlog        int64 `json:"backlog"`
	Popped         int   `json:"popped"`
	Inserted       int64 `json:"inserted"`
	Duplicates     int64 `json:"duplicates"`
	Invalid        int   `json:"invalid"`
	BatchesStaged  int   `json:"batchesStaged"`
	BatchesRetried int   `json:"batchesRetried"`
}

type pendingBatch struct {
	id      string
	payload string
}

func Enqueue(ctx context.Context, redis *rediswire.Conn, request analyticsingest.Request) (Result, error) {
	if redis == nil {
		return Result{}, errors.New("analytics Redis connection is required")
	}
	if err := analyticsingest.Validate(request); err != nil {
		return Result{}, err
	}
	args := make([]string, 0, len(request.Events)+3)
	args = append(args, "1", PendingKey, strconv.Itoa(MaxPendingEvents))
	for _, event := range request.Events {
		entry := Entry{Event: event, UserID: cloneString(request.UserID), CreatedAt: time.Now().UTC()}
		encoded, err := json.Marshal(entry)
		if err != nil {
			return Result{}, fmt.Errorf("encode analytics event: %w", err)
		}
		args = append(args, string(encoded))
	}
	response, err := redis.EvalScript(ctx, enqueueScript, args...)
	if err != nil {
		return Result{}, fmt.Errorf("enqueue analytics events: %w", err)
	}
	backlog, ok := response.(int64)
	if !ok || backlog < 0 {
		return Result{}, errors.New("Redis analytics enqueue returned an invalid backlog count")
	}
	accepted := int64(len(request.Events))
	return Result{Accepted: accepted, Queued: accepted, Backlog: backlog}, nil
}

func Flush(ctx context.Context, db Execer, redis *rediswire.Conn) (Result, error) {
	result := Result{}
	if db == nil || redis == nil {
		return result, errors.New("analytics database and Redis connections are required")
	}
	if err := processInflight(ctx, db, redis, &result); err != nil {
		return result, err
	}
	// BANDWIDTH-01: an empty queue is the common case. LLEN costs a few dozen
	// bytes; the staging script costs ~1 KB even when it finds nothing. Any
	// LLEN error (e.g. wrong key type) falls through so the script reports it.
	if pendingListIsEmpty(ctx, redis, PendingKey) {
		result.Backlog = 0
		return result, nil
	}
	for batchNumber := 0; batchNumber < MaxBatchesPerFlush; batchNumber++ {
		batchID, err := newBatchID()
		if err != nil {
			return result, err
		}
		response, err := redis.EvalScript(ctx, stageBatchScript, "2", PendingKey, InflightKey, batchID, strconv.Itoa(BatchSize))
		if err != nil {
			return result, fmt.Errorf("stage analytics batch: %w", err)
		}
		encoded, ok := response.(string)
		if !ok {
			return result, errors.New("Redis analytics staging returned an unexpected response")
		}
		var raw []string
		if err := json.Unmarshal([]byte(encoded), &raw); err != nil {
			return result, fmt.Errorf("decode staged analytics entries: %w", err)
		}
		if len(raw) == 0 {
			break
		}
		result.Popped += len(raw)
		result.BatchesStaged++
		if err := persistBatch(ctx, db, redis, batchID, raw, &result); err != nil {
			return result, err
		}
	}
	backlogResponse, backlogErr := redis.Do(ctx, "LLEN", PendingKey)
	if backlogErr == nil {
		if backlog, ok := backlogResponse.(int64); ok && backlog >= 0 {
			result.Backlog = backlog
		}
	}
	return result, nil
}

func pendingListIsEmpty(ctx context.Context, redis *rediswire.Conn, key string) bool {
	response, err := redis.Do(ctx, "LLEN", key)
	if err != nil {
		return false
	}
	length, ok := response.(int64)
	return ok && length == 0
}

func processInflight(ctx context.Context, db Execer, redis *rediswire.Conn, result *Result) error {
	response, err := redis.Do(ctx, "HSCAN", InflightKey, "0", "COUNT", strconv.Itoa(MaxInflightBatchesPerFlush))
	if err != nil {
		return fmt.Errorf("scan analytics inflight batches: %w", err)
	}
	_, batches, err := parseHashScan(response)
	if err != nil {
		return err
	}
	for _, batch := range batches {
		result.BatchesRetried++
		var raw []string
		if err := json.Unmarshal([]byte(batch.payload), &raw); err != nil {
			return fmt.Errorf("decode analytics inflight batch %s: %w", batch.id, err)
		}
		if err := persistBatch(ctx, db, redis, batch.id, raw, result); err != nil {
			return err
		}
	}
	return nil
}

func persistBatch(ctx context.Context, db Execer, redis *rediswire.Conn, batchID string, raw []string, result *Result) error {
	valid := make([]Entry, 0, len(raw))
	type deadLetterEntry struct {
		index int
		value string
	}
	deadLetters := make([]deadLetterEntry, 0)
	seen := make(map[string]struct{}, len(raw))
	for index, encoded := range raw {
		var entry Entry
		if err := json.Unmarshal([]byte(encoded), &entry); err != nil {
			deadLetters = append(deadLetters, deadLetterEntry{index: index, value: deadLetterValue(batchID, index, encoded, "invalid JSON: "+err.Error())})
			continue
		}
		if entry.CreatedAt.IsZero() {
			entry.CreatedAt = time.Now().UTC()
		}
		if err := analyticsingest.Validate(analyticsingest.Request{UserID: entry.UserID, Events: []analyticsingest.Event{entry.Event}}); err != nil {
			deadLetters = append(deadLetters, deadLetterEntry{index: index, value: deadLetterValue(batchID, index, encoded, err.Error())})
			continue
		}
		if _, exists := seen[entry.Event.EventID]; exists {
			// A repeated stable event ID is a normal retry, not corrupt input.
			// Count it as a duplicate and let the first occurrence win.
			result.Duplicates++
			continue
		}
		seen[entry.Event.EventID] = struct{}{}
		valid = append(valid, entry)
	}

	// Persist malformed entries for operator review before acknowledging them.
	// The dead-letter hash intentionally has no TTL: analytics can be recovered
	// manually, and no malformed telemetry is silently discarded.
	if len(deadLetters) > 0 {
		args := []string{"HSET", DeadLetterKey}
		for _, item := range deadLetters {
			args = append(args, fmt.Sprintf("%s:%d", batchID, item.index), item.value)
		}
		if _, err := redis.Do(ctx, args...); err != nil {
			return fmt.Errorf("preserve invalid analytics entries from batch %s: %w", batchID, err)
		}
		result.Invalid += len(deadLetters)
	}

	if len(valid) > 0 {
		rows := make([]map[string]any, 0, len(valid))
		for _, entry := range valid {
			event := entry.Event
			rows = append(rows, map[string]any{
				"id": event.EventID, "event": event.Event, "sessionId": event.SessionID,
				"userId": entry.UserID, "metadata": rawJSONOrNull(event.Metadata),
				"path": event.Path, "referrer": event.Referrer, "createdAt": entry.CreatedAt.UTC(),
			})
		}
		payload, err := json.Marshal(rows)
		if err != nil {
			return fmt.Errorf("encode analytics SQL batch: %w", err)
		}
		inserted, err := db.ExecContext(ctx, `
			WITH incoming AS (
				SELECT * FROM jsonb_to_recordset($1::jsonb) AS x(
					"id" text, "event" text, "sessionId" text, "userId" text,
					"metadata" jsonb, "path" text, "referrer" text, "createdAt" timestamp
				)
			)
			INSERT INTO "analytics_events"
				("id", "event", "sessionId", "userId", "metadata", "path", "referrer", "createdAt")
			SELECT "id", "event"::"AnalyticsEventType", "sessionId", "userId", "metadata", "path", "referrer", "createdAt"
			FROM incoming
			ON CONFLICT ("id") DO NOTHING
		`, string(payload))
		if err != nil {
			return fmt.Errorf("insert analytics batch %s: %w", batchID, err)
		}
		count, err := inserted.RowsAffected()
		if err != nil {
			return fmt.Errorf("read analytics batch %s inserted rows: %w", batchID, err)
		}
		if count < 0 || count > int64(len(valid)) {
			return fmt.Errorf("analytics batch %s returned invalid inserted count %d", batchID, count)
		}
		result.Inserted += count
		result.Duplicates += int64(len(valid)) - count
	}

	cleanupCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
	defer cancel()
	if _, err := redis.Do(cleanupCtx, "HDEL", InflightKey, batchID); err != nil {
		return fmt.Errorf("acknowledge analytics batch %s: %w", batchID, err)
	}
	return nil
}

func rawJSONOrNull(raw json.RawMessage) any {
	if len(raw) == 0 {
		return nil
	}
	return raw
}

func deadLetterValue(batchID string, index int, raw, reason string) string {
	encoded, _ := json.Marshal(map[string]any{"batchId": batchID, "index": index, "reason": reason, "payload": raw})
	return string(encoded)
}

func cloneString(value *string) *string {
	if value == nil {
		return nil
	}
	cloned := *value
	return &cloned
}

func newBatchID() (string, error) {
	bytes := make([]byte, 16)
	if _, err := rand.Read(bytes); err != nil {
		return "", fmt.Errorf("generate analytics batch ID: %w", err)
	}
	return "go_" + hex.EncodeToString(bytes), nil
}

func parseHashScan(value any) (string, []pendingBatch, error) {
	parts, ok := value.([]any)
	if !ok || len(parts) != 2 {
		return "0", nil, errors.New("Redis HSCAN returned an unexpected response")
	}
	cursor, ok := parts[0].(string)
	if !ok {
		return "0", nil, errors.New("Redis HSCAN cursor is invalid")
	}
	values, ok := parts[1].([]any)
	if !ok || len(values)%2 != 0 {
		return "0", nil, errors.New("Redis HSCAN fields are invalid")
	}
	out := make([]pendingBatch, 0, len(values)/2)
	for i := 0; i < len(values); i += 2 {
		id, idOK := values[i].(string)
		payload, payloadOK := values[i+1].(string)
		if !idOK || !payloadOK {
			return "0", nil, errors.New("Redis HSCAN returned a non-string field")
		}
		out = append(out, pendingBatch{id: id, payload: payload})
	}
	return cursor, out, nil
}

func EnqueueScriptForTest() string { return enqueueScript }
func StageScriptForTest() string   { return stageBatchScript }
