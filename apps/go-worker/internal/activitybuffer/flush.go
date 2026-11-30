package activitybuffer

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"marketplat/apps/go-worker/internal/rediswire"
)

const (
	RedisKey            = "activity_buffer:pending"
	InflightKey         = "activity_buffer:inflight"
	DeadLetterKey       = "activity_buffer:dead_letter"
	DeadLetterExpiryKey = "activity_buffer:dead_letter:expiry"
	BatchSize           = 500
	InflightScanCount   = 64
	DeadLetterRetention = 90 * 24 * 60 * 60
	RetentionSeconds    = 24 * 60 * 60
)

// stageBatchScript stores the batch in the durable inflight hash BEFORE it
// trims the pending list. If the worker stops between these operations, the
// same entries may exist in both keys, but the database idempotency key makes
// that replay harmless. The reverse ordering could lose entries on a crash.
const stageBatchScript = `
local pendingType = redis.call('TYPE', KEYS[1])
if type(pendingType) == 'table' then pendingType = pendingType.ok end
local inflightType = redis.call('TYPE', KEYS[2])
if type(inflightType) == 'table' then inflightType = inflightType.ok end
if pendingType ~= 'none' and pendingType ~= 'list' then
  return redis.error_reply('activity pending key must be a Redis list')
end
if inflightType ~= 'none' and inflightType ~= 'hash' then
  return redis.error_reply('activity inflight key must be a Redis hash')
end
local limit = tonumber(ARGV[2])
if not limit or limit < 1 then
  return redis.error_reply('activity batch size must be positive')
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

// storeDeadLettersScript gives each poison record its own expiry. Refreshing a
// single Redis hash TTL on every insert would otherwise keep the oldest
// records forever whenever new dead letters arrive more often than 90 days.
const storeDeadLettersScript = `
local retention = tonumber(ARGV[1])
local now = tonumber(ARGV[2])
if not retention or retention < 1 or not now then
  return redis.error_reply('invalid activity dead-letter retention')
end
for i = 3, #ARGV, 3 do
  redis.call('HSET', KEYS[1], ARGV[i], ARGV[i + 1])
  redis.call('ZADD', KEYS[2], ARGV[i + 2], ARGV[i])
end
local expired = redis.call('ZRANGEBYSCORE', KEYS[2], '-inf', now - retention)
for _, field in ipairs(expired) do
  redis.call('HDEL', KEYS[1], field)
  redis.call('ZREM', KEYS[2], field)
