package recommendationindex

import (
	"context"
	"testing"
	"time"
)

func TestIsFresh(t *testing.T) {
	now := time.Date(2026, 11, 30, 12, 0, 0, 0, time.UTC)
	within := now.Add(-FreshnessWindow)
	stale := now.Add(-FreshnessWindow - time.Second)
	future := now.Add(time.Second)
	cases := []struct {
		name string
		at   *time.Time
		want bool
	}{
		{name: "nil", want: false},
		{name: "boundary fresh", at: &within, want: true},
		{name: "too old", at: &stale, want: false},
		{name: "future clock skew", at: &future, want: false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := IsFresh(tc.at, now); got != tc.want {
				t.Fatalf("IsFresh() = %v, want %v", got, tc.want)
			}
		})
	}
}

func TestRefreshRejectsNilDatabase(t *testing.T) {
	if _, err := Refresh(context.Background(), nil); err == nil {
		t.Fatal("expected nil database to be rejected")
	}
}

func TestReadStatusRejectsNilDatabase(t *testing.T) {
	if _, err := ReadStatus(context.Background(), nil); err == nil {
		t.Fatal("expected nil database to be rejected")
	}
}
