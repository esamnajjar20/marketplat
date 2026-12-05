//go:build integration

package searchindex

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

func TestSearchProjectionMigrationsAndRefreshAgainstPostgres(t *testing.T) {
	dsn := os.Getenv("MARKETPLAT_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("set MARKETPLAT_TEST_DATABASE_URL to run search index integration tests")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	db := openSearchIntegrationDB(t, ctx, dsn)
	defer db.Close()

	ddl := `
		CREATE FUNCTION arabic_normalize(input TEXT) RETURNS TEXT
		LANGUAGE SQL IMMUTABLE PARALLEL SAFE AS $$ SELECT lower(coalesce(input, '')) $$;
		CREATE TABLE "products" ("name" TEXT NOT NULL, "status" TEXT NOT NULL);
		CREATE TABLE "store_details" ("name" TEXT NOT NULL, "status" TEXT NOT NULL);
		CREATE TABLE "product_categories" ("nameAr" TEXT NOT NULL, "isActive" BOOLEAN NOT NULL);
		CREATE TABLE "service_categories" ("nameAr" TEXT NOT NULL, "isActive" BOOLEAN NOT NULL);
		CREATE TYPE "AnalyticsEventType" AS ENUM ('SEARCH');
		CREATE TABLE "analytics_events" (
			"id" TEXT PRIMARY KEY,
			"event" "AnalyticsEventType" NOT NULL,
			"sessionId" TEXT NOT NULL,
			"metadata" JSONB,
			"createdAt" TIMESTAMPTZ NOT NULL
		);
		INSERT INTO "products" ("name", "status") VALUES ('Galaxy S26', 'ACTIVE');
		INSERT INTO "products" ("name", "status") VALUES ('Inactive phone', 'DRAFT');
		INSERT INTO "store_details" ("name", "status") VALUES ('Mobile Store', 'ACTIVE');
		INSERT INTO "product_categories" ("nameAr", "isActive") VALUES ('هواتف', TRUE);
		INSERT INTO "service_categories" ("nameAr", "isActive") VALUES ('صيانة الهواتف', TRUE);
	`
	if _, err := db.ExecContext(ctx, ddl); err != nil {
		t.Fatalf("create search source schema: %v", err)
	}

	migrationPaths := []string{
		filepath.Join("../../../api/prisma/migrations", "20261102110000_search_suggestion_materialized_index", "migration.sql"),
		filepath.Join("../../../api/prisma/migrations", "20261130130000_search_query_trends_projection", "migration.sql"),
		filepath.Join("../../../api/prisma/migrations", "20261130190000_harden_search_trend_privacy", "migration.sql"),
	}
	for _, migrationPath := range migrationPaths {
		migration, err := os.ReadFile(migrationPath)
		if err != nil {
			t.Fatalf("read search migration %q: %v", migrationPath, err)
		}
		if _, err := db.ExecContext(ctx, string(migration)); err != nil {
			t.Fatalf("apply search migration %q: %v", migrationPath, err)
		}
	}

	// Applying the privacy-hardening migration must disable reads of the
	// destroyed materialized-view generation until the worker refreshes both
	// projections again.
	staleStatus, err := ReadStatus(ctx, db)
	if err != nil {
		t.Fatalf("read search index status before first refresh: %v", err)
	}
	if staleStatus.Fresh {
		t.Fatal("search index must remain stale after projection rebuild migration")
	}

	insertSearch := func(id, session, query string) {
		t.Helper()
		if _, err := db.ExecContext(ctx, `
			INSERT INTO "analytics_events" ("id", "event", "sessionId", "metadata", "createdAt")
			VALUES ($1, 'SEARCH', $2, jsonb_build_object('q', $3::text), NOW() - INTERVAL '2 minutes')
		`, id, session, query); err != nil {
			t.Fatalf("insert search event %s: %v", id, err)
		}
	}
	for i := 1; i <= 5; i++ {
		insertSearch(fmt.Sprintf("valid-%d", i), fmt.Sprintf("valid-session-%d", i), "Galaxy S26")
		insertSearch(fmt.Sprintf("email-%d", i), fmt.Sprintf("email-session-%d", i), "person@example.com")
		insertSearch(fmt.Sprintf("url-%d", i), fmt.Sprintf("url-session-%d", i), "https://example.com/item")
		insertSearch(fmt.Sprintf("phone-%d", i), fmt.Sprintf("phone-session-%d", i), "+970 599 123 456")
		insertSearch(fmt.Sprintf("arabic-phone-%d", i), fmt.Sprintf("arabic-phone-session-%d", i), "٠٥٩٩ ١٢٣ ٤٥٦")
		insertSearch(fmt.Sprintf("mixed-phone-%d", i), fmt.Sprintf("mixed-phone-session-%d", i), "اتصل بي 0599 123 456")
	}
	// Repeating a query in one session must not satisfy the five-session floor.
	insertSearch("valid-duplicate", "valid-session-1", "Galaxy S26")

	first, err := Refresh(ctx, db)
	if err != nil {
		t.Fatalf("first search index refresh: %v", err)
	}
	if !first.Refreshed || first.SkippedLocked || first.IndexedRows != 4 || first.TrendingRows != 1 {
		t.Fatalf("first refresh = %+v, want four suggestions and one trend", first)
	}

	var displayValue string
	var searchCount int64
	if err := db.QueryRowContext(ctx, `
		SELECT "displayValue", "searchCount"
		FROM "search_query_trends_mv"
		WHERE "normalizedValue" = 'galaxy s26'
	`).Scan(&displayValue, &searchCount); err != nil {
		t.Fatalf("read eligible search trend: %v", err)
	}
	if displayValue != "Galaxy S26" || searchCount != 5 {
		t.Fatalf("trend = %q with %d sessions, want Galaxy S26 with 5", displayValue, searchCount)
	}

	var unexpectedPrivateTrends int
	if err := db.QueryRowContext(ctx, `
		SELECT COUNT(*) FROM "search_query_trends_mv"
		WHERE "displayValue" IN (
		  'person@example.com',
		  'https://example.com/item',
		  '+970 599 123 456',
		  '٠٥٩٩ ١٢٣ ٤٥٦',
		  'اتصل بي 0599 123 456'
		)
	`).Scan(&unexpectedPrivateTrends); err != nil {
		t.Fatalf("check filtered search trends: %v", err)
	}
	if unexpectedPrivateTrends != 0 {
		t.Fatalf("privacy filters exposed %d email/URL/phone search terms", unexpectedPrivateTrends)
	}

	status, err := ReadStatus(ctx, db)
	if err != nil {
		t.Fatalf("read search index status: %v", err)
	}
	if !status.Fresh || status.IndexedRows != 4 || status.TrendingRows != 1 || status.LastError != "" {
		t.Fatalf("unexpected search index status: %+v", status)
	}

	// Exercise concurrent refresh after the initial population.
	second, err := Refresh(ctx, db)
	if err != nil {
		t.Fatalf("concurrent search index refresh: %v", err)
	}
	if !second.Refreshed || second.IndexedRows != 4 || second.TrendingRows != 1 {
		t.Fatalf("second refresh = %+v, want four suggestions and one trend", second)
	}
}

func openSearchIntegrationDB(t *testing.T, ctx context.Context, dsn string) *sql.DB {
	t.Helper()
	admin, err := sql.Open("pgx", dsn)
	if err != nil {
		t.Fatalf("open integration PostgreSQL: %v", err)
	}
	t.Cleanup(func() { _ = admin.Close() })
	if err := admin.PingContext(ctx); err != nil {
		t.Fatalf("ping integration PostgreSQL: %v", err)
	}

	schema := fmt.Sprintf("mp_search_it_%d", time.Now().UnixNano())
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