end
redis.call('EXPIRE', KEYS[1], retention)
redis.call('EXPIRE', KEYS[2], retention)
return #expired
`

type Result struct {
	Popped   int   `json:"popped"`
	Inserted int64 `json:"inserted"`
	Invalid  int   `json:"invalid"`
	Requeued int   `json:"requeued"`
}

type entry struct {
	UserID         string          `json:"userId"`
	Type           string          `json:"type"`
	Title          string          `json:"title"`
	Description    *string         `json:"description"`
	EntityType     *string         `json:"entityType"`
	EntityID       *string         `json:"entityId"`
	Metadata       json.RawMessage `json:"metadata"`
	IdempotencyKey string          `json:"idempotencyKey"`
	CreatedAt      time.Time       `json:"createdAt"`
}

var activityTypes = map[string]struct{}{
	"AD_CREATED": {}, "AD_UPDATED": {}, "AD_DELETED": {},
	"PRODUCT_CREATED": {}, "PRODUCT_UPDATED": {}, "PRODUCT_DELETED": {},
	"SERVICE_CREATED": {}, "SERVICE_UPDATED": {}, "SERVICE_DELETED": {},
	"STORE_CREATED": {}, "STORE_UPDATED": {}, "FAVORITE_ADDED": {},
	"FAVORITE_REMOVED": {}, "STORE_FOLLOWED": {}, "STORE_UNFOLLOWED": {},
	"MESSAGE_SENT": {}, "SERVICE_REQUEST_CREATED": {}, "SERVICE_REQUEST_STATUS_CHANGED": {},
	"APPOINTMENT_BOOKED": {}, "APPOINTMENT_CANCELLED": {}, "PROFILE_UPDATED": {}, "PASSWORD_CHANGED": {},
}
var entityTypes = map[string]struct{}{
	"AD": {}, "PRODUCT": {}, "SERVICE_LISTING": {}, "STORE": {},
	"CONVERSATION": {}, "SERVICE_REQUEST": {}, "APPOINTMENT": {},
}

type transactionBeginner interface {
	BeginTx(context.Context, *sql.TxOptions) (*sql.Tx, error)
}

func Flush(ctx context.Context, db transactionBeginner, redis *rediswire.Conn) (Result, error) {
	result := Result{}

	// Recover durable batches first. A successful SQL INSERT followed by a
	// crash before HDEL is safe: idempotencyKey makes the database replay a no-op.
	if err := processInflight(ctx, db, redis, &result); err != nil {
		return result, err
	}

	// BANDWIDTH-01: skip the ~1 KB staging script when the pending list is empty.
	// A LLEN error falls through so the script reports the real problem.
	if lengthResponse, lengthErr := redis.Do(ctx, "LLEN", RedisKey); lengthErr == nil {
		if length, ok := lengthResponse.(int64); ok && length == 0 {
			return result, nil
		}
	}

	batchID, err := newBatchID()
	if err != nil {
		return result, err
	}
	response, err := redis.EvalScript(ctx, stageBatchScript, "2", RedisKey, InflightKey, batchID, strconv.Itoa(BatchSize))
	if err != nil {
		return result, fmt.Errorf("stage activity buffer batch: %w", err)
	}
	encoded, ok := response.(string)
	if !ok {
		return result, errors.New("Redis activity-buffer staging returned an unexpected response")
	}
	raw, err := decodeRawBatch(encoded)
	if err != nil {
		if deadErr := deadLetterMalformedBatch(ctx, redis, batchID, encoded, err); deadErr != nil {
			return result, deadErr
		}
		result.Invalid++
		return result, nil
	}
	result.Popped = len(raw)
	if len(raw) == 0 {
		return result, nil
	}
	if err := processStagedBatch(ctx, db, redis, batchID, raw, &result); err != nil {
		return result, err
	}
	return result, nil
}

func processInflight(ctx context.Context, db transactionBeginner, redis *rediswire.Conn, result *Result) error {
	// HSCAN bounds Redis response memory when a long outage has accumulated
	// thousands of staged batches. Entries acknowledged during this scan may
	// shift hash buckets; any skipped entry is safely picked up from cursor 0
	// on the next flush because it remains in the inflight hash.
	cursor := "0"
	for {
		response, err := redis.Do(ctx, "HSCAN", InflightKey, cursor, "COUNT", strconv.Itoa(InflightScanCount))
		if err != nil {
			return fmt.Errorf("scan inflight activity batches: %w", err)
		}
		nextCursor, batches, err := parseHashScan(response)
		if err != nil {
			return err
		}
		cursor = nextCursor
		for _, batch := range batches {
			raw, err := decodeRawBatch(batch.payload)
			if err != nil {
				if deadErr := deadLetterMalformedBatch(ctx, redis, batch.id, batch.payload, err); deadErr != nil {
					return deadErr
				}
				result.Invalid++
				continue
			}
			if err := processStagedBatch(ctx, db, redis, batch.id, raw, result); err != nil {
				return err
			}
		}
		if cursor == "0" {
			break
		}
	}
	return nil
}

type pendingBatch struct {
	id      string
	payload string
}

type activityDeadLetter struct {
	Raw      string    `json:"raw"`
	Reason   string    `json:"reason"`
	BatchID  string    `json:"batchId"`
	Index    int       `json:"index"`
	FailedAt time.Time `json:"failedAt"`
}

type activityDBEntry struct {
	item entry
	raw  string
	idx  int
}

func processStagedBatch(ctx context.Context, db transactionBeginner, redis *rediswire.Conn, batchID string, raw []string, result *Result) error {
	entries := make([]activityDBEntry, 0, len(raw))
	deadLetters := make([]activityDeadLetter, 0)
	for index, item := range raw {
		var decoded entry
		if err := json.Unmarshal([]byte(item), &decoded); err != nil {
			deadLetters = append(deadLetters, activityDeadLetter{Raw: item, Reason: "invalid_json", BatchID: batchID, Index: index, FailedAt: time.Now().UTC()})
			result.Invalid++
			continue
		}
		if !validEntry(decoded) {
			deadLetters = append(deadLetters, activityDeadLetter{Raw: item, Reason: "validation_failed", BatchID: batchID, Index: index, FailedAt: time.Now().UTC()})
			result.Invalid++
			continue
		}
		entries = append(entries, activityDBEntry{item: decoded, raw: item, idx: index})
	}

	if len(entries) > 0 {
		tx, err := db.BeginTx(ctx, nil)
		if err != nil {
			return fmt.Errorf("begin activity batch %s transaction: %w", batchID, err)
		}
		committed := false
		defer func() {
			if !committed {
				_ = tx.Rollback()
			}
		}()
		// Lock the owning users for the duration of this transaction. This both
		// identifies already-deleted accounts and prevents a concurrent delete
		// from racing the subsequent activity insert.
		userIDs := make([]string, 0, len(entries))
		seenUsers := make(map[string]struct{}, len(entries))
		for _, value := range entries {
			if _, exists := seenUsers[value.item.UserID]; !exists {
				seenUsers[value.item.UserID] = struct{}{}
				userIDs = append(userIDs, value.item.UserID)
			}
		}
		userRows, err := tx.QueryContext(ctx, `SELECT "id" FROM "users" WHERE "id" = ANY($1::text[]) FOR KEY SHARE`, userIDs)
		if err != nil {
			return fmt.Errorf("lock activity users in batch %s: %w", batchID, err)
		}
		foundUsers := make(map[string]struct{}, len(userIDs))
		for userRows.Next() {
			var userID string
			if err := userRows.Scan(&userID); err != nil {
				userRows.Close()
				return fmt.Errorf("scan activity user in batch %s: %w", batchID, err)
			}
			foundUsers[userID] = struct{}{}
		}
		if err := userRows.Err(); err != nil {
			userRows.Close()
			return fmt.Errorf("iterate activity users in batch %s: %w", batchID, err)
		}
		if err := userRows.Close(); err != nil {
			return fmt.Errorf("close activity user rows: %w", err)
		}
		validItems := make([]activityDBEntry, 0, len(entries))
		for _, value := range entries {
			if _, exists := foundUsers[value.item.UserID]; !exists {
				deadLetters = append(deadLetters, activityDeadLetter{Raw: value.raw, Reason: "user_not_found", BatchID: batchID, Index: value.idx, FailedAt: time.Now().UTC()})
				result.Invalid++
				continue
			}
			validItems = append(validItems, value)
		}

		if len(validItems) > 0 {
			if _, err := tx.ExecContext(ctx, `SAVEPOINT activity_buffer_bulk_insert`); err != nil {
				return fmt.Errorf("create activity batch %s insert savepoint: %w", batchID, err)
			}
			values := make([]entry, 0, len(validItems))
			for _, value := range validItems {
				values = append(values, value.item)
			}
			validPayload, err := json.Marshal(values)
			if err != nil {
				return err
			}
			inserted, insertErr := insertActivityEntries(ctx, tx, validPayload)
			if insertErr == nil {
				result.Inserted += inserted
			} else if !isRowDataError(insertErr) {
				return fmt.Errorf("insert activity batch %s: %w", batchID, insertErr)
			} else {
				// One malformed row must not poison the whole in-flight batch. The
				// savepoint recovers the transaction, then valid rows are retried
				// individually so only the offending rows enter the DLQ.
				if _, rollbackErr := tx.ExecContext(ctx, `ROLLBACK TO SAVEPOINT activity_buffer_bulk_insert`); rollbackErr != nil {
					return fmt.Errorf("recover activity batch %s after row data error: %w (rollback: %v)", batchID, insertErr, rollbackErr)
				}
				for _, value := range validItems {
					one, marshalErr := json.Marshal([]entry{value.item})
					if marshalErr != nil {
						return fmt.Errorf("encode isolated activity row in batch %s: %w", batchID, marshalErr)
					}
					if _, savepointErr := tx.ExecContext(ctx, `SAVEPOINT activity_buffer_row_insert`); savepointErr != nil {
						return fmt.Errorf("create isolated activity row savepoint in batch %s: %w", batchID, savepointErr)
					}
					rowInserted, rowErr := insertActivityEntries(ctx, tx, one)
					if rowErr != nil {
						if !isRowDataError(rowErr) {
							return fmt.Errorf("insert isolated activity row in batch %s: %w", batchID, rowErr)
						}
						if _, rollbackErr := tx.ExecContext(ctx, `ROLLBACK TO SAVEPOINT activity_buffer_row_insert`); rollbackErr != nil {
							return fmt.Errorf("rollback isolated activity row in batch %s: %w (original: %v)", batchID, rollbackErr, rowErr)
						}
						if _, releaseErr := tx.ExecContext(ctx, `RELEASE SAVEPOINT activity_buffer_row_insert`); releaseErr != nil {
							return fmt.Errorf("release rejected activity row savepoint in batch %s: %w", batchID, releaseErr)
						}
						deadLetters = append(deadLetters, activityDeadLetter{
							Raw: value.raw, Reason: "database_row_rejected: " + truncateError(rowErr),
							BatchID: batchID, Index: value.idx, FailedAt: time.Now().UTC(),
						})
						result.Invalid++
						continue
					}
					if _, releaseErr := tx.ExecContext(ctx, `RELEASE SAVEPOINT activity_buffer_row_insert`); releaseErr != nil {
						return fmt.Errorf("release isolated activity row savepoint in batch %s: %w", batchID, releaseErr)
					}
					result.Inserted += rowInserted
				}
			}
		}
		if err := tx.Commit(); err != nil {
			return fmt.Errorf("commit activity batch %s: %w", batchID, err)
		}
		committed = true
	}

	// Dead-letter records are persisted before the inflight batch is ACKed. If
	// this write fails or the process crashes, the same deterministic fields are
	// written again and successful DB rows remain safe through idempotency keys.
	if len(deadLetters) > 0 {
		if err := storeDeadLetters(ctx, redis, batchID, deadLetters); err != nil {
			return err
		}
	}

	ackCtx, cancel := compensationContext(ctx)
	defer cancel()
	if _, err := redis.Do(ackCtx, "HDEL", InflightKey, batchID); err != nil {
		return fmt.Errorf("acknowledge activity batch %s in Redis: %w", batchID, err)
	}
	return nil
}

func deadLetterMalformedBatch(ctx context.Context, redis *rediswire.Conn, batchID, payload string, cause error) error {
	item := activityDeadLetter{
		Raw: payload, Reason: "invalid_batch_payload: " + cause.Error(),
		BatchID: batchID, Index: -1, FailedAt: time.Now().UTC(),
	}
	encoded, err := json.Marshal(item)
	if err != nil {
		return fmt.Errorf("encode malformed activity batch dead-letter: %w", err)
	}
	field := batchID + ":batch"
	if err := storeDeadLetterPayload(ctx, redis, field, string(encoded), item.FailedAt); err != nil {
		return fmt.Errorf("persist malformed activity batch dead-letter: %w", err)
	}

	ackCtx, cancel := compensationContext(ctx)
	defer cancel()
	if _, err := redis.Do(ackCtx, "HDEL", InflightKey, batchID); err != nil {
		return fmt.Errorf("acknowledge malformed activity batch %s: %w", batchID, err)
	}
	return nil
}

type sqlStateError interface {
	SQLState() string
}

func isRowDataError(err error) bool {
	var stateErr sqlStateError
	if !errors.As(err, &stateErr) {
		return false
	}
	code := stateErr.SQLState()
	return strings.HasPrefix(code, "22") || strings.HasPrefix(code, "23")
}

func truncateError(err error) string {
	message := err.Error()
	if len(message) > 500 {
		return message[:500]
	}
	return message
}

func insertActivityEntries(ctx context.Context, tx *sql.Tx, payload []byte) (int64, error) {
	result, err := tx.ExecContext(ctx, `
		WITH entries AS (
			SELECT * FROM jsonb_to_recordset($1::jsonb) AS x(
				"userId" text, "type" text, "title" text, "description" text,
				"entityType" text, "entityId" text, "metadata" jsonb,
				"idempotencyKey" text, "createdAt" timestamptz
			)
		), eligible AS MATERIALIZED (
			SELECT e.* FROM entries e
			JOIN "users" u ON u."id" = e."userId"
		)
		INSERT INTO "user_activities"
			("id", "userId", "type", "title", "description", "entityType", "entityId", "metadata", "idempotencyKey", "createdAt")
		SELECT 'go_' || md5(random()::text || clock_timestamp()::text || e."idempotencyKey"),
			e."userId", e."type"::"UserActivityType", e."title", e."description", e."entityType"::"ActivityEntityType", e."entityId",
			e."metadata", e."idempotencyKey", e."createdAt"
		FROM eligible e
		ON CONFLICT ("idempotencyKey") DO NOTHING
	`, string(payload))
	if err != nil {
		return 0, err
	}
	return result.RowsAffected()
}

func storeDeadLetters(ctx context.Context, redis *rediswire.Conn, batchID string, records []activityDeadLetter) error {
	args := []string{"2", DeadLetterKey, DeadLetterExpiryKey,
		strconv.Itoa(DeadLetterRetention), strconv.FormatInt(time.Now().Unix(), 10)}
	for _, item := range records {
		encoded, err := json.Marshal(item)
		if err != nil {
			return fmt.Errorf("encode activity dead-letter record: %w", err)
		}
		field := fmt.Sprintf("%s:%d", batchID, item.Index)
		args = append(args, field, string(encoded), strconv.FormatInt(item.FailedAt.Unix(), 10))
	}
	if _, err := redis.EvalScript(ctx, storeDeadLettersScript, args...); err != nil {
		return fmt.Errorf("persist activity dead-letter records with expiry: %w", err)
	}
	return nil
}

func storeDeadLetterPayload(ctx context.Context, redis *rediswire.Conn, field, payload string, failedAt time.Time) error {
	args := []string{"2", DeadLetterKey, DeadLetterExpiryKey,
		strconv.Itoa(DeadLetterRetention), strconv.FormatInt(time.Now().Unix(), 10),
		field, payload, strconv.FormatInt(failedAt.Unix(), 10)}
	if _, err := redis.EvalScript(ctx, storeDeadLettersScript, args...); err != nil {
		return fmt.Errorf("persist malformed activity batch dead-letter with expiry: %w", err)
	}
	return nil
}

func decodeRawBatch(encoded string) ([]string, error) {
	var raw []string
	if err := json.Unmarshal([]byte(encoded), &raw); err != nil {
		return nil, fmt.Errorf("decode staged activity batch: %w", err)
	}
	return raw, nil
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
			return "0", nil, errors.New("Redis HSCAN returned a non-string entry")
		}
		out = append(out, pendingBatch{id: id, payload: payload})
	}
	return cursor, out, nil
}

func validEntry(item entry) bool {
	if item.UserID == "" || item.Title == "" || item.IdempotencyKey == "" || item.CreatedAt.IsZero() {
		return false
	}
	if _, ok := activityTypes[item.Type]; !ok {
		return false
	}
	if item.EntityType != nil {
		if _, ok := entityTypes[*item.EntityType]; !ok {
			return false
		}
	}
	return len(item.Metadata) == 0 || json.Valid(item.Metadata)
}

func newBatchID() (string, error) {
	value := make([]byte, 16)
	if _, err := rand.Read(value); err != nil {
		return "", fmt.Errorf("generate activity batch id: %w", err)
	}
	return "go_" + hex.EncodeToString(value), nil
}

// compensationContext preserves request-scoped values while detaching a
// post-commit acknowledgement from caller cancellation. The short timeout
// ensures cleanup cannot outlive the job handler indefinitely.
func compensationContext(parent context.Context) (context.Context, context.CancelFunc) {
	return context.WithTimeout(context.WithoutCancel(parent), 3*time.Second)
}
