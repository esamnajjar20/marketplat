package main

import (
	"context"
	"net/http"
	"time"

	"marketplat/apps/go-worker/internal/search"
)

// searchQuery is the item-14 shadow endpoint for GET /api/v1/search: it
// reimplements the Express unified-search UNION (ads, products, stores,
// service_listings) and returns the ordered result IDs plus the exact
// total and timing, which Express's search shadow compares against the
// page it actually served. Read-only; the Express path stays
// authoritative until the cutover flag lands (item 14 PR B).
func (s *server) searchQuery(w http.ResponseWriter, r *http.Request) {
	if !authorized(r, s.token) {
		writeError(w, http.StatusUnauthorized, "unauthorized")
		return
	}
	var request search.Query
	if !decodeStrictJSON(w, r, 16*1024, &request, "invalid search query request") {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
	defer cancel()
	searcher := &search.Searcher{DB: s.db}
	result, err := searcher.Search(ctx, request)
	if err != nil {
		s.logger.Error("unified search failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "search failed"})
		return
	}
	writeJSON(w, http.StatusOK, result)
}
