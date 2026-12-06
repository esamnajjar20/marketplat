package recommendations

import (
	"math"
	"testing"
	"time"
)

func TestDetailCoViewLimit(t *testing.T) {
	cases := []struct {
		limit int
		want  int
	}{
		{8, 2},  // floor(8*0.3)=2, mirrors the TS default limit
		{24, 7}, // floor(24*0.3)=7
		{1, 1},  // floor(0.3)=0 clamps to 1
		{0, 1},
		{3, 1}, // floor(0.9)=0 clamps to 1
	}
	for _, tc := range cases {
		if got := DetailCoViewLimit(tc.limit); got != tc.want {
			t.Errorf("DetailCoViewLimit(%d) = %d, want %d", tc.limit, got, tc.want)
		}
	}
}

func TestBehaviorDecayBuckets(t *testing.T) {
	nowMs := time.Date(2026, 12, 6, 12, 0, 0, 0, time.UTC).UnixMilli()
	day := int64(24 * 60 * 60 * 1000)
	cases := []struct {
		ageDays int64
		want    float64
	}{
		{0, 1}, {3, 1}, {4, 0.85}, {7, 0.85}, {8, 0.65}, {14, 0.65}, {15, 0.4}, {30, 0.4}, {31, 0},
	}
	for _, tc := range cases {
		createdAt := time.UnixMilli(nowMs - tc.ageDays*day)
		if got := behaviorDecay(createdAt, nowMs); math.Abs(got-tc.want) > 1e-9 {
			t.Errorf("behaviorDecay(age %dd) = %v, want %v", tc.ageDays, got, tc.want)
		}
	}
}

func TestAggregateSignals(t *testing.T) {
	now := time.Date(2026, 12, 6, 12, 0, 0, 0, time.UTC)
	nowMs := now.UnixMilli()
	rows := []SignalRow{
		{CategoryID: "c1", SignalWeight: WeightFavorite, CreatedAt: now.Add(-48 * time.Hour), ApplyDecay: false},
		{CategoryID: "c1", SignalWeight: WeightView, CreatedAt: now.Add(-48 * time.Hour), ApplyDecay: true},
		{CategoryID: "c2", SignalWeight: WeightSearch, CreatedAt: now.Add(-10 * 24 * time.Hour), ApplyDecay: true},
		{CategoryID: "", SignalWeight: WeightView, CreatedAt: now, ApplyDecay: true},                             // skipped: no category
		{CategoryID: "c3", SignalWeight: WeightView, CreatedAt: now.Add(-40 * 24 * time.Hour), ApplyDecay: true}, // skipped: decay 0
	}
	got := AggregateSignals(rows, nowMs)
	if len(got) != 2 {
		t.Fatalf("AggregateSignals returned %d scores, want 2: %+v", len(got), got)
	}
	// c1: 6*1 (favorite, no decay) + 1*1 (view, 2d old, decay 1) = 7
	// c2: 4*0.65 (search, 10d old) = 2.6
	if got[0].CategoryID != "c1" || math.Abs(got[0].Score-7) > 1e-9 {
		t.Errorf("first score = %+v, want c1=7", got[0])
	}
	if got[1].CategoryID != "c2" || math.Abs(got[1].Score-2.6) > 1e-9 {
		t.Errorf("second score = %+v, want c2=2.6", got[1])
	}
}

func TestAggregateSignalsTieBreak(t *testing.T) {
	nowMs := time.Now().UnixMilli()
	rows := []SignalRow{
		{CategoryID: "b", SignalWeight: 1, CreatedAt: time.UnixMilli(nowMs), ApplyDecay: true},
		{CategoryID: "a", SignalWeight: 1, CreatedAt: time.UnixMilli(nowMs), ApplyDecay: true},
	}
	got := AggregateSignals(rows, nowMs)
	if got[0].CategoryID != "a" || got[1].CategoryID != "b" {
		t.Errorf("tie should sort by categoryId asc, got %+v", got)
	}
}

