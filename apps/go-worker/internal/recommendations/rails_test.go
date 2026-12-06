package recommendations

import "testing"

func TestTopCategoryIDs(t *testing.T) {
	scores := make([]CategoryScore, 15)
	for i := range scores {
		scores[i] = CategoryScore{CategoryID: string(rune('a' + i)), Score: float64(100 - i)}
	}
	got := TopCategoryIDs(scores, interestCategoryTake)
	if len(got) != interestCategoryTake {
		t.Fatalf("TopCategoryIDs returned %d, want %d", len(got), interestCategoryTake)
	}
	if got[0] != "a" || got[11] != "l" {
		t.Errorf("order changed: %v", got)
	}
	short := TopCategoryIDs([]CategoryScore{{CategoryID: "x", Score: 1}}, interestCategoryTake)
	if len(short) != 1 || short[0] != "x" {
		t.Errorf("short profile = %v", short)
	}
}

func TestPgTextArrayContains(t *testing.T) {
	cases := []struct {
		literal string
		value   string
		want    bool
	}{
		{`{Gaza,Rafah}`, "Gaza", true},
		{`{Gaza,Rafah}`, "Rafah", true},
		{`{Gaza,Rafah}`, "Khan Younis", false},
		{`{}`, "Gaza", false},
		{`{"Khan Younis",Gaza}`, "Khan Younis", true},
	}
	for _, tc := range cases {
		if got := pgTextArrayContains(tc.literal, tc.value); got != tc.want {
			t.Errorf("pgTextArrayContains(%q, %q) = %v, want %v", tc.literal, tc.value, got, tc.want)
		}
	}
}
