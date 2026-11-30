// Package recommendationindex maintains a rebuildable, privacy-minimized
// co-view projection used to improve item-detail recommendations.
// The source of truth remains analytics_events; this package stores only
// item-to-item aggregates and never materializes user or session identifiers.
package recommendationindex

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"
)

const (
	AdvisoryLockID  int64 = 731904308
	ViewName              = "recommendation_item_affinity_mv"
	StateTableName        = "recommendation_affinity_index_state"
	FreshnessWindow       = 30 * time.Minute
)

type Result struct {
	Refreshed      bool      `json:"refreshed"`
	SkippedLocked  bool      `json:"skippedLocked"`
	IndexedPairs   int64     `json:"indexedPairs"`
	DurationMillis int64     `json:"durationMillis"`
	RefreshedAt    time.Time `json:"refreshedAt,omitempty"`
}

type Status struct {
	RefreshedAt    *time.Time `json:"refreshedAt"`
	IndexedPairs   int64      `json:"indexedPairs"`
	DurationMillis int64      `json:"durationMillis"`
	LastError      string     `json:"lastError,omitempty"`
	Fresh          bool       `json:"fresh"`
}

// IsFresh returns true only for a timestamp within the supported freshness
// window. Future timestamps are treated as stale to avoid clock-skew masking.
func IsFresh(refreshedAt *time.Time, now time.Time) bool {
	if refreshedAt == nil {
		return false
	}
	age := now.Sub(*refreshedAt)
	return age >= 0 && age <= FreshnessWindow
}

// Refresh serializes refreshes across Go instances using a session advisory
// lock. Concurrent refresh keeps the previous generation readable while the
// next one is being built; first population uses a regular refresh because
// PostgreSQL does not allow CONCURRENTLY before a materialized view is ready.
func Refresh(ctx context.Context, db *sql.DB) (result Result, err error) {
	if db == nil {
		return result, errors.New("recommendation affinity database is required")
	}
	conn, err := db.Conn(ctx)
	if err != nil {
		return result, fmt.Errorf("acquire recommendation affinity connection: %w", err)
	}
	defer conn.Close()

	var acquired bool
	if err := conn.QueryRowContext(ctx, `SELECT pg_try_advisory_lock($1)`, AdvisoryLockID).Scan(&acquired); err != nil {
		return result, fmt.Errorf("acquire recommendation affinity advisory lock: %w", err)
	}
	if !acquired {
		result.SkippedLocked = true
		return result, nil
	}
	defer func() {
		unlockCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		var unlocked bool
		if unlockErr := conn.QueryRowContext(unlockCtx, `SELECT pg_advisory_unlock($1)`, AdvisoryLockID).Scan(&unlocked); unlockErr != nil && err == nil {
			err = fmt.Errorf("release recommendation affinity advisory lock: %w", unlockErr)
		} else if unlockErr == nil && !unlocked && err == nil {
			err = errors.New("recommendation affinity advisory lock was not held at release")
		}
	}()

	started := time.Now()
	var exists bool
	if err := conn.QueryRowContext(ctx, `SELECT to_regclass($1) IS NOT NULL`, ViewName).Scan(&exists); err != nil {
		return result, fmt.Errorf("inspect recommendation affinity projection: %w", err)
	}
	if !exists {
		return result, errors.New("recommendation affinity migration is not applied")
	}
	if _, err := conn.ExecContext(ctx, `
		UPDATE "recommendation_affinity_index_state"
		SET "refreshedAt" = NOW() - INTERVAL '31 minutes',
		    "lastError" = NULL,
		    "updatedAt" = NOW()
		WHERE "singletonId" = 1
	`); err != nil {
		return result, fmt.Errorf("mark recommendation affinity projection stale: %w", err)
	}

	var populated bool
	if err := conn.QueryRowContext(ctx, `
		SELECT COALESCE((
			SELECT ispopulated FROM pg_matviews
			WHERE schemaname = current_schema() AND matviewname = $1
		), false)
	`, ViewName).Scan(&populated); err != nil {
		persistError(conn, err)
		return result, fmt.Errorf("inspect recommendation affinity population: %w", err)
	}
	refreshSQL := `REFRESH MATERIALIZED VIEW "recommendation_item_affinity_mv"`
	if populated {
		refreshSQL = `REFRESH MATERIALIZED VIEW CONCURRENTLY "recommendation_item_affinity_mv"`
	}
	if _, err := conn.ExecContext(ctx, refreshSQL); err != nil {
		persistError(conn, err)
		return result, fmt.Errorf("refresh recommendation affinity projection: %w", err)
	}
	if _, err := conn.ExecContext(ctx, `ANALYZE "recommendation_item_affinity_mv"`); err != nil {
		persistError(conn, err)
		return result, fmt.Errorf("analyze recommendation affinity projection: %w", err)
	}
	// ANALYZE above refreshes pg_class.reltuples. The row estimate is enough
	// for monitoring and avoids an additional full scan of the affinity view.
	if err := conn.QueryRowContext(ctx, `
		SELECT COALESCE((
			SELECT GREATEST(c.reltuples, 0)::bigint
			FROM pg_class c
			WHERE c.oid = to_regclass($1)
		), 0)
	`, ViewName).Scan(&result.IndexedPairs); err != nil {
		persistError(conn, err)
		return result, fmt.Errorf("estimate recommendation affinity pairs: %w", err)
	}
	result.DurationMillis = time.Since(started).Milliseconds()
	if err := conn.QueryRowContext(ctx, `
		UPDATE "recommendation_affinity_index_state"
		SET "refreshedAt" = NOW(),
		    "indexedPairs" = $1,
		    "lastDurationMs" = $2,
		    "lastError" = NULL,
		    "updatedAt" = NOW()
		WHERE "singletonId" = 1
		RETURNING "refreshedAt"
	`, result.IndexedPairs, result.DurationMillis).Scan(&result.RefreshedAt); err != nil {
		return result, fmt.Errorf("record recommendation affinity refresh: %w", err)
	}
	result.Refreshed = true
	return result, nil
}

func ReadStatus(ctx context.Context, db *sql.DB) (Status, error) {
	if db == nil {
		return Status{}, errors.New("recommendation affinity database is required")
	}
	var status Status
	var refreshedAt sql.NullTime
	if err := db.QueryRowContext(ctx, `
		SELECT "refreshedAt", "indexedPairs", COALESCE("lastDurationMs", 0), COALESCE("lastError", '')
		FROM "recommendation_affinity_index_state"
		WHERE "singletonId" = 1
	`).Scan(&refreshedAt, &status.IndexedPairs, &status.DurationMillis, &status.LastError); err != nil {
		return status, fmt.Errorf("read recommendation affinity index status: %w", err)
	}
	if refreshedAt.Valid {
		value := refreshedAt.Time
		status.RefreshedAt = &value
		status.Fresh = IsFresh(status.RefreshedAt, time.Now().UTC())
	}
	status.LastError = strings.TrimSpace(status.LastError)
	return status, nil
}

func persistError(conn *sql.Conn, refreshErr error) {
	message := strings.TrimSpace(refreshErr.Error())
	if len(message) > 1000 {
		message = message[:1000]
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	_, _ = conn.ExecContext(ctx, `
		UPDATE "recommendation_affinity_index_state"
		SET "lastError" = $1, "updatedAt" = NOW()
		WHERE "singletonId" = 1
	`, message)
}
