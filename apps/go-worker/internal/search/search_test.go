package search

import (
	"strings"
	"testing"
)

func TestNormalizeSearchText(t *testing.T) {
	cases := map[string]string{
		"أيفون":   "ايفون",
		"موبايل":  "موبايل",
		"إبراهيم": "ابراهيم",
		"PHONE":   "phone",
		"سيارة٥":  "سيارة5",
		// ة must NOT fold to ه (SEARCH-TA-MARBUTA-01)
		"سيارة": "سيارة",
	}
	for in, want := range cases {
		if got := normalizeSearchText(in); got != want {
			t.Errorf("normalizeSearchText(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestAnalyzeEmptyAndStopWordsOnly(t *testing.T) {
	if got := Analyze(""); got.TsQueryString != "" || len(got.Concepts) != 0 {
		t.Errorf("empty query: %+v", got)
	}
	// Stop-words-only query → no full-text filter (deliberate).
	got := Analyze("جديد")
	if got.TsQueryString != "" {
		t.Errorf("stop-words-only query got tsquery %q", got.TsQueryString)
	}
	// ...but intent detection still sees it.
	if len(got.PreferredTypes) != 1 || got.PreferredTypes[0] != "product" {
		t.Errorf("preferredTypes = %v", got.PreferredTypes)
	}
}

func TestAnalyzeSynonymExpansion(t *testing.T) {
	got := Analyze("موبايل")
	if got.TsQueryString == "" {
		t.Fatal("no tsquery for موبايل")
	}
	// The concept group must bring جوال/phone along.
	if !strings.Contains(got.TsQueryString, "جوال") || !strings.Contains(got.TsQueryString, "phone") {
		t.Errorf("synonyms missing: %q", got.TsQueryString)
	}
	// Multi-token: AND across concepts.
	two := Analyze("موبايل سامسونج")
	if !strings.Contains(two.TsQueryString, " & ") {
		t.Errorf("expected concept AND: %q", two.TsQueryString)
	}
}

func TestAnalyzeIntentAndPrefix(t *testing.T) {
	got := Analyze("محل ايفون")
	if !contains(got.PreferredTypes, "store") {
		t.Errorf("store intent missing: %v", got.PreferredTypes)
	}
	// Long tokens gain the :* prefix for partial completion.
	if !strings.Contains(got.TsQueryString, ":*") {
		t.Errorf("prefix markers missing: %q", got.TsQueryString)
	}
}

func TestBuildOrderBySQL(t *testing.T) {
	if got := buildOrderBySQL("newest", []string{"store"}); got != sortOrderBySQL["newest"] {
		t.Errorf("explicit sort must not be boosted: %q", got)
	}
	boosted := buildOrderBySQL("relevance", []string{"store", "service"})
	if !strings.HasPrefix(boosted, "(CASE WHEN type IN ('store', 'service') THEN 0 ELSE 1 END), ") {
		t.Errorf("boost prefix wrong: %q", boosted)
	}
	if got := buildOrderBySQL("relevance", nil); got != sortOrderBySQL["relevance"] {
		t.Errorf("plain relevance changed: %q", got)
	}
}

func TestResolveMarkersOrdersArgsLeftToRight(t *testing.T) {
	sqlText := "SELECT §a§, §b§, §a§ FROM t WHERE c = §c§"
	got, args := resolveMarkers(sqlText, []markerValue{
		{name: "a", value: 1},
		{name: "b", value: "x"},
		{name: "c", value: true},
	})
	want := "SELECT $1, $2, $3 FROM t WHERE c = $4"
	if got != want {
		t.Errorf("got %q want %q", got, want)
	}
	if len(args) != 4 || args[0] != 1 || args[1] != "x" || args[2] != 1 || args[3] != true {
		t.Errorf("args = %v", args)
	}
}

func TestStoreBranchSkipsFilteredSearches(t *testing.T) {
	if storeBranch(branchParams{categoryID: "c1"}) != "" {
		t.Error("category filter must skip the store branch")
	}
	min := 10.0
	if storeBranch(branchParams{minPrice: &min}) != "" {
		t.Error("price filter must skip the store branch")
	}
	if storeBranch(branchParams{}) == "" {
		t.Error("plain browse must include the store branch")
	}
}

func TestProductAndServiceBranchesSkipCondition(t *testing.T) {
	if productBranch(branchParams{condition: "NEW"}) != "" {
		t.Error("condition must skip products")
	}
	if serviceBranch(branchParams{condition: "NEW"}) != "" {
		t.Error("condition must skip services")
	}
	if adBranch(branchParams{condition: "NEW"}) == "" {
		t.Error("ads keep the condition filter")
	}
}

func TestGeoRadiusSuppressedByCityExceptServices(t *testing.T) {
	p := branchParams{geo: true, city: "Gaza"}
	ad := adBranch(p)
	if strings.Contains(ad, "BETWEEN") {
		t.Error("ad branch must not stack radius on a city filter")
	}
	if !strings.Contains(ad, "radians(") {
		t.Error("ad branch still computes distance_km under city+geo")
	}
	svc := serviceBranch(p)
	if !strings.Contains(svc, "BETWEEN") {
		t.Error("service branch DOES stack radius with city (array vs pin)")
	}
}

func TestBranchSQLUsesIndexedExpressionVerbatim(t *testing.T) {
	got := adBranch(branchParams{tsQuery: true})
	if !strings.Contains(got, "setweight(to_tsvector('simple', arabic_normalize(coalesce(a.\"title\", ''))), 'A')") {
		t.Error("ad branch full-text expression drifted from the GIN index expression")
	}
	if !strings.Contains(got, "to_tsquery('simple', arabic_normalize(§ts§))") {
		t.Error("tsquery fragment missing arabic_normalize")
	}
}

func TestPerBranchLimit(t *testing.T) {
	if got := perBranchLimit(40, 20); got != 60 {
		t.Errorf("perBranchLimit(40,20) = %d, want 60", got)
	}
}
