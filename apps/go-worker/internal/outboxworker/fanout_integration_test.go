//go:build integration

package outboxworker

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"sync"
	"testing"
	"time"

	_ "github.com/jackc/pgx/v5/stdlib"
)

func TestNotificationFanoutResumesFromAcknowledgedCursorAfterFailure(t *testing.T) {
	dsn := os.Getenv("MARKETPLAT_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("set MARKETPLAT_TEST_DATABASE_URL to run Outbox fan-out integration tests")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
	defer cancel()
	db, err := sql.Open("pgx", dsn)
	if err != nil {
		t.Fatalf("open integration PostgreSQL: %v", err)
	}
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)
	defer db.Close()
	if err := db.PingContext(ctx); err != nil {
		t.Fatalf("ping integration PostgreSQL: %v", err)
	}

	schema := fmt.Sprintf("mp_fanout_it_%d", time.Now().UnixNano())
	quotedSchema := `"` + schema + `"`
	if _, err := db.ExecContext(ctx, `CREATE SCHEMA `+quotedSchema); err != nil {
		t.Fatalf("create temporary schema: %v", err)
	}
	defer func() {
		_, _ = db.Exec(`DROP SCHEMA IF EXISTS ` + quotedSchema + ` CASCADE`)
	}()
	if _, err := db.ExecContext(ctx, `SET search_path TO `+quotedSchema); err != nil {
		t.Fatalf("set temporary schema: %v", err)
	}
	ddl := `
		CREATE TABLE "outbox_events" (
			"id" TEXT PRIMARY KEY,
			"eventType" TEXT NOT NULL,
			"createdAt" TIMESTAMP(3) NOT NULL DEFAULT NOW(),
			"processedAt" TIMESTAMP(3),
			"notificationsPublishedAt" TIMESTAMP(3),
			"notificationFanoutAttempts" INTEGER NOT NULL DEFAULT 0,
			"notificationFanoutAvailableAt" TIMESTAMP(3) NOT NULL DEFAULT NOW(),
			"notificationFanoutCursor" TEXT,
			"notificationFanoutDeadLetterAt" TIMESTAMP(3),
			"notificationFanoutLastError" VARCHAR(1000),
			"lockedAt" TIMESTAMP(3),
			"lockedBy" TEXT,
			"lastError" VARCHAR(1000)
		);
		CREATE TABLE "notifications" (
			"id" TEXT PRIMARY KEY,
			"userId" TEXT NOT NULL,
			"type" TEXT NOT NULL,
			"title" TEXT NOT NULL,
			"body" TEXT NOT NULL,
			"data" JSONB,
			"idempotencyKey" TEXT UNIQUE
		);
		INSERT INTO "outbox_events" ("id", "eventType", "processedAt", "notificationsPublishedAt")
		VALUES ('event-1', 'SAVED_SEARCH_MATCH_NOTIFICATION', NOW(), NULL);
	`
	if _, err := db.ExecContext(ctx, ddl); err != nil {
		t.Fatalf("create temporary Outbox schema: %v", err)
	}
	for i := 0; i < 51; i++ {
		key := fmt.Sprintf("outbox:event-1:notification:%03d", i)
		if _, err := db.ExecContext(ctx, `
			INSERT INTO "notifications" ("id", "userId", "type", "title", "body", "data", "idempotencyKey")
			VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
		`, fmt.Sprintf("notification-%03d", i), fmt.Sprintf("user-%03d", i), "SAVED_SEARCH_MATCH", "title", "body", `{"kind":"integration"}`, key); err != nil {
			t.Fatalf("insert durable notification %d: %v", i, err)
		}
	}

	var mu sync.Mutex
	calls := 0
	batchSizes := make([]int, 0, 3)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer integration-token" {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		var payload publishRequest
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			http.Error(w, "invalid payload", http.StatusBadRequest)
			return
		}
		mu.Lock()
		defer mu.Unlock()
		calls++
		batchSizes = append(batchSizes, len(payload.Notifications))
		if calls == 2 {
			http.Error(w, "injected transient failure", http.StatusServiceUnavailable)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	defer server.Close()

	worker := New(db, nil, nil, Config{APIBaseURL: server.URL, APIToken: "integration-token"})
	processed, firstErr := worker.processPendingNotificationFanout(ctx)
	if !processed || firstErr == nil {
		t.Fatalf("first fan-out call processed=%v err=%v; want a persisted retry after injected HTTP 503", processed, firstErr)
	}

	var cursor string
	var attempts int
	var lockedBy sql.NullString
	var published sql.NullTime
	if err := db.QueryRowContext(ctx, `
		SELECT "notificationFanoutCursor", "notificationFanoutAttempts", "lockedBy", "notificationsPublishedAt"
		FROM "outbox_events" WHERE "id" = 'event-1'
	`).Scan(&cursor, &attempts, &lockedBy, &published); err != nil {
		t.Fatalf("read fan-out retry checkpoint: %v", err)
	}
	wantCursor := "outbox:event-1:notification:049"
	if cursor != wantCursor || attempts != 1 || lockedBy.Valid || published.Valid {
		t.Fatalf("retry checkpoint cursor=%q attempts=%d lockedBy=%v published=%v", cursor, attempts, lockedBy, published)
	}

	if _, err := db.ExecContext(ctx, `UPDATE "outbox_events" SET "notificationFanoutAvailableAt" = NOW() - INTERVAL '1 second' WHERE "id" = 'event-1'`); err != nil {
		t.Fatalf("make retry eligible: %v", err)
	}
	processed, secondErr := worker.processPendingNotificationFanout(ctx)
	if !processed || secondErr != nil {
		t.Fatalf("resumed fan-out processed=%v err=%v; want successful completion", processed, secondErr)
	}

	if err := db.QueryRowContext(ctx, `
		SELECT "notificationFanoutCursor", "notificationFanoutAttempts", "lockedBy", "notificationsPublishedAt"
		FROM "outbox_events" WHERE "id" = 'event-1'
	`).Scan(&cursor, &attempts, &lockedBy, &published); err != nil {
		t.Fatalf("read completed fan-out state: %v", err)
	}
	if cursor != "outbox:event-1:notification:050" || attempts != 2 || lockedBy.Valid || !published.Valid {
		t.Fatalf("completed state cursor=%q attempts=%d lockedBy=%v published=%v", cursor, attempts, lockedBy, published)
	}
	mu.Lock()
	defer mu.Unlock()
	if calls != 3 || !reflect.DeepEqual(batchSizes, []int{50, 1, 1}) {
		t.Fatalf("callback calls=%d batch sizes=%v; want 3 callbacks with [50 1 1] to prove cursor resume", calls, batchSizes)
	}
}