func trendingCandidate(id string, views int, ageDays float64, pinned, featured bool, city string) TrendingCandidate {
	return TrendingCandidate{
		ID:         id,
		Views:      views,
		CreatedAt:  time.Now().Add(-time.Duration(ageDays * 24 * float64(time.Hour))),
		IsPinned:   pinned,
		IsFeatured: featured,
		City:       city,
	}
}

func TestRankTrendingTiers(t *testing.T) {
	plain := trendingCandidate("plain", 1000, 1, false, false, "")
	featured := trendingCandidate("featured", 0, 30, false, true, "")
	pinned := trendingCandidate("pinned", 0, 30, true, false, "")
	got := RankTrending([][]TrendingCandidate{{plain, featured, pinned}}, 10, "", true)
	if got[0].ID != "pinned" || got[1].ID != "featured" || got[2].ID != "plain" {
		t.Errorf("tier order = %v, want pinned, featured, plain", ids(got))
	}
}

func TestRankTrendingDedupFirstOccurrenceWins(t *testing.T) {
	a1 := trendingCandidate("a", 100, 1, false, false, "")
	a2 := trendingCandidate("a", 1, 20, false, false, "")
	b := trendingCandidate("b", 50, 2, false, false, "")
	got := RankTrending([][]TrendingCandidate{{a1}, {a2, b}}, 10, "", true)
	if len(got) != 2 {
		t.Fatalf("dedup should leave 2 items, got %d", len(got))
	}
	// a kept its first-occurrence data (views 100), so it outranks b.
	if got[0].ID != "a" || got[0].Views != 100 {
		t.Errorf("first occurrence should win, got %+v", got[0])
	}
}

func TestRankTrendingCityBoost(t *testing.T) {
	local := trendingCandidate("local", 10, 5, false, false, "Gaza")
	other := trendingCandidate("other", 11, 5, false, false, "Rafah")
	// Nearly identical composite scores; the +0.1 city boost must flip them.
	got := RankTrending([][]TrendingCandidate{{other, local}}, 10, "Gaza", true)
	if got[0].ID != "local" {
		t.Errorf("city boost should rank the local ad first, got %v", ids(got))
	}
	// Without a city filter, the higher-scoring "other" wins.
	got = RankTrending([][]TrendingCandidate{{other, local}}, 10, "", true)
	if got[0].ID != "other" {
		t.Errorf("without city the stronger composite should win, got %v", ids(got))
	}
}

func TestRankTrendingLimitAndDeterminism(t *testing.T) {
	same := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	pool := []TrendingCandidate{
		{ID: "c", Views: 0, CreatedAt: same},
		{ID: "a", Views: 0, CreatedAt: same},
		{ID: "b", Views: 0, CreatedAt: same},
	}
	got := RankTrending([][]TrendingCandidate{pool}, 2, "", true)
	if len(got) != 2 {
		t.Fatalf("limit 2 should return 2, got %d", len(got))
	}
	// Identical scores and createdAt: id ASC is the final tie-break.
	if got[0].ID != "a" || got[1].ID != "b" {
		t.Errorf("id tie-break = %v, want [a b]", ids(got))
	}
}

func ids(items []TrendingCandidate) []string {
	out := make([]string, len(items))
	for i, c := range items {
		out[i] = c.ID
	}
	return out
}

func TestStringArrayLiteral(t *testing.T) {
	if got := stringArray(nil); got != "{}" {
		t.Errorf("empty = %q, want {}", got)
	}
	if got := stringArray([]string{"a", `b"c`, `d\e`}); got != `{"a","b\"c","d\\e"}` {
		t.Errorf("escaping = %q", got)
	}
}

func TestFloat64ArrayLiteral(t *testing.T) {
	if got := float64Array([]float64{1, 0.85, 2.5}); got != "{1,0.85,2.5}" {
		t.Errorf("float64Array = %q", got)
	}
}
