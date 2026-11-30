// Package searchindex refreshes the PostgreSQL-backed autocomplete projections.
// The primary full-text search indexes remain PostgreSQL GIN indexes maintained
// transactionally by PostgreSQL; this package owns the rebuildable catalog and
// privacy-filtered query-trend projections used by autocomplete.
package searchindex

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"
)

const (
	AdvisoryLockID      int64 = 731904307
	FreshnessWindow           = 30 * time.Minute
	ViewName                  = "search_suggestions_mv"
	QueryTrendsViewName       = "search_query_trends_mv"
	StateTableName            = "search_suggestion_index_state"
)

type Result struct {
	Refreshed      bool      `json:"refreshed"`
	SkippedLocked  bool      `json:"skippedLocked"`
	IndexedRows    int64     `json:"indexedRows"`
	TrendingRows   int64     `json:"trendingRows"`
	DurationMillis int64     `json:"durationMillis"`
	RefreshedAt    time.Time `json:"refreshedAt,omitempty"`
}

type Status struct {
	RefreshedAt    *time.Time `json:"refreshedAt"`
	IndexedRows    int64      `json:"indexedRows"`
	TrendingRows   int64      `json:"trendingRows"`
	DurationMillis int64      `json:"durationMillis"`
	LastError      string     `json:"lastError,omitempty"`
	Fresh          bool       `json:"fresh"`
}

// IsFresh applies the same freshness rule used by the API autocomplete query.
func IsFresh(refreshedAt *time.Time, now time.Time) bool {
	if refreshedAt == nil {
		return false
	}
	age := now.Sub(*refreshedAt)
	return age >= 0 && age <= FreshnessWindow
}

// Refresh takes a session advisory lock. It marks the shared freshness row
// stale before refreshing either projection, then publishes one freshness
// timestamp only after both materialized views are refreshed successfully.
// CONCURRENTLY keeps readers of the previous generation available to other
// internal consumers while the replacement is built.
func Refresh(ctx context.Context, db *sql.DB) (result Result, err error) {
	if db == nil {
		return result, errors.New("search index database is required")
	}
	conn, err := db.Conn(ctx)
	if err != nil {
		return result, fmt.Errorf("acquire search index connection: %w", err)
	}
	defer conn.Close()

	var acquired bool
	if err := conn.QueryRowContext(ctx, `SELECT pg_try_advisory_lock($1)`, AdvisoryLockID).Scan(&acquired); err != nil {
		return result, fmt.Errorf("acquire search index advisory lock: %w", err)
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
			err = fmt.Errorf("release search index advisory lock: %w", unlockErr)
		} else if unlockErr == nil && !unlocked && err == nil {
			err = errors.New("search index advisory lock was not held at release")
		}
	}()

	started := time.Now()
	// Prevent the API from reading a half-refreshed pair. During the refresh it
	// uses its live-table fallback; if this worker crashes, the stale marker
	// remains and no partial generation is advertised as fresh.
	if _, err := conn.ExecContext(ctx, `
		UPDATE "search_suggestion_index_state"
		SET "refreshedAt" = NOW() - INTERVAL '31 minutes',
		    "lastError" = NULL,
		    "updatedAt" = NOW()
		WHERE "singletonId" = 1
	`); err != nil {
		return result, fmt.Errorf("mark search suggestion projections stale: %w", err)
	}
	// Both projections share one lock and one freshness timestamp. The API
	// only reads either projection while this timestamp is fresh, so it never
	// treats a half-refreshed pair as a complete generation.
	if err := refreshMaterializedView(ctx, conn, ViewName); err != nil {
		persistError(conn, err)
		return result, fmt.Errorf("refresh search suggestion materialized view: %w", err)
	}
	if err := refreshMaterializedView(ctx, conn, QueryTrendsViewName); err != nil {
		persistError(conn, err)
		return result, fmt.Errorf("refresh search query trends materialized view: %w", err)
	}
	// ANALYZE above updates pg_class.reltuples. Use its row estimate for
	// operational status instead of two full COUNT(*) scans over potentially
	// large materialized views. The values are intentionally approximate.
	if result.IndexedRows, err = estimateMaterializedRows(ctx, conn, ViewName); err != nil {
		persistError(conn, err)
		return result, fmt.Errorf("estimate indexed search suggestions: %w", err)
	}
	if result.TrendingRows, err = estimateMaterializedRows(ctx, conn, QueryTrendsViewName); err != nil {
		persistError(conn, err)
		return result, fmt.Errorf("estimate indexed search query trends: %w", err)
	}
	result.DurationMillis = time.Since(started).Milliseconds()
	if err := conn.QueryRowContext(ctx, `
		UPDATE "search_suggestion_index_state"
		SET "refreshedAt" = NOW(),
		    "indexedRows" = $1,
		    "trendingRows" = $2,
		    "lastDurationMs" = $3,
		    "lastError" = NULL,
		    "updatedAt" = NOW()
		WHERE "singletonId" = 1
		RETURNING "refreshedAt"
	`, result.IndexedRows, result.TrendingRows, result.DurationMillis).Scan(&result.RefreshedAt); err != nil {
		return result, fmt.Errorf("record search suggestion index refresh: %w", err)
	}
	result.Refreshed = true
	return result, nil
}

