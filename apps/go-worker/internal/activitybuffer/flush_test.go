package activitybuffer

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestValidEntryAcceptsOnlyKnownActivityAndEntityTypes(t *testing.T) {
	item := entry{UserID: "u1", Type: "AD_CREATED", Title: "تم إنشاء الإعلان", IdempotencyKey: "i1", CreatedAt: time.Now()}
	if !validEntry(item) {
		t.Fatal("expected valid activity entry")
	}
	item.Type = "UNKNOWN"
	if validEntry(item) {
		t.Fatal("unknown activity type must be rejected")
	}
	item.Type = "AD_CREATED"
	entity := "PAYMENT"
	item.EntityType = &entity
	if validEntry(item) {
		t.Fatal("unknown entity type must be rejected")
	}
	item.EntityType = nil
	item.Metadata = json.RawMessage(`{invalid`)
	if validEntry(item) {
		t.Fatal("invalid metadata JSON must be rejected")
	}
}

type compensationContextKey struct{}

func TestCompensationContextSurvivesCallerCancellationAndIsBounded(t *testing.T) {
	parent, cancelParent := context.WithCancel(context.WithValue(context.Background(), compensationContextKey{}, "activity-flush"))
	cancelParent()
	ctx, cancel := compensationContext(parent)
	defer cancel()
	if err := ctx.Err(); err != nil {
		t.Fatalf("compensation context inherited caller cancellation: %v", err)
	}
	if got := ctx.Value(compensationContextKey{}); got != "activity-flush" {
		t.Fatalf("compensation context lost context value: %v", got)
	}
	deadline, ok := ctx.Deadline()
	if !ok || time.Until(deadline) > 3*time.Second || time.Until(deadline) <= 0 {
		t.Fatalf("compensation deadline is not bounded to 3s: %v", deadline)
	}
}

func TestDecodeRawBatchRequiresStringArray(t *testing.T) {
	got, err := decodeRawBatch(`["one","two"]`)
	if err != nil {
		t.Fatalf("decodeRawBatch returned error: %v", err)
	}
	if len(got) != 2 || got[0] != "one" || got[1] != "two" {
		t.Fatalf("unexpected decoded batch: %#v", got)
	}
	if _, err := decodeRawBatch(`{"not":"an array"}`); err == nil {
		t.Fatal("expected object payload to be rejected")
	}
}

func TestParseHashScanValidatesCursorAndEntries(t *testing.T) {
	gotCursor, got, err := parseHashScan([]any{"17", []any{"batch-1", `["entry"]`, "batch-2", `[]`}})
	if err != nil {
		t.Fatalf("parseHashScan returned error: %v", err)
	}
	if gotCursor != "17" || len(got) != 2 || got[0].id != "batch-1" || got[1].payload != `[]` {
		t.Fatalf("unexpected HSCAN response: cursor=%q entries=%#v", gotCursor, got)
	}
	if _, _, err := parseHashScan([]any{"0"}); err == nil {
		t.Fatal("expected malformed HSCAN response to be rejected")
	}
	if _, _, err := parseHashScan([]any{1, []any{}}); err == nil {
		t.Fatal("expected non-string HSCAN cursor to be rejected")
	}
	if _, _, err := parseHashScan([]any{"0", []any{"batch-1"}}); err == nil {
		t.Fatal("expected odd HSCAN field/value response to be rejected")
	}
	if _, _, err := parseHashScan([]any{"0", []any{1, `[]`}}); err == nil {
		t.Fatal("expected non-string HSCAN entry to be rejected")
	}
}

func TestStageBatchScriptReturnsJSONEmptyArray(t *testing.T) {
	if !strings.Contains(stageBatchScript, "if #entries == 0 then return '[]' end") {
		t.Fatal("empty activity Redis batch must be encoded as a JSON array")
	}
}

func TestStageBatchScriptPersistsInflightBeforeTrimming(t *testing.T) {
	hset := strings.Index(stageBatchScript, "redis.call('HSET'")
	ltrim := strings.Index(stageBatchScript, "redis.call('LTRIM'")
	if hset < 0 || ltrim < 0 || hset > ltrim {
		t.Fatal("activity staging must persist its inflight payload before trimming the pending list")
	}
	if strings.Contains(stageBatchScript, "redis.call('LPOP'") {
		t.Fatal("activity staging must not destructively pop entries before durable staging")
	}
	if DeadLetterKey == InflightKey || DeadLetterRetention < 30*24*60*60 {
		t.Fatal("activity poison entries need a distinct retained dead-letter store")
	}
}

type fakeSQLStateError struct{ code string }

func (e fakeSQLStateError) Error() string    { return "database row error" }
func (e fakeSQLStateError) SQLState() string { return e.code }

func TestIsRowDataErrorOnlyClassifiesDataAndConstraintFailures(t *testing.T) {
	for _, code := range []string{"22001", "22P02", "23503", "23505"} {
		if !isRowDataError(fakeSQLStateError{code: code}) {
			t.Errorf("SQLSTATE %s should be isolated as a row data error", code)
		}
	}
	for _, code := range []string{"08006", "40001", "42P01", "57014"} {
		if isRowDataError(fakeSQLStateError{code: code}) {
			t.Errorf("SQLSTATE %s must remain a batch-level retryable failure", code)
		}
	}
}

func TestActivityDeadLetterExpiryIsPerRecord(t *testing.T) {
	for _, fragment := range []string{"ZADD", "ZRANGEBYSCORE", "HDEL", "ZREM"} {
		if !strings.Contains(storeDeadLettersScript, fragment) {
			t.Fatalf("dead-letter expiry script is missing %s", fragment)
		}
	}
	if !strings.Contains(storeDeadLettersScript, "now - retention") {
		t.Fatal("dead-letter expiry must be based on each record's timestamp")
	}
	if DeadLetterExpiryKey == DeadLetterKey {
		t.Fatal("dead-letter expiry index must use a distinct Redis key")
	}
}
