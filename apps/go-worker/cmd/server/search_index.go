package main

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"time"

	"marketplat/apps/go-worker/internal/recommendationindex"
	"marketplat/apps/go-worker/internal/searchindex"
)

const (
	searchIndexCheckInterval  = 5 * time.Minute
	searchIndexRefreshAfter   = 20 * time.Minute
	searchIndexRefreshTimeout = 5 * time.Minute
)

func (s *server) runSearchIndexRefresh(w http.ResponseWriter, r *http.Request) {
	if !authorized(r, s.token) {
		writeError(w, http.StatusUnauthorized, "unauthorized")
		return
	}
	if !requireEmptyJSONObject(w, r, 1024) {
		return
	}
	if !shouldRunIndexRefresh(s.db.Stats()) {
		w.Header().Set("Retry-After", "300")
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "search index refresh deferred because database capacity is busy"})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), searchIndexRefreshTimeout)
	defer cancel()
	result, err := searchindex.Refresh(ctx, s.db)
	if err != nil {
		if s.logger != nil {
			s.logger.Error("search suggestion index refresh failed", "error", err)
		}
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "search suggestion index refresh failed"})
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *server) searchIndexStatus(w http.ResponseWriter, r *http.Request) {
	if !authorized(r, s.token) {
		writeError(w, http.StatusUnauthorized, "unauthorized")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
	defer cancel()
	status, err := searchindex.ReadStatus(ctx, s.db)
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) {
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "search index status timed out"})
			return
		}
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "search suggestion index is not installed or unavailable"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"enabled":                s.searchIndexEnabled,
		"fresh":                  status.Fresh,
		"refreshedAt":            status.RefreshedAt,
		"indexedRows":            status.IndexedRows,
		"trendingRows":           status.TrendingRows,
		"durationMillis":         status.DurationMillis,
		"lastError":              status.LastError,
		"refreshIntervalSeconds": int(searchIndexRefreshAfter / time.Second),
		"checkIntervalSeconds":   int(searchIndexCheckInterval / time.Second),
	})
}

// shouldRunIndexRefresh makes expensive materialized-view rebuilds yield when
// the Go DB pool cannot keep one connection free for ordinary internal requests
// and worker heartbeats while the refresh itself holds a dedicated connection.
func shouldRunIndexRefresh(stats sql.DBStats) bool {
	if stats.MaxOpenConnections > 0 && stats.MaxOpenConnections-stats.InUse < 2 {
		return false
	}
	return true
}

func shouldRefreshIndex(refreshedAt *time.Time, now time.Time, refreshAfter time.Duration) bool {
	if refreshedAt == nil {
		return true
	}
	age := now.Sub(*refreshedAt)
	return age < 0 || age >= refreshAfter
}

func (s *server) runSearchIndexWorker(ctx context.Context) {
	ticker := time.NewTicker(searchIndexCheckInterval)
	defer ticker.Stop()

	refresh := func() {
		releaseLoad := s.load.Begin()
		defer releaseLoad()
		poolStats := s.db.Stats()
		if !shouldRunIndexRefresh(poolStats) {
			if s.logger != nil {
				s.logger.Debug("index refresh deferred to preserve a spare database connection",
					"databaseInUse", poolStats.InUse,
					"databaseMaxOpen", poolStats.MaxOpenConnections)
			}
			return
		}
		if s.searchIndexEnabled {
			s.refreshSearchIndexIfDue(ctx)
		}
		if s.recommendationIndexEnabled {
			s.refreshRecommendationIndexIfDue(ctx)
		}
	}

	// Check once on startup. A recent, already-fresh projection is reused
	// across deploys instead of triggering an expensive full refresh each time.
	refresh()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			refresh()
		}
	}
}

func (s *server) refreshSearchIndexIfDue(parent context.Context) {
	statusCtx, statusCancel := context.WithTimeout(parent, 2*time.Second)
	status, statusErr := searchindex.ReadStatus(statusCtx, s.db)
	statusCancel()
	if statusErr != nil {
		if s.logger != nil {
			s.logger.Warn("search index refresh skipped because status could not be read", "error", statusErr)
		}
		return
	}
	if !shouldRefreshIndex(status.RefreshedAt, time.Now().UTC(), searchIndexRefreshAfter) {
		return
	}
	runCtx, cancel := context.WithTimeout(parent, searchIndexRefreshTimeout)
	result, err := searchindex.Refresh(runCtx, s.db)
	cancel()
	if err != nil {
		if s.logger != nil {
			s.logger.Error("background search suggestion index refresh failed", "error", err)
		}
		return
	}
	if s.logger != nil {
		if result.SkippedLocked {
			s.logger.Debug("background search index refresh skipped; another instance owns the advisory lock")
		} else if result.Refreshed {
			s.logger.Info("background search suggestion index refreshed", "estimatedRows", result.IndexedRows, "estimatedTrendingRows", result.TrendingRows, "durationMillis", result.DurationMillis)
		}
	}
}

func (s *server) refreshRecommendationIndexIfDue(parent context.Context) {
	statusCtx, statusCancel := context.WithTimeout(parent, 2*time.Second)
	status, statusErr := recommendationindex.ReadStatus(statusCtx, s.db)
	statusCancel()
	if statusErr != nil {
		if s.logger != nil {
			s.logger.Warn("recommendation index refresh skipped because status could not be read", "error", statusErr)
		}
		return
	}
	if !shouldRefreshIndex(status.RefreshedAt, time.Now().UTC(), searchIndexRefreshAfter) {
		return
	}
	runCtx, cancel := context.WithTimeout(parent, searchIndexRefreshTimeout)
	result, err := recommendationindex.Refresh(runCtx, s.db)
	cancel()
	if err != nil {
		if s.logger != nil {
			s.logger.Error("background recommendation affinity index refresh failed", "error", err)
		}
		return
	}
	if s.logger != nil {
		if result.SkippedLocked {
			s.logger.Debug("background recommendation index refresh skipped; another instance owns the advisory lock")
		} else if result.Refreshed {
			s.logger.Info("background recommendation affinity index refreshed", "estimatedPairs", result.IndexedPairs, "durationMillis", result.DurationMillis)
		}
	}
}
