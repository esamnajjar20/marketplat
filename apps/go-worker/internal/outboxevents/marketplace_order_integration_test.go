//go:build integration

package outboxevents

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"os"
	"testing"
	"time"

	_ "github.com/jackc/pgx/v5/stdlib"
)

func TestMarketplaceOrderInsertHonoursPreferencesAndIsIdempotent(t *testing.T) {
	dsn := os.Getenv("MARKETPLAT_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("set MARKETPLAT_TEST_DATABASE_URL to run marketplace-order integration tests")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
	defer cancel()
	db, err := sql.Open("pgx", dsn)
	if err != nil {
		t.Fatal(err)
	}
	db.SetMaxOpenConns(1)
	defer db.Close()

	schema := fmt.Sprintf(`"mp_order_it_%d"`, time.Now().UnixNano())
	if _, err := db.ExecContext(ctx, `CREATE SCHEMA `+schema); err != nil {
		t.Fatal(err)
	}
	defer func() { _, _ = db.Exec(`DROP SCHEMA IF EXISTS ` + schema + ` CASCADE`) }()
	if _, err := db.ExecContext(ctx, `SET search_path TO `+schema); err != nil {
		t.Fatal(err)
	}
	for _, ddl := range []string{
		`CREATE TYPE "NotificationType" AS ENUM ('MARKETPLACE_ORDER_NEW', 'MARKETPLACE_ORDER_UPDATE')`,
		`CREATE TABLE "users" ("id" TEXT PRIMARY KEY, "notificationPreferences" JSONB)`,
		`CREATE TABLE "notifications" ("id" TEXT PRIMARY KEY, "idempotencyKey" TEXT UNIQUE, "userId" TEXT NOT NULL,
			"type" "NotificationType" NOT NULL, "title" TEXT NOT NULL, "body" TEXT NOT NULL, "data" JSONB,
			"createdAt" TIMESTAMP(3) NOT NULL DEFAULT NOW())`,
		`CREATE TABLE "notification_push_dispatches" ("id" TEXT PRIMARY KEY, "notificationId" TEXT NOT NULL,
			"userId" TEXT NOT NULL, "payload" JSONB NOT NULL, "idempotencyKey" TEXT UNIQUE)`,
		`INSERT INTO "users" ("id", "notificationPreferences") VALUES ('seller', '{"storeUpdates": false}'), ('buyer', NULL)`,
	} {
		if _, err := db.ExecContext(ctx, ddl); err != nil {
			t.Fatalf("ddl %q: %v", ddl, err)
		}
	}

	payload, err := parseMarketplaceOrderPayload([]byte(`{"event":"CREATED","orderId":"o1","buyerId":"buyer","sellerId":"seller","storeName":"متجر","status":"PENDING","total":"25.00","currency":"ILS"}`))
	if err != nil {
		t.Fatal(err)
	}
	for attempt := 1; attempt <= 2; attempt++ {
		tx, err := db.BeginTx(ctx, nil)
		if err != nil {
			t.Fatal(err)
		}
		if err := processMarketplaceOrder(ctx, tx, eventRow{ID: "evt1", EventType: MarketplaceOrderEvent, Payload: mustJSON(t, payload)}); err != nil {
			t.Fatalf("attempt %d: %v", attempt, err)
		}
		if err := tx.Commit(); err != nil {
			t.Fatal(err)
		}
	}

	var notifications, dispatches int
	var userID, key string
	if err := db.QueryRowContext(ctx, `SELECT COUNT(*), MIN("userId"), MIN("idempotencyKey") FROM "notifications"`).Scan(&notifications, &userID, &key); err != nil {
		t.Fatal(err)
	}
	if notifications != 1 || userID != "buyer" || key != "outbox:evt1:recipient:buyer" {
		t.Fatalf("want one buyer notification, got count=%d user=%s key=%s", notifications, userID, key)
	}
	if err := db.QueryRowContext(ctx, `SELECT COUNT(*) FROM "notification_push_dispatches"`).Scan(&dispatches); err != nil {
		t.Fatal(err)
	}
	if dispatches != 1 {
		t.Fatalf("want one push dispatch, got %d", dispatches)
	}
}

func mustJSON(t *testing.T, payload marketplaceOrderPayload) []byte {
	t.Helper()
	encoded, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	return encoded
}