// estimateMaterializedRows reads PostgreSQL's ANALYZE-maintained row estimate.
// It is suitable for status/metrics only; business decisions must query the
// materialized view itself.
func estimateMaterializedRows(ctx context.Context, conn *sql.Conn, name string) (int64, error) {
	switch name {
	case ViewName, QueryTrendsViewName:
	default:
		return 0, fmt.Errorf("unsupported search projection %q", name)
	}
	var rows int64
	err := conn.QueryRowContext(ctx, `
		SELECT COALESCE((
			SELECT GREATEST(c.reltuples, 0)::bigint
			FROM pg_class c
			WHERE c.oid = to_regclass($1)
		), 0)
	`, name).Scan(&rows)
	if err != nil {
		return 0, err
	}
	return rows, nil
}

// refreshMaterializedView only accepts names declared above. Keeping the
// SQL identifiers on this allowlist avoids interpolating request-controlled
// values into PostgreSQL statements.
func refreshMaterializedView(ctx context.Context, conn *sql.Conn, name string) error {
	var quotedName string
	switch name {
	case ViewName:
		quotedName = `"search_suggestions_mv"`
	case QueryTrendsViewName:
		quotedName = `"search_query_trends_mv"`
	default:
		return fmt.Errorf("unsupported search projection %q", name)
	}

	var populated bool
	if err := conn.QueryRowContext(ctx, `
		SELECT COALESCE((
			SELECT ispopulated
			FROM pg_matviews
			WHERE schemaname = current_schema() AND matviewname = $1
		), false)
	`, name).Scan(&populated); err != nil {
		return fmt.Errorf("inspect materialized view %s: %w", name, err)
	}

	refreshSQL := `REFRESH MATERIALIZED VIEW ` + quotedName
	if populated {
		refreshSQL = `REFRESH MATERIALIZED VIEW CONCURRENTLY ` + quotedName
	}
	if _, err := conn.ExecContext(ctx, refreshSQL); err != nil {
		return fmt.Errorf("refresh %s: %w", name, err)
	}
	if _, err := conn.ExecContext(ctx, `ANALYZE `+quotedName); err != nil {
		return fmt.Errorf("analyze %s: %w", name, err)
	}
	return nil
}

func ReadStatus(ctx context.Context, db *sql.DB) (Status, error) {
	if db == nil {
		return Status{}, errors.New("search index database is required")
	}
	var status Status
	var refreshedAt sql.NullTime
	if err := db.QueryRowContext(ctx, `
		SELECT "refreshedAt", "indexedRows", "trendingRows", COALESCE("lastDurationMs", 0), COALESCE("lastError", '')
		FROM "search_suggestion_index_state"
		WHERE "singletonId" = 1
	`).Scan(&refreshedAt, &status.IndexedRows, &status.TrendingRows, &status.DurationMillis, &status.LastError); err != nil {
		return status, fmt.Errorf("read search suggestion index status: %w", err)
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
		UPDATE "search_suggestion_index_state"
		SET "lastError" = $1, "updatedAt" = NOW()
		WHERE "singletonId" = 1
	`, message)
}
