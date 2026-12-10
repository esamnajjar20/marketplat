package savedsearchmatch

import (
	"encoding/json"
	"os"
	"testing"
)

func rawFilters(t *testing.T, value string) json.RawMessage {
	t.Helper()
	var raw json.RawMessage
	if err := json.Unmarshal([]byte(value), &raw); err != nil {
		t.Fatal(err)
	}
	return raw
}

func price(value float64) *float64 { return &value }

func TestMatchesArabicNormalizationAndSynonyms(t *testing.T) {
	listing := Listing{Type: ProductEntity, Title: "هاتف سامسونج جالاكسي", Description: "مستعمل بحالة ممتازة"}
	cases := []struct {
		query string
		want  bool
	}{
		{"جوال سامسونج", true},
		{"موبايل galaxy", true},
		{"سامسونق", true},
		{"ايفون", false},
	}
	for _, tc := range cases {
		raw := rawFilters(t, `{"type":"products","q":"`+tc.query+`"}`)
		if got := Matches(raw, listing); got != tc.want {
			t.Errorf("query %q: got %v, want %v", tc.query, got, tc.want)
		}
	}
}

func TestMatchesEntitySpecificFilters(t *testing.T) {
	ad := Listing{Type: AdEntity, OwnerUserID: "seller", Title: "Toyota Camry", City: "غزة", CategoryID: "cars", Condition: "USED", Price: price(9000)}
	if !Matches(rawFilters(t, `{"type":"ads","q":"camry toyota","city":"غزة","categoryId":"cars","condition":"USED","minPrice":8000,"maxPrice":10000}`), ad) {
		t.Fatal("expected ad to match all filters")
	}
	if Matches(rawFilters(t, `{"type":"products","categoryId":"cars"}`), ad) {
		t.Fatal("product search must not match an ad")
	}
	if Matches(rawFilters(t, `{"type":"ads","city":"رفح"}`), ad) {
		t.Fatal("city mismatch must reject")
	}
}

func TestMatchesProductAndServicePrices(t *testing.T) {
	product := Listing{Type: ProductEntity, Title: "iPhone 13", CategoryID: "phones", Price: price(250)}
	if !Matches(rawFilters(t, `{"type":"products","q":"iphone","categoryId":"phones","minPrice":200}`), product) {
		t.Fatal("product should match")
	}
	service := Listing{Type: ServiceEntity, Title: "تصليح مكيفات", CategoryID: "repair", Price: nil}
	if !Matches(rawFilters(t, `{"type":"services","q":"ac repair"}`), service) {
		t.Fatal("service synonym query should match")
	}
	if Matches(rawFilters(t, `{"type":"services","minPrice":0}`), service) {
		t.Fatal("price-filtered search must reject a null service price")
	}
}

func TestMatchesLegacySearchDefaultsToAds(t *testing.T) {
	listing := Listing{Type: AdEntity, Title: "iPhone 14"}
	if !Matches(rawFilters(t, `{"q":"iphone"}`), listing) {
		t.Fatal("legacy search should default to ads")
	}
	if Matches(rawFilters(t, `{"q":"iphone"}`), Listing{Type: ProductEntity, Title: "iPhone 14"}) {
		t.Fatal("legacy ad search must not match product")
	}
}

func TestMatchesOnlyDefaultsMissingOrNullSavedSearchType(t *testing.T) {
	listing := Listing{Type: AdEntity, OwnerUserID: "owner", Title: "Toyota Camry"}
	for _, raw := range []string{`{}`, `{"type":null}`} {
		if !Matches(json.RawMessage(raw), listing) {
			t.Fatalf("legacy type should default to ads: %s", raw)
		}
	}
	for _, raw := range []string{`{"type":""}`, `{"type":false}`, `{"type":123}`} {
		if Matches(json.RawMessage(raw), listing) {
			t.Fatalf("invalid explicit type must not default to ads: %s", raw)
		}
	}
}

