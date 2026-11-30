//go:build integration

package activitybuffer

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"os"
	"testing"
	"time"

	_ "github.com/jackc/pgx/v5/stdlib"

	"marketplat/apps/go-worker/internal/rediswire"
)

func TestActivityBufferPostgresRedisRecoveryAndPoisonIsolation(t *testing.T) {
	dsn := os.Getenv("MARKETPLAT_TEST_DATABASE_URL")
	redisAddr := os.Getenv("MARKETPLAT_TEST_REDIS_ADDR")
	if dsn == "" || redisAddr == "" {
		t.Skip("set MARKETPLAT_TEST_DATABASE_URL and MARKETPLAT_TEST_REDIS_ADDR to run Activity integration tests")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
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

	schema := fmt.Sprintf("mp_activity_it_%d", time.Now().UnixNano())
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
		CREATE TYPE "UserActivityType" AS ENUM ('AD_CREATED');
		CREATE TYPE "ActivityEntityType" AS ENUM ('AD');
		CREATE TABLE "users" ("id" TEXT PRIMARY KEY);
		CREATE TABLE "user_activities" (
			"id" TEXT PRIMARY KEY,
			"userId" TEXT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
			"type" "UserActivityType" NOT NULL,
			"title" TEXT NOT NULL CHECK ("title" <> 'reject-me'),
			"description" TEXT,
			"entityType" "ActivityEntityType",
			"entityId" TEXT,
			"metadata" JSONB,
			"idempotencyKey" TEXT UNIQUE,
			"createdAt" TIMESTAMP(3) NOT NULL
		);
		INSERT INTO "users" ("id") VALUES ('user-1');
	`
	if _, err := db.ExecContext(ctx, ddl); err != nil {
		t.Fatalf("create temporary Activity schema: %v", err)
	}
	connection, err := db.Conn(ctx)
	if err != nil {
		t.Fatalf("acquire scoped PostgreSQL connection: %v", err)
	}
	defer connection.Close()

	redis, err := rediswire.Dial(ctx, &rediswire.Config{Addr: redisAddr, DB: 15})
	if err != nil {
		t.Fatalf("connect integration Redis DB 15: %v", err)
	}
	defer redis.Close()
	keys := []string{RedisKey, InflightKey, DeadLetterKey, DeadLetterExpiryKey}
	cleanupRedis := func() {
		args := append([]string{"DEL"}, keys...)
		_, _ = redis.Do(context.Background(), args...)
	}
	cleanupRedis()
	defer cleanupRedis()

	// Empty LRANGE results must be encoded as [] (not {}) so they are a
	// harmless no-op rather than a malformed batch sent to the dead-letter queue.
	emptyResult, err := Flush(ctx, connection, redis)
	if err != nil {
		t.Fatalf("flush empty Activity queue: %v", err)
	}
	if emptyResult.Popped != 0 || emptyResult.Invalid != 0 {
		t.Fatalf("empty Activity flush returned unexpected result: %+v", emptyResult)
	}
	emptyDeadLetters, err := redis.Do(ctx, "HLEN", DeadLetterKey)
	if err != nil || emptyDeadLetters.(int64) != 0 {
		t.Fatalf("empty Activity flush created dead letters: count=%v err=%v", emptyDeadLetters, err)
	}

	// First verify ordinary writes and idempotent recovery after the DB commit
	// but before the Redis inflight acknowledgement.
	first := integrationActivityJSON(t, "user-1", "activity-1", "first row")
	if _, err := redis.Do(ctx, "RPUSH", RedisKey, first); err != nil {
		t.Fatalf("queue first Activity entry: %v", err)
	}
	result, err := Flush(ctx, connection, redis)
	if err != nil {
		t.Fatalf("flush first Activity entry: %v", err)
	}
	if result.Inserted != 1 || result.Popped != 1 {
		t.Fatalf("first flush result = %+v, want one inserted/popped row", result)
	}
	stagedReplay, _ := json.Marshal([]string{first})
	if _, err := redis.Do(ctx, "HSET", InflightKey, "committed-before-ack", string(stagedReplay)); err != nil {
		t.Fatalf("stage simulated crash replay: %v", err)
	}
	if _, err := Flush(ctx, connection, redis); err != nil {
		t.Fatalf("recover simulated crash replay: %v", err)
	}
	var count int
	if err := connection.QueryRowContext(ctx, `SELECT COUNT(*) FROM "user_activities" WHERE "idempotencyKey" = 'activity-1'`).Scan(&count); err != nil {
		t.Fatalf("count replayed Activity row: %v", err)
	}
	if count != 1 {
		t.Fatalf("idempotent replay inserted %d copies, want exactly one", count)
	}

	// A missing user and one SQL CHECK-violating row must be dead-lettered,
	// while a good row in the same Redis batch still commits successfully.
	poisonEntries := []string{
		integrationActivityJSON(t, "deleted-user", "activity-missing-user", "missing user"),
		integrationActivityJSON(t, "user-1", "activity-good-next-to-poison", "good row"),
		integrationActivityJSON(t, "user-1", "activity-check-violation", "reject-me"),
	}
	for _, raw := range poisonEntries {
		if _, err := redis.Do(ctx, "RPUSH", RedisKey, raw); err != nil {
			t.Fatalf("queue poison-isolation Activity entry: %v", err)
		}
	}
	result, err = Flush(ctx, connection, redis)
	if err != nil {
		t.Fatalf("flush mixed valid/poison Activity entries: %v", err)
	}
	if result.Inserted != 1 || result.Invalid != 2 {
		t.Fatalf("mixed flush result = %+v, want one inserted and two dead-lettered", result)
	}
	if err := connection.QueryRowContext(ctx, `SELECT COUNT(*) FROM "user_activities" WHERE "idempotencyKey" = 'activity-good-next-to-poison'`).Scan(&count); err != nil {
		t.Fatalf("count good row in mixed batch: %v", err)
	}
	if count != 1 {
		t.Fatalf("good row beside poison was not committed: count=%d", count)
	}
	if err := connection.QueryRowContext(ctx, `SELECT COUNT(*) FROM "user_activities" WHERE "idempotencyKey" = 'activity-check-violation'`).Scan(&count); err != nil {
		t.Fatalf("count rejected row: %v", err)
	}
	if count != 0 {
		t.Fatalf("constraint-violating Activity row was inserted: count=%d", count)
	}
	pending, err := redis.Do(ctx, "LLEN", RedisKey)
	if err != nil || pending.(int64) != 0 {
		t.Fatalf("Activity pending queue = %v, err=%v; want 0", pending, err)
	}
	inflight, err := redis.Do(ctx, "HLEN", InflightKey)
	if err != nil || inflight.(int64) != 0 {
		t.Fatalf("Activity inflight hash = %v, err=%v; want 0", inflight, err)
	}
	dead, err := redis.Do(ctx, "HLEN", DeadLetterKey)
	if err != nil || dead.(int64) != 2 {
		t.Fatalf("Activity dead-letter hash = %v, err=%v; want 2", dead, err)
	}
	expiryIndex, err := redis.Do(ctx, "ZCARD", DeadLetterExpiryKey)
	if err != nil || expiryIndex.(int64) != 2 {
		t.Fatalf("Activity dead-letter expiry index = %v, err=%v; want 2", expiryIndex, err)
	}

	// Records older than the retention window are removed individually even
	// while newer records remain in the same active hash.
	oldTime := time.Now().Add(-time.Duration(DeadLetterRetention+60) * time.Second)
	if err := storeDeadLetterPayload(ctx, redis, "expired-record", `{}`, oldTime); err != nil {
		t.Fatalf("insert expired DLQ fixture: %v", err)
	}
	oldValue, err := redis.Do(ctx, "HGET", DeadLetterKey, "expired-record")
	if err != nil || oldValue != nil {
		t.Fatalf("expired DLQ fixture remains in hash: value=%v err=%v", oldValue, err)
	}
	dead, err = redis.Do(ctx, "HLEN", DeadLetterKey)
	if err != nil || dead.(int64) != 2 {
		t.Fatalf("new DLQ entries were removed with expired fixture: count=%v err=%v", dead, err)
	}
}

func integrationActivityJSON(t *testing.T, userID, key, title string) string {
	t.Helper()
	encoded, err := json.Marshal(map[string]any{
		"userId":         userID,
		"type":           "AD_CREATED",
		"title":          title,
		"idempotencyKey": key,
		"createdAt":      time.Now().UTC().Format(time.RFC3339Nano),
	})
	if err != nil {
		t.Fatalf("encode integration Activity entry: %v", err)
	}
	return string(encoded)
}
