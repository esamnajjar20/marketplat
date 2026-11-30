package viewsbuffer

import (
	"strings"
	"testing"
)

func TestParseScan(t *testing.T) {
	cursor, keys, err := parseScan([]any{"17", []any{"views_buffer:a", "views_buffer:b"}})
	if err != nil {
		t.Fatal(err)
	}
	if cursor != "17" || len(keys) != 2 || keys[0] != "views_buffer:a" {
		t.Fatalf("unexpected result: %q %#v", cursor, keys)
	}
}

func TestParseScanRejectsMalformedResponse(t *testing.T) {
	if _, _, err := parseScan("bad"); err == nil {
		t.Fatal("expected malformed response error")
	}
}

func TestUniqueCounterKeysFiltersAndDeduplicatesScanResults(t *testing.T) {
	got := uniqueCounterKeys([]string{
		"views_buffer:AD:ad-1",
		"views_buffer:AD:ad-1",
		PendingKey,
		"views_buffer:",
		"other:key",
		"views_buffer:PRODUCT:product-1",
	})
	if len(got) != 2 || got[0] != "views_buffer:AD:ad-1" || got[1] != "views_buffer:PRODUCT:product-1" {
		t.Fatalf("unexpected unique counter keys: %#v", got)
	}
}

func TestParseHashScan(t *testing.T) {
	cursor, batches, err := parseHashScan([]any{"0", []any{"batch-1", `[{"adId":"ad-1","count":3}]`, "batch-2", `[{"adId":"ad-2","count":4}]`}})
	if err != nil {
		t.Fatal(err)
	}
	if cursor != "0" || len(batches) != 2 || batches[0].id != "batch-1" || batches[1].payload != `[{"adId":"ad-2","count":4}]` {
		t.Fatalf("unexpected HSCAN parse: cursor=%q batches=%#v", cursor, batches)
	}
}

func TestParseHashScanRejectsOddFieldList(t *testing.T) {
	if _, _, err := parseHashScan([]any{"0", []any{"batch-1"}}); err == nil {
		t.Fatal("expected odd HSCAN field list to fail")
	}
}

func TestDrainScriptStagesPayloadBeforeDeletingCounters(t *testing.T) {
	script := DrainScriptForTest()
	stage := strings.Index(script, `redis.call('HSET', pendingKey`)
	delete := strings.Index(script, `redis.call('DEL', KEYS[i])`)
	if stage < 0 || delete < 0 || stage > delete {
		t.Fatalf("drain script must stage the batch before deleting counters; stage=%d delete=%d", stage, delete)
	}
}

func TestDrainScriptSupportsTypedEntityKeysAndLegacyAdKeys(t *testing.T) {
	script := DrainScriptForTest()
	for _, expected := range []string{"entityType = 'AD'", "string.find(suffix, ':'", "entityId = string.sub(suffix", "entityType = entityType", "entityId = entityId"} {
		if !strings.Contains(script, expected) {
			t.Fatalf("drain script missing typed key support %q", expected)
		}
	}
}

func TestNormalizeIncrementsSupportsLegacyAndTypedEntities(t *testing.T) {
	increments := []increment{
		{AdID: "ad-1", Count: 2},
		{EntityType: "PRODUCT", EntityID: "product-1", Count: 3},
		{EntityType: "STORE", EntityID: "store-1", Count: 4},
		{EntityType: "SERVICE", EntityID: "service-1", Count: 5},
	}
	if err := normalizeIncrements(increments); err != nil {
		t.Fatal(err)
	}
	if increments[0].EntityType != "AD" || increments[0].EntityID != "ad-1" {
		t.Fatalf("legacy ad increment was not normalized: %+v", increments[0])
	}
}

func TestNormalizeIncrementsRejectsUnknownEntity(t *testing.T) {
	if err := normalizeIncrements([]increment{{EntityType: "USER", EntityID: "user-1", Count: 1}}); err == nil {
		t.Fatal("expected unsupported entity type to fail")
	}
}
