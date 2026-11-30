package main

import (
	"database/sql"
	"testing"
	"time"
)

func TestShouldRefreshIndex(t *testing.T) {
	now := time.Date(2026, 11, 30, 12, 0, 0, 0, time.UTC)
	old := now.Add(-searchIndexRefreshAfter - time.Second)
	near := now.Add(-searchIndexRefreshAfter + time.Second)
	future := now.Add(time.Second)
	cases := []struct {
		name string
		at   *time.Time
		want bool
	}{
		{name: "missing state", want: true},
		{name: "due", at: &old, want: true},
		{name: "not due", at: &near, want: false},
		{name: "future clock skew", at: &future, want: true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := shouldRefreshIndex(tc.at, now, searchIndexRefreshAfter); got != tc.want {
				t.Fatalf("shouldRefreshIndex() = %v, want %v", got, tc.want)
			}
		})
	}
}

func TestShouldRunIndexRefreshProtectsCapacity(t *testing.T) {
	tests := []struct {
		name  string
		stats sql.DBStats
		want  bool
	}{
		{name: "idle two-connection pool", stats: sql.DBStats{MaxOpenConnections: 2, InUse: 0}, want: true},
		{name: "one connection already in use", stats: sql.DBStats{MaxOpenConnections: 2, InUse: 1}, want: false},
		{name: "one spare connection remains during refresh", stats: sql.DBStats{MaxOpenConnections: 3, InUse: 1}, want: true},
		{name: "pool fully occupied", stats: sql.DBStats{MaxOpenConnections: 4, InUse: 4}, want: false},
		{name: "unbounded test pool", stats: sql.DBStats{}, want: true},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			if got := shouldRunIndexRefresh(test.stats); got != test.want {
				t.Fatalf("shouldRunIndexRefresh() = %v, want %v", got, test.want)
			}
		})
	}
}
