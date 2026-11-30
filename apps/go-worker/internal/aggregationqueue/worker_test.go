package aggregationqueue

import (
	"context"
	"database/sql"
	"testing"
)

func TestCheckReadyRequiresDatabase(t *testing.T) {
	if err := CheckReady(context.Background(), nil); err == nil {
		t.Fatal("expected nil database to be rejected")
	}
}

func TestRunRequiresDatabase(t *testing.T) {
	if err := Run(context.Background(), nil, nil); err == nil {
		t.Fatal("expected nil database to be rejected")
	}
}

func TestFlushRejectsInvalidBatchSizeBeforeDatabaseUse(t *testing.T) {
	db := &sql.DB{}
	for _, size := range []int{0, -1, 1001} {
		if _, err := Flush(context.Background(), db, size); err == nil {
			t.Fatalf("expected batch size %d to be rejected", size)
		}
	}
}
