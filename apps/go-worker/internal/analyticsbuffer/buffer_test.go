package analyticsbuffer

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"marketplat/apps/go-worker/internal/analyticsingest"
)

func TestEnqueueScriptChecksBacklogBeforeAppending(t *testing.T) {
	script := EnqueueScriptForTest()
	limit := strings.Index(script, "if current + (#ARGV - 1) > limit")
	append := strings.Index(script, "redis.call('RPUSH'")
	if limit < 0 || append < 0 || limit > append || MaxPendingEvents != 5000 {
		t.Fatalf("enqueue script must enforce the bounded backlog before RPUSH; limit=%d append=%d max=%d", limit, append, MaxPendingEvents)
	}
}

func TestStageBatchScriptReturnsJSONEmptyArray(t *testing.T) {
	if !strings.Contains(stageBatchScript, "if #entries == 0 then return '[]' end") {
		t.Fatal("empty analytics Redis batch must be encoded as a JSON array")
	}
}

func TestStageBatchScriptStagesBeforeTrimming(t *testing.T) {
	script := StageScriptForTest()
	stage := strings.Index(script, "redis.call('HSET'")
	trim := strings.Index(script, "redis.call('LTRIM'")
	if stage < 0 || trim < 0 || stage > trim {
		t.Fatalf("staging must precede trimming; stage=%d trim=%d", stage, trim)
	}
}

func TestEntryJSONKeepsStableEventIdentityAndUserAttribution(t *testing.T) {
	userID := "user-1"
	entry := Entry{
		Event:  analyticsingest.Event{EventID: "evt-1", Event: "PAGE_VIEW", SessionID: "session-1"},
		UserID: &userID, CreatedAt: time.Date(2026, 11, 30, 12, 0, 0, 0, time.UTC),
	}
	encoded, err := json.Marshal(entry)
	if err != nil {
		t.Fatal(err)
	}
	var decoded Entry
	if err := json.Unmarshal(encoded, &decoded); err != nil {
		t.Fatal(err)
	}
	if decoded.Event.EventID != "evt-1" || decoded.UserID == nil || *decoded.UserID != userID || !decoded.CreatedAt.Equal(entry.CreatedAt) {
		t.Fatalf("entry identity or attribution changed after round trip: %+v", decoded)
	}
}

func TestDeadLetterValueIncludesBatchAndReason(t *testing.T) {
	value := deadLetterValue("batch-1", 2, `{broken`, "invalid JSON")
	for _, expected := range []string{`"batchId":"batch-1"`, `"reason":"invalid JSON"`, `"payload":"{broken"`} {
		if !strings.Contains(value, expected) {
			t.Fatalf("dead letter missing %q: %s", expected, value)
		}
	}
}
