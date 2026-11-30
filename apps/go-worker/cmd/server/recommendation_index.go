package main

import (
	"context"
	"errors"
	"net/http"
	"time"

	"marketplat/apps/go-worker/internal/recommendationindex"
)

func (s *server) runRecommendationIndexRefresh(w http.ResponseWriter, r *http.Request) {
	if !authorized(r, s.token) {
		writeError(w, http.StatusUnauthorized, "unauthorized")
		return
	}
	if !requireEmptyJSONObject(w, r, 1024) {
		return
	}
	if !s.recommendationIndexEnabled {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "recommendation affinity index worker is disabled"})
		return
	}
	if !shouldRunIndexRefresh(s.db.Stats()) {
		w.Header().Set("Retry-After", "300")
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "recommendation index refresh deferred because database capacity is busy"})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), searchIndexRefreshTimeout)
	defer cancel()
	result, err := recommendationindex.Refresh(ctx, s.db)
	if err != nil {
		if s.logger != nil {
			s.logger.Error("recommendation affinity index refresh failed", "error", err)
		}
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "recommendation affinity index refresh failed"})
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *server) recommendationIndexStatus(w http.ResponseWriter, r *http.Request) {
	if !authorized(r, s.token) {
		writeError(w, http.StatusUnauthorized, "unauthorized")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
	defer cancel()
	status, err := recommendationindex.ReadStatus(ctx, s.db)
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) {
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "recommendation affinity index status timed out"})
			return
		}
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "recommendation affinity index is not installed or unavailable"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"enabled":                s.recommendationIndexEnabled,
		"fresh":                  status.Fresh,
		"refreshedAt":            status.RefreshedAt,
		"indexedPairs":           status.IndexedPairs,
		"durationMillis":         status.DurationMillis,
		"lastError":              status.LastError,
		"refreshIntervalSeconds": int(searchIndexRefreshAfter / time.Second),
		"checkIntervalSeconds":   int(searchIndexCheckInterval / time.Second),
	})
}
