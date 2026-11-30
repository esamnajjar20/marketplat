//go:build integration

package analyticsbuffer

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"testing"
	"time"

	"marketplat/apps/go-worker/internal/rediswire"
)

type rejectingExecer struct{ calls int }

func (db *rejectingExecer) ExecContext(context.Context, string, ...any) (sql.Result, error) {
	db.calls++
	return nil, errors.New("unexpected database write for an empty analytics batch")
}

func TestAnalyticsBufferEmptyRedisQueueIsAValidNoop(t *testing.T) {
	addr := os.Getenv("MARKETPLAT_TEST_REDIS_ADDR")
	if addr == "" {
		t.Skip("set MARKETPLAT_TEST_REDIS_ADDR to run analytics-buffer Redis integration tests")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	redis, err := rediswire.Dial(ctx, &rediswire.Config{Addr: addr, DB: 15})
	if err != nil {
		t.Fatalf("connect integration Redis DB 15: %v", err)
	}
	defer redis.Close()

	keys := []string{PendingKey, InflightKey, DeadLetterKey}
	cleanup := func() {
		args := append([]string{"DEL"}, keys...)
		_, _ = redis.Do(context.Background(), args...)
	}
	cleanup()
	defer cleanup()

	db := &rejectingExecer{}
	result, err := Flush(ctx, db, redis)
	if err != nil {
		t.Fatalf("flush empty analytics queue: %v", err)
	}
	if result.Popped != 0 || result.Invalid != 0 || result.BatchesStaged != 0 {
		t.Fatalf("empty analytics flush returned unexpected result: %+v", result)
	}
	if db.calls != 0 {
		t.Fatalf("empty analytics flush made %d database writes, want zero", db.calls)
	}

	for _, item := range []struct {
		command string
		key     string
		want    int64
	}{{"LLEN", PendingKey, 0}, {"HLEN", InflightKey, 0}, {"HLEN", DeadLetterKey, 0}} {
		value, err := redis.Do(ctx, item.command, item.key)
		if err != nil {
			t.Fatalf("read %s %s: %v", item.command, item.key, err)
		}
		count, ok := value.(int64)
		if !ok || count != item.want {
			t.Fatalf("%s %s = %v, want %d", item.command, item.key, value, item.want)
		}
	}
}