func TestMatchesSearchQueryExpansionParity(t *testing.T) {
	cases := []struct {
		name  string
		query string
		title string
		desc  string
		want  bool
	}{
		{name: "definite article and morphology", query: "السيارات", title: "سيارة تويوتا", want: true},
		{name: "typo and synonyms", query: "سامسنج موبايل", title: "جوال سامسونج", want: true},
		{name: "word order and description", query: "كامري تويوتا", title: "تويوتا موديل 2020", desc: "كامري بحالة ممتازة", want: true},
		{name: "stopwords do not become required concepts", query: "بدي سيارة", title: "سيارة للبيع", want: true},
		{name: "separators split concepts", query: "جوال+سامسونج", title: "هاتف سامسونج", want: true},
		{name: "substring matching remains supported for short tokens", query: "car", title: "cars for sale", want: true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := MatchesSearchQuery([]string{tc.title, tc.desc}, tc.query); got != tc.want {
				t.Fatalf("query %q against %q / %q: got %v, want %v", tc.query, tc.title, tc.desc, got, tc.want)
			}
		})
	}
}

func TestMatchesArabicIndicDigitsUseQuerySideNormalizationOnly(t *testing.T) {
	if MatchesSearchQuery([]string{"ايفون ١٣"}, "ايفون 13") {
		t.Fatal("haystack Arabic-Indic digits must not be normalized by searchTextMatch")
	}
	if !MatchesSearchQuery([]string{"ايفون 13"}, "ايفون ١٣") {
		t.Fatal("query Arabic-Indic digits must be normalized by searchQueryIntelligence")
	}
}

func TestOverlappingSynonymGroupsAreUnioned(t *testing.T) {
	cases := []struct {
		name  string
		query string
		title string
	}{
		{name: "flat television", query: "flat", title: "شاشة تلفزيون"},
		{name: "flat apartment", query: "flat", title: "شقة سكنية"},
		{name: "scooter motorcycle", query: "scooter", title: "موتوسيكل"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if !MatchesSearchQuery([]string{tc.title}, tc.query) {
				t.Fatalf("query %q should match %q", tc.query, tc.title)
			}
		})
	}
}

func TestAdCityMatchingMirrorsJavaScriptLowercaseComparison(t *testing.T) {
	listing := Listing{Type: AdEntity, City: "غَزَّة", Title: "سيارة"}
	filters := rawFilters(t, `{"type":"ads","city":"غَزَّة"}`)
	if !Matches(filters, listing) {
		t.Fatal("equal normalized case values should match")
	}
	if Matches(rawFilters(t, `{"type":"ads","city":"رفح"}`), listing) {
		t.Fatal("different city must not match")
	}
}

type typescriptParityCase struct {
	Query       string `json:"query"`
	Title       string `json:"title"`
	Description string `json:"description"`
	Want        bool   `json:"want"`
}

func TestMatchesSearchQueryTypeScriptParity(t *testing.T) {
	data, err := os.ReadFile("testdata/typescript_parity.json")
	if err != nil {
		t.Fatalf("read TypeScript parity fixtures: %v", err)
	}
	var cases []typescriptParityCase
	if err := json.Unmarshal(data, &cases); err != nil {
		t.Fatalf("decode TypeScript parity fixtures: %v", err)
	}
	if len(cases) < 50 {
		t.Fatalf("expected a substantial TypeScript parity corpus, got %d cases", len(cases))
	}
	for _, tc := range cases {
		t.Run(tc.Query+"/"+tc.Title, func(t *testing.T) {
			got := MatchesSearchQuery([]string{tc.Title, tc.Description}, tc.Query)
			if got != tc.Want {
				t.Fatalf("Go matcher differs from TypeScript reference: got %v, want %v (query=%q title=%q description=%q)", got, tc.Want, tc.Query, tc.Title, tc.Description)
			}
		})
	}
}

func TestQaribaHehVariantIsNotAStopWord(t *testing.T) {
	// Parity: the TypeScript STOP_WORDS list (searchQueryIntelligence.ts) and
	// its Go port in internal/search/query_intel.go list "قريب" and "قريبة"
	// but not the heh-terminated colloquial spelling "قريبه". The saved-search
	// matcher must keep it as a required concept instead of dropping it.
	if variants := expandToken("قريبه"); len(variants) == 0 {
		t.Fatalf("expandToken(قريبه) returned no variants; the word was treated as a stop word")
	}
	listing := Listing{Type: ProductEntity, Title: "دراجة هوائية", Description: "بحالة ممتازة"}
	raw := rawFilters(t, `{"type":"products","q":"دراجة قريبه"}`)
	if Matches(raw, listing) {
		t.Errorf("query containing قريبه must not match a listing that lacks the term")
	}
}
