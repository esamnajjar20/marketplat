package main

import (
	"context"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	"marketplat/apps/go-worker/internal/recommendations"
)

// homeFeedRailsRequest is the item-13 shadow input: the resolved identity
// and city the Express home feed already computed (profile-city fallback
// included), plus the rail limits home-feed.service.ts uses.
type homeFeedRailsRequest struct {
	UserID        string   `json:"userId"`
	City          string   `json:"city"`
	PerType       int      `json:"perType"`
	StoreLimit    int      `json:"storeLimit"`
	ProviderLimit int      `json:"providerLimit"`
	Lat           *float64 `json:"lat"`
	Lng           *float64 `json:"lng"`
}

// homeFeedRailsResponse carries one recommendations.Response per rail; a
// nil rail mirrors the Express settle() posture (one failing section must
// not take the whole feed down).
type homeFeedRailsResponse struct {
	Ads        *recommendations.Response `json:"ads"`
	Products   *recommendations.Response `json:"products"`
	Services   *recommendations.Response `json:"services"`
	Stores     *recommendations.Response `json:"stores"`
	Providers  *recommendations.Response `json:"providers"`
	DurationMs int64                     `json:"durationMs"`
}

// homeFeedRails is the item-13 shadow endpoint for /home/feed: it computes
// the five recommendation rails (ads/products/services at RAIL_POOL_PER_TYPE,
// stores/providers at their rail limits) with the same engines item 12
// built, so Express can compare served rail IDs against Go's. Read-only;
// the Express path stays authoritative until cutover.
func (s *server) homeFeedRails(w http.ResponseWriter, r *http.Request) {
	if !authorized(r, s.token) {
		writeError(w, http.StatusUnauthorized, "unauthorized")
		return
	}
	var request homeFeedRailsRequest
	if !decodeStrictJSON(w, r, 16*1024, &request, "invalid home feed rails request") {
		return
	}
	if request.PerType <= 0 {
		request.PerType = 24 // RAIL_POOL_PER_TYPE in home-feed.service.ts
	}
	if request.StoreLimit <= 0 {
		request.StoreLimit = 6
	}
	if request.ProviderLimit <= 0 {
		request.ProviderLimit = 6
	}

	aggregator := &recommendations.Aggregator{
		DB:            s.db,
		CoViewEnabled: strings.TrimSpace(os.Getenv("RECOMMENDATIONS_COVIEW_ENABLED")) == "true",
		Logger:        s.logger,
	}
	ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
	defer cancel()
	started := time.Now()

	base := recommendations.Request{
		UserID: request.UserID,
		City:   request.City,
		Lat:    request.Lat,
		Lng:    request.Lng,
	}
	entityReq := base
	entityReq.Limit = request.PerType

	var response homeFeedRailsResponse
	var wg sync.WaitGroup
	run := func(name string, fn func() (*recommendations.Response, error), dst **recommendations.Response) {
		defer wg.Done()
		result, err := fn()
		if err != nil {
			// settle() parity: a failing rail resolves to nil, not a 500.
			s.logger.Error("home feed rail failed", "rail", name, "error", err)
			return
		}
		*dst = result
	}

	wg.Add(5)
	go run("ads", func() (*recommendations.Response, error) {
		return aggregator.Aggregate(ctx, recommendations.EntityAd, entityReq)
	}, &response.Ads)
	go run("products", func() (*recommendations.Response, error) {
		return aggregator.Aggregate(ctx, recommendations.EntityProduct, entityReq)
	}, &response.Products)
	go run("services", func() (*recommendations.Response, error) {
		return aggregator.Aggregate(ctx, recommendations.EntityService, entityReq)
	}, &response.Services)
	go run("stores", func() (*recommendations.Response, error) {
		req := base
		req.Type = "store"
		req.Limit = request.StoreLimit
		return aggregator.AggregateStores(ctx, req)
	}, &response.Stores)
	go run("providers", func() (*recommendations.Response, error) {
		req := base
		req.Type = "provider"
		req.Limit = request.ProviderLimit
		return aggregator.AggregateProviders(ctx, req)
	}, &response.Providers)
	wg.Wait()

	response.DurationMs = time.Since(started).Milliseconds()
	writeJSON(w, http.StatusOK, response)
}
