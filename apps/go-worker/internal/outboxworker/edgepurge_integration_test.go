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
	"sync"
	"testing"
	"time"

	_ "github.com/jackc/pgx/v5/stdlib"
)

type recordedPurge struct {
	Token string
	Tags  []string
}

func setupEdgePurgeIntegration(t *testing.T, status int, reply string) (*sql.DB, *Worker, func() []recordedPurge) {
	t.Helper()
	dsn := os.Getenv("MARKETPLAT_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("set MARKETPLAT_TEST_DATABASE_URL to run Outbox edge-purge integration tests")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	db, err := sql.Open("pgx", dsn)
	if err != nil {
		t.Fatalf("open integration PostgreSQL: %v", err)
	}
	db.SetMaxOpenConns(2)
	db.SetMaxIdleConns(2)
	t.Cleanup(func() { _ = db.Close() })
	if err := db.PingContext(ctx); err != nil {
		t.Fatalf("ping integration PostgreSQL: %v", err)
	}

	schema := fmt.Sprintf("mp_purge_it_%d", time.Now().UnixNano())
	quotedSchema := `"` + schema + `"`
	if _, err := db.ExecContext(ctx, `CREATE SCHEMA `+quotedSchema); err != nil {
		t.Fatalf("create temporary schema: %v", err)
	}
	t.Cleanup(func() {
		_, _ = db.Exec(`DROP SCHEMA IF EXISTS ` + quotedSchema + ` CASCADE`)
	})
	if _, err := db.ExecContext(ctx, `SET search_path TO `+quotedSchema); err != nil {
		t.Fatalf("set temporary schema: %v", err)
	}
	ddl := `
		CREATE TABLE "outbox_events" (
			"id" TEXT PRIMARY KEY,
			"eventType" TEXT NOT NULL,
			"payload" JSONB NOT NULL,
			"createdAt" TIMESTAMP(3) NOT NULL DEFAULT NOW(),
			"availableAt" TIMESTAMP(3) NOT NULL DEFAULT NOW(),
			"processedAt" TIMESTAMP(3),
			"deadLetterAt" TIMESTAMP(3),
			"lockedAt" TIMESTAMP(3),
			"lockedBy" TEXT,
			"attempts" INTEGER NOT NULL DEFAULT 0,
			"lastError" VARCHAR(1000)
		);
		INSERT INTO "outbox_events" ("id", "eventType", "payload")
		VALUES ('purge-1', 'EDGE_CACHE_PURGE', '{"tags":["route:ads","ad:abc123"]}'::jsonb);
	`
	if _, err := db.ExecContext(ctx, ddl); err != nil {
		t.Fatalf("create temporary Outbox schema: %v", err)
	}

	var mu sync.Mutex
	var calls []recordedPurge
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Tags []string `json:"tags"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		mu.Lock()
		calls = append(calls, recordedPurge{Token: r.Header.Get("x-purge-token"), Tags: body.Tags})
		mu.Unlock()
		w.Header().Set("content-type", "application/json")
		w.WriteHeader(status)
		_, _ = w.Write([]byte(reply))
	}))
	t.Cleanup(server.Close)

	worker := New(db, nil, nil, Config{
		APIBaseURL:     "http://express.invalid",
		APIToken:       "integration-token",
		EdgePurgeURL:   server.URL,
		EdgePurgeToken: "purge-token-123",
	})
	return db, worker, func() []recordedPurge {
		mu.Lock()
		defer mu.Unlock()
		return append([]recordedPurge(nil), calls...)
	}
}

func TestEdgeCachePurgeDeliveredAndAcknowledged(t *testing.T) {
	db, worker, calls := setupEdgePurgeIntegration(t, http.StatusOK, `{"ok":true}`)

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	processed, err := worker.processOne(ctx)
	if err != nil {
		t.Fatalf("processOne returned error: %v", err)
	}
	if !processed {
		t.Fatal("processOne did not claim the pending purge event")
	}

	got := calls()
	if len(got) != 1 {
		t.Fatalf("expected exactly one purge call, got %d", len(got))
	}
	if got[0].Token != "purge-token-123" {
		t.Fatalf("purge token header = %q, want %q", got[0].Token, "purge-token-123")
	}
	if len(got[0].Tags) != 2 || got[0].Tags[0] != "route:ads" || got[0].Tags[1] != "ad:abc123" {
		t.Fatalf("purge tags = %v", got[0].Tags)
	}

	var processedAt sql.NullTime
	if err := db.QueryRow(`SELECT "processedAt" FROM "outbox_events" WHERE "id" = 'purge-1'`).Scan(&processedAt); err != nil {
		t.Fatalf("read processed row: %v", err)
	}
	if !processedAt.Valid {
		t.Fatal("purge event was not acknowledged")
	}
}

func TestEdgeCachePurgePermanentRejectionIsAcknowledged(t *testing.T) {
	db, worker, _ := setupEdgePurgeIntegration(t, http.StatusBadRequest, `{"ok":false,"error":"bad tags"}`)

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	processed, err := worker.processOne(ctx)
	if err != nil {
		t.Fatalf("permanent rejection must not retry, got error: %v", err)
	}
	if !processed {
		t.Fatal("processOne did not claim the pending purge event")
	}

	var processedAt sql.NullTime
	if err := db.QueryRow(`SELECT "processedAt" FROM "outbox_events" WHERE "id" = 'purge-1'`).Scan(&processedAt); err != nil {
		t.Fatalf("read processed row: %v", err)
	}
	if !processedAt.Valid {
		t.Fatal("permanently rejected purge event must be acknowledged so the queue drains")
	}
}

func TestEdgeCachePurgeTransientFailureKeepsEventPending(t *testing.T) {
	db, worker, _ := setupEdgePurgeIntegration(t, http.StatusBadGateway, `{"ok":false}`)

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	processed, err := worker.processOne(ctx)
	if err == nil {
		t.Fatal("transient failure must surface as an error so the event is retried")
	}
	if !processed {
		t.Fatal("processOne did not claim the pending purge event")
	}

	var processedAt sql.NullTime
	var lockedBy sql.NullString
	if err := db.QueryRow(`SELECT "processedAt", "lockedBy" FROM "outbox_events" WHERE "id" = 'purge-1'`).Scan(&processedAt, &lockedBy); err != nil {
		t.Fatalf("read pending row: %v", err)
	}
	if processedAt.Valid {
		t.Fatal("transient failure must leave the event unprocessed")
	}
	if lockedBy.Valid {
		t.Fatal("retry scheduling must release the lease")
	}
}
