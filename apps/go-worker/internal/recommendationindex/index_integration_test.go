//go:build integration

package recommendationindex

import (
	"context"
	"database/sql"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"testing"
	"time"

	_ "github.com/jackc/pgx/v5/stdlib"
)

func TestRecommendationAffinityMigrationAndRefreshAgainstPostgres(t *testing.T) {
	dsn := os.Getenv("MARKETPLAT_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("set MARKETPLAT_TEST_DATABASE_URL to run recommendation index integration tests")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	db := openRecommendationIntegrationDB(t, ctx, dsn)
	defer db.Close()

	ddl := `
		CREATE TYPE "AnalyticsEventType" AS ENUM ('AD_VIEW', 'PRODUCT_VIEW', 'SERVICE_VIEW');
		CREATE TABLE "analytics_events" (
			"id" TEXT PRIMARY KEY,
			"event" "AnalyticsEventType" NOT NULL,
			"sessionId" TEXT NOT NULL,
			"metadata" JSONB,
			"createdAt" TIMESTAMPTZ NOT NULL
		);
	`
	if _, err := db.ExecContext(ctx, ddl); err != nil {
		t.Fatalf("create analytics source schema: %v", err)
	}

	migrationPath := filepath.Join("../../../api/prisma/migrations", "20261130170000_recommendation_item_affinity_projection", "migration.sql")
	migration, err := os.ReadFile(migrationPath)
	if err != nil {
		t.Fatalf("read recommendation affinity migration %q: %v", migrationPath, err)
	}
	if _, err := db.ExecContext(ctx, string(migration)); err != nil {
		t.Fatalf("apply recommendation affinity migration: %v", err)
	}

	base := time.Now().UTC().Add(-10 * time.Minute)
	insertView := func(id, session, item string, at time.Time) {
		t.Helper()
		if _, err := db.ExecContext(ctx, `
			INSERT INTO "analytics_events" ("id", "event", "sessionId", "metadata", "createdAt")
			VALUES ($1, 'AD_VIEW', $2, jsonb_build_object('adId', $3::text), $4)
		`, id, session, item, at); err != nil {
			t.Fatalf("insert analytics view %s: %v", id, err)
		}
	}

	// Two independent sessions establish the a<->b relationship. A repeated
	// view of a in one session must not increase its distinct-session score.
	insertView("s1-a-old", "session-1", "ad-a", base)
	insertView("s1-b", "session-1", "ad-b", base.Add(2*time.Minute))
	insertView("s1-a-repeat", "session-1", "ad-a", base.Add(3*time.Minute))
	insertView("s2-a", "session-2", "ad-a", base.Add(4*time.Minute))
	insertView("s2-b", "session-2", "ad-b", base.Add(5*time.Minute))
	// A single session is below the two-session privacy/quality threshold.
	insertView("s3-b", "session-3", "ad-b", base.Add(6*time.Minute))
	insertView("s3-c", "session-3", "ad-c", base.Add(7*time.Minute))
	// Cross-type co-views are intentionally not exposed by this projection.
	if _, err := db.ExecContext(ctx, `
		INSERT INTO "analytics_events" ("id", "event", "sessionId", "metadata", "createdAt")
		VALUES ('s1-product', 'PRODUCT_VIEW', 'session-1', '{"productId":"product-a"}'::jsonb, $1)
	`, base.Add(3*time.Minute)); err != nil {
		t.Fatalf("insert cross-type view: %v", err)
	}

	first, err := Refresh(ctx, db)
	if err != nil {
		t.Fatalf("first recommendation index refresh: %v", err)
	}
	if !first.Refreshed || first.SkippedLocked || first.IndexedPairs != 2 {
		t.Fatalf("first refresh = %+v, want two directional pairs", first)
	}

	rows, err := db.QueryContext(ctx, `
		SELECT "sourceType", "sourceId", "relatedType", "relatedId", "coViewSessions"
		FROM "recommendation_item_affinity_mv"
		ORDER BY "sourceId", "relatedId"
	`)
	if err != nil {
		t.Fatalf("query recommendation pairs: %v", err)
	}
	defer rows.Close()
	seen := map[string]int64{}
	for rows.Next() {
		var sourceType, sourceID, relatedType, relatedID string
		var sessions int64
		if err := rows.Scan(&sourceType, &sourceID, &relatedType, &relatedID, &sessions); err != nil {
			t.Fatalf("scan recommendation pair: %v", err)
		}
		if sourceType != "AD" || relatedType != "AD" || sessions != 2 {
			t.Fatalf("unexpected pair values: %s/%s -> %s/%s, sessions=%d", sourceType, sourceID, relatedType, relatedID, sessions)
		}
		seen[sourceID+"->"+relatedID] = sessions
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("iterate recommendation pairs: %v", err)
	}
	if len(seen) != 2 || seen["ad-a->ad-b"] != 2 || seen["ad-b->ad-a"] != 2 {
		t.Fatalf("unexpected co-view pairs: %#v", seen)
	}

	var identifyingColumns int
	if err := db.QueryRowContext(ctx, `
		SELECT COUNT(*)
		FROM information_schema.columns
		WHERE table_schema = current_schema()
		  AND table_name = 'recommendation_item_affinity_mv'
		  AND column_name IN ('userId', 'sessionId')
	`).Scan(&identifyingColumns); err != nil {
		t.Fatalf("inspect recommendation projection columns: %v", err)
	}
	if identifyingColumns != 0 {
		t.Fatalf("recommendation projection exposes %d user/session columns", identifyingColumns)
	}

	status, err := ReadStatus(ctx, db)
	if err != nil {
		t.Fatalf("read recommendation index status: %v", err)
	}
	if !status.Fresh || status.IndexedPairs != 2 || status.LastError != "" {
		t.Fatalf("unexpected recommendation index status: %+v", status)
	}

	// The second invocation exercises REFRESH MATERIALIZED VIEW CONCURRENTLY.
	second, err := Refresh(ctx, db)
	if err != nil {
		t.Fatalf("concurrent recommendation index refresh: %v", err)
	}
	if !second.Refreshed || second.IndexedPairs != 2 {
		t.Fatalf("second refresh = %+v, want two retained pairs", second)
	}
}

func openRecommendationIntegrationDB(t *testing.T, ctx context.Context, dsn string) *sql.DB {
	t.Helper()
	admin, err := sql.Open("pgx", dsn)
	if err != nil {
		t.Fatalf("open integration PostgreSQL: %v", err)
	}
	t.Cleanup(func() { _ = admin.Close() })
	if err := admin.PingContext(ctx); err != nil {
		t.Fatalf("ping integration PostgreSQL: %v", err)
	}

	schema := fmt.Sprintf("mp_recommendation_it_%d", time.Now().UnixNano())
	if _, err := admin.ExecContext(ctx, `CREATE SCHEMA "`+schema+`"`); err != nil {
		t.Fatalf("create isolated integration schema: %v", err)
	}
	t.Cleanup(func() {
		cleanupCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_, _ = admin.ExecContext(cleanupCtx, `DROP SCHEMA IF EXISTS "`+schema+`" CASCADE`)
	})

	parsed, err := url.Parse(dsn)
	if err != nil {
		t.Fatalf("parse integration PostgreSQL URL: %v", err)
	}
	query := parsed.Query()
	query.Set("search_path", schema)
	parsed.RawQuery = query.Encode()
	db, err := sql.Open("pgx", parsed.String())
	if err != nil {
		t.Fatalf("open isolated integration PostgreSQL schema: %v", err)
	}
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)
	t.Cleanup(func() { _ = db.Close() })
	if err := db.PingContext(ctx); err != nil {
		t.Fatalf("ping isolated integration PostgreSQL schema: %v", err)
	}
	var currentSchema string
	if err := db.QueryRowContext(ctx, `SELECT current_schema()`).Scan(&currentSchema); err != nil {
		t.Fatalf("read isolated search_path: %v", err)
	}
	if currentSchema != schema {
		t.Fatalf("PostgreSQL search_path = %q, want %q", currentSchema, schema)
	}
	return db
}
