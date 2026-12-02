package platformjobs

import (
	"context"
	"database/sql"
	"testing"
	"time"
)

func TestMaintenanceRejectsInvalidBoundsWithoutDatabase(t *testing.T) {
	ctx := context.Background()
	now := time.Now()
	if _, err := RunAdminStatsSnapshot(ctx, nil, now); err == nil {
		t.Fatal("expected nil connection error")
	}
	if _, err := RunAdminTrendSnapshot(ctx, nil, now); err == nil {
		t.Fatal("expected nil connection error")
	}
	if _, err := RunAdminTodayTrendSnapshot(ctx, nil, now); err == nil {
		t.Fatal("expected nil connection error")
	}
	if _, err := RunCounterReconciliation(ctx, nil, 100, now); err == nil {
		t.Fatal("expected nil connection error")
	}
	if _, err := RunConversationRetention(ctx, nil, 29, 100, now); err == nil {
		t.Fatal("expected nil connection error")
	}
	if _, err := RunCouponExpiry(ctx, nil, 100, now); err == nil {
		t.Fatal("expected nil connection error")
	}
}

func TestRetentionAndBatchBounds(t *testing.T) {
	var conn *sql.Conn
	for _, tc := range []struct {
		name string
		run  func() error
	}{
		{"retention-low", func() error {
			_, err := RunConversationRetention(context.Background(), conn, 29, 100, time.Now())
			return err
		}},
		{"retention-high", func() error {
			_, err := RunConversationRetention(context.Background(), conn, 3651, 100, time.Now())
			return err
		}},
		{"batch-zero", func() error { _, err := RunCouponExpiry(context.Background(), conn, 0, time.Now()); return err }},
		{"batch-high", func() error {
			_, err := RunCounterReconciliation(context.Background(), conn, 5001, time.Now())
			return err
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if err := tc.run(); err == nil {
				t.Fatal("expected validation error")
			}
		})
	}
}
