package main

import (
	"context"
	"net/http"
	"os"
	"strings"
	"time"

	"marketplat/apps/go-worker/internal/recommendations"
)

// aggregateRecommendations is the item-12 shadow endpoint for the AD
// recommendation rail: it reimplements the Express
// getRecommendations aggregation and returns the ordered ID list plus
// per-stage timings, which Express's shadow mode compares against the
// rail it actually served. Read-only; the Express path stays authoritative
// until the cutover flag lands (item 12 PR B).
func (s *server) aggregateRecommendations(w http.ResponseWriter, r *http.Request) {
	if !authorized(r, s.token) {
		writeError(w, http.StatusUnauthorized, "unauthorized")
		return
	}
	aggregator := &recommendations.Aggregator{
		DB:            s.db,
		CoViewEnabled: strings.TrimSpace(os.Getenv("RECOMMENDATIONS_COVIEW_ENABLED")) == "true",
		Logger:        s.logger,
	}
	var request recommendations.Request
	if !decodeStrictJSON(w, r, 16*1024, &request, "invalid recommendations aggregate request") {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
	defer cancel()
	if request.Type == "store" {
		result, err := aggregator.AggregateStores(ctx, request)
		if err != nil {
			s.logger.Error("store recommendations aggregate failed", "error", err)
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "recommendations aggregate failed"})
			return
		}
		writeJSON(w, http.StatusOK, result)
		return
	}
	if request.Type == "provider" {
		result, err := aggregator.AggregateProviders(ctx, request)
		if err != nil {
			s.logger.Error("provider recommendations aggregate failed", "error", err)
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "recommendations aggregate failed"})
			return
		}
		writeJSON(w, http.StatusOK, result)
		return
	}
	entity := recommendations.EntityAd
	switch request.Type {
	case "", "ad":
	case "product":
		entity = recommendations.EntityProduct
	case "service":
		entity = recommendations.EntityService
	default:
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "unknown recommendations type"})
		return
	}
	result, err := aggregator.Aggregate(ctx, entity, request)
	if err != nil {
		s.logger.Error("recommendations aggregate failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "recommendations aggregate failed"})
		return
	}
	writeJSON(w, http.StatusOK, result)
}
