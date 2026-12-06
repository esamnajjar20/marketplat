package recommendations

import (
	"context"
	"database/sql"
	"fmt"
	"strings"
	"time"
)

// Store and service-provider rails (recommendations.service.ts's
// getStoreRecommendations / getServiceProviderRecommendations and their
// findRanked repositories). Unlike the category-weighted entities these
// rank by deterministic composite scores — the formulas, weights and
// tie-breaks below mirror recommendations.repository.ts's PR5A block
// exactly.

const (
	StoreFreshnessWeightWithGeo = 0.45
	StoreDistanceWeight         = 0.4
	StorePlanWeightWithGeo      = 0.15
	StoreFreshnessWeightNoGeo   = 0.75
	StorePlanWeightNoGeo        = 0.25
	StoreDistanceScoreDecayKm   = 10.0
	// Store/provider interest profiles use the top 12 category scores.
	interestCategoryTake = 12
)

// StoreRankingParams mirrors StoreRankingParams in the TS repository.
type StoreRankingParams struct {
	ExcludeIDs          []string
	City                string
	InterestCategoryIDs []string
	Lat                 *float64
	Lng                 *float64
	Limit               int
}

// TopCategoryIDs returns the leading category IDs of an aggregated
// interest profile (already sorted score DESC, id ASC).
func TopCategoryIDs(scores []CategoryScore, take int) []string {
	if len(scores) > take {
		scores = scores[:take]
	}
	out := make([]string, len(scores))
	for i, s := range scores {
		out[i] = s.CategoryID
	}
	return out
}

// AggregateStores mirrors getStoreRecommendations: exclude owned/followed/
// favorited stores (last-resort backfill restores them), boost by the
// caller's product interest profile, rank by the composite store score.
func (a *Aggregator) AggregateStores(ctx context.Context, req Request) (*Response, error) {
	started := time.Now()
	stageMs := map[string]int64{}
	stage := func(name string, fn func()) {
		t := time.Now()
		fn()
		stageMs[name] = time.Since(t).Milliseconds()
	}

	limit := req.Limit
	if limit <= 0 {
		limit = DefaultLimit
	}
	userID := strings.TrimSpace(req.UserID)

	hardExclude := map[string]bool{}
	softExclude := map[string]bool{}
	if req.ExcludeStoreID != "" {
		hardExclude[req.ExcludeStoreID] = true
	}
	city := strings.TrimSpace(req.City)
	interestCategoryIDs := []string{}

	if city == "" && userID != "" {
		stage("userCity", func() {
			var c sql.NullString
			err := a.DB.QueryRowContext(ctx, `SELECT u."city" FROM "users" u WHERE u."id" = $1`, userID).Scan(&c)
			if err == nil && c.Valid {
				city = strings.TrimSpace(c.String)
			}
			if err != nil && err != sql.ErrNoRows {
				a.log().Error("recommendations: user city lookup failed", "entity", "STORE", "error", err)
			}
		})
	}

	if userID != "" {
		stage("signals", func() {
			if rows, err := a.storeFollowedIDs(ctx, userID); err == nil {
				for _, id := range rows {
					softExclude[id] = true
				}
			} else {
				a.log().Error("recommendations: store signals failed", "error", err)
				return
			}
			if rows, err := a.storeFavoritedIDs(ctx, userID); err == nil {
				for _, id := range rows {
					softExclude[id] = true
				}
			} else {
				a.log().Error("recommendations: store signals failed", "error", err)
				return
			}
			var own sql.NullString
			err := a.DB.QueryRowContext(ctx, `SELECT sd."id" FROM "store_details" sd
				JOIN "seller_profiles" sp ON sp."id" = sd."sellerProfileId"
				WHERE sp."userId" = $1 LIMIT 1`, userID).Scan(&own)
			if err != nil && err != sql.ErrNoRows {
				a.log().Error("recommendations: own store lookup failed", "error", err)
				return
			}
			if own.Valid {
				softExclude[own.String] = true
			}
			interests, err := a.categorySignals(ctx, entityConfigs[EntityProduct], userID)
			if err != nil {
				a.log().Error("recommendations: store interest profile failed", "error", err)
				return
			}
			interestCategoryIDs = TopCategoryIDs(AggregateSignals(interests, time.Now().UnixMilli()), interestCategoryTake)
		})
	}

	excludeList := func(extra ...string) []string {
		out := []string{}
		for id := range hardExclude {
			out = append(out, id)
		}
		for id := range softExclude {
			out = append(out, id)
		}
		return append(out, extra...)
	}

	var lat, lng *float64
	if req.Lat != nil && req.Lng != nil {
		lat, lng = req.Lat, req.Lng
	}

	ranked := []string{}
	stage("ranked", func() {
		ids, err := a.findRankedStores(ctx, StoreRankingParams{
			ExcludeIDs:          excludeList(),
			City:                city,
			InterestCategoryIDs: interestCategoryIDs,
			Lat:                 lat,
			Lng:                 lng,
			Limit:               limit,
		})
		if err != nil {
			a.log().Error("recommendations: store ranking failed", "error", err)
			return
		}
		ranked = ids
	})

	if len(ranked) < limit && len(softExclude) > 0 {
		stage("lastResort", func() {
			hard := []string{}
			for id := range hardExclude {
				hard = append(hard, id)
			}
			ids, err := a.findRankedStores(ctx, StoreRankingParams{
				ExcludeIDs:          append(hard, ranked...),
				City:                city,
				InterestCategoryIDs: interestCategoryIDs,
				Lat:                 lat,
				Lng:                 lng,
				Limit:               limit - len(ranked),
			})
			if err != nil {
				a.log().Error("recommendations: store last-resort backfill failed", "error", err)
				return
			}
			ranked = append(ranked, ids...)
		})
	}

	return &Response{
		IDs:          ranked,
		StageMs:      stageMs,
		DurationMs:   time.Since(started).Milliseconds(),
		CityResolved: city,
		SignalCount:  len(interestCategoryIDs),
	}, nil
}

func (a *Aggregator) storeFollowedIDs(ctx context.Context, userID string) ([]string, error) {
	rows, err := a.DB.QueryContext(ctx,
		`SELECT sf."storeId" FROM "store_followers" sf WHERE sf."userId" = $1`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanIDs(rows)
}

func (a *Aggregator) storeFavoritedIDs(ctx context.Context, userID string) ([]string, error) {
	rows, err := a.DB.QueryContext(ctx,
		`SELECT f."entityId" FROM "favorites" f WHERE f."userId" = $1 AND f."entityType" = 'STORE'`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanIDs(rows)
}

// findRankedStores mirrors storeRecommendationsRepository.findRanked:
// one grouped query over ACTIVE stores ranked by the bounded composite
// score (freshness/distance/plan + city/interest boosts).
func (a *Aggregator) findRankedStores(ctx context.Context, params StoreRankingParams) ([]string, error) {
	if params.Limit <= 0 {
		return nil, nil
	}
	args := []any{stringArray(params.ExcludeIDs), params.Limit}
	freshness := `(1.0 / (1.0 + (EXTRACT(EPOCH FROM (NOW() - GREATEST(sd."updatedAt", COALESCE(MAX(p."createdAt"), sd."updatedAt")))) / 86400.0) / 30::float))`
	planScore := `(CASE WHEN sd."plan" = 'FEATURED'::"StorePlan" THEN 1.0 ELSE 0.0 END)`
	cityBoost := `0.0`
	if strings.TrimSpace(params.City) != "" {
		args = append(args, strings.TrimSpace(params.City))
		cityBoost = fmt.Sprintf(`(CASE WHEN sd."city" = $%d THEN 2.0 ELSE 0.0 END)`, len(args))
	}
	interestBoost := `0.0`
	if len(params.InterestCategoryIDs) > 0 {
		args = append(args, stringArray(params.InterestCategoryIDs))
		interestBoost = fmt.Sprintf(`(CASE WHEN BOOL_OR(p."categoryId" = ANY($%d::text[])) THEN 1.5 ELSE 0.0 END)`, len(args))
	}
	noGeoScore := fmt.Sprintf(`((%s) * %v::float + (%s) * %v::float + %s + %s)`,
		freshness, StoreFreshnessWeightNoGeo, planScore, StorePlanWeightNoGeo, cityBoost, interestBoost)
	composite := noGeoScore
	if params.Lat != nil && params.Lng != nil {
		args = append(args, *params.Lat, *params.Lng)
		latParam := fmt.Sprintf("$%d", len(args)-1)
		lngParam := fmt.Sprintf("$%d", len(args))
		distance := fmt.Sprintf(`6371 * acos(LEAST(1, GREATEST(-1,
			cos(radians(%s)) * cos(radians(sd."latitude")) *
			cos(radians(sd."longitude") - radians(%s)) +
			sin(radians(%s)) * sin(radians(sd."latitude")))))`, latParam, lngParam, latParam)
		distanceScore := fmt.Sprintf(`(1.0 / (1.0 + (%s) / %v::float))`, distance, StoreDistanceScoreDecayKm)
		composite = fmt.Sprintf(`(CASE WHEN (sd."latitude" IS NOT NULL AND sd."longitude" IS NOT NULL) THEN
			(%s) * %v::float + (%s) * %v::float + (%s) * %v::float + %s + %s
		ELSE %s END)`,
			freshness, StoreFreshnessWeightWithGeo, distanceScore, StoreDistanceWeight,
			planScore, StorePlanWeightWithGeo, cityBoost, interestBoost, noGeoScore)
	}
	rows, err := a.DB.QueryContext(ctx, fmt.Sprintf(`
		SELECT sd."id"
		FROM "store_details" sd
		JOIN "seller_profiles" sp ON sp."id" = sd."sellerProfileId"
		LEFT JOIN "products" p ON p."storeId" = sd."id" AND p."status" = 'ACTIVE'::"ProductStatus"
		WHERE sd."status" = 'ACTIVE'::"StoreStatus"
			AND sp."suspended" = false
			AND EXISTS (SELECT 1 FROM "users" owner WHERE owner."id" = sp."userId" AND owner."isActive" = true)
			AND sd."id" <> ALL($1::text[])
		GROUP BY sd."id"
		ORDER BY (%s) DESC, sd."createdAt" DESC, sd."id" ASC
		LIMIT $2`, composite), args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanIDs(rows)
}

// AggregateProviders mirrors getServiceProviderRecommendations: rank by
// city + service-interest boosts, then recency/completedRequests, with a
// general backfill when the city pass comes up short.
func (a *Aggregator) AggregateProviders(ctx context.Context, req Request) (*Response, error) {
	started := time.Now()
	stageMs := map[string]int64{}
	stage := func(name string, fn func()) {
		t := time.Now()
		fn()
		stageMs[name] = time.Since(t).Milliseconds()
	}

	limit := req.Limit
	if limit <= 0 {
		limit = DefaultLimit
	}
	userID := strings.TrimSpace(req.UserID)
	city := strings.TrimSpace(req.City)
	interestCategoryIDs := []string{}

	if city == "" && userID != "" {
		stage("userCity", func() {
			var c sql.NullString
			err := a.DB.QueryRowContext(ctx, `SELECT u."city" FROM "users" u WHERE u."id" = $1`, userID).Scan(&c)
			if err == nil && c.Valid {
				city = strings.TrimSpace(c.String)
			}
			if err != nil && err != sql.ErrNoRows {
				a.log().Error("recommendations: user city lookup failed", "entity", "PROVIDER", "error", err)
			}
		})
	}

	if userID != "" {
		stage("signals", func() {
			interests, err := a.categorySignals(ctx, entityConfigs[EntityService], userID)
			if err != nil {
				a.log().Error("recommendations: provider interest profile failed", "error", err)
				return
			}
			interestCategoryIDs = TopCategoryIDs(AggregateSignals(interests, time.Now().UnixMilli()), interestCategoryTake)
		})
	}

	ranked := []string{}
	stage("rankedCity", func() {
		ids, err := a.findRankedProviders(ctx, city, interestCategoryIDs, limit)
		if err != nil {
			a.log().Error("recommendations: provider ranking failed", "error", err)
			return
		}
		ranked = ids
	})

	if city != "" && len(ranked) < limit {
		stage("rankedAll", func() {
			ids, err := a.findRankedProviders(ctx, "", interestCategoryIDs, limit-len(ranked))
			if err != nil {
				a.log().Error("recommendations: provider general backfill failed", "error", err)
				return
			}
			seen := map[string]bool{}
			for _, id := range ranked {
				seen[id] = true
			}
			for _, id := range ids {
				if !seen[id] {
					ranked = append(ranked, id)
				}
			}
		})
	}

	return &Response{
		IDs:          ranked,
		StageMs:      stageMs,
		DurationMs:   time.Since(started).Milliseconds(),
		CityResolved: city,
		SignalCount:  len(interestCategoryIDs),
	}, nil
}

// findRankedProviders mirrors serviceProviderRecommendationsRepository.
// findRanked: availability + active-seller filter, then city boost, then
// interest boost, then most-recent ACTIVE listing, completedRequests, id.
func (a *Aggregator) findRankedProviders(ctx context.Context, city string, interestCategoryIDs []string, limit int) ([]string, error) {
	if limit <= 0 {
		return nil, nil
	}
	args := []any{limit}
	cityScore := `0.0::float`
	if strings.TrimSpace(city) != "" {
		args = append(args, strings.TrimSpace(city))
		cityScore = fmt.Sprintf(`CASE WHEN $%d = ANY(spd."serviceAreaCities") THEN 2.0 ELSE 0.0 END`, len(args))
	}
	interestScore := `0.0::float`
	if len(interestCategoryIDs) > 0 {
		args = append(args, stringArray(interestCategoryIDs))
		interestScore = fmt.Sprintf(`CASE WHEN EXISTS (
			SELECT 1 FROM "service_listings" isl
			WHERE isl."providerId" = spd."id"
				AND isl."status" = 'ACTIVE'::"ServiceListingStatus"
				AND isl."categoryId" = ANY($%d::text[])
		) THEN 1.5 ELSE 0.0 END`, len(args))
	}
	rows, err := a.DB.QueryContext(ctx, fmt.Sprintf(`
		SELECT spd."id"
		FROM "service_provider_details" spd
		JOIN "seller_profiles" sp ON sp."id" = spd."sellerProfileId"
		WHERE spd."availabilityStatus" != 'UNAVAILABLE'::"ServiceAvailability"
			AND sp."suspended" = false
			AND EXISTS (SELECT 1 FROM "users" owner WHERE owner."id" = sp."userId" AND owner."isActive" = true)
		ORDER BY (%s) DESC, (%s) DESC,
			COALESCE((SELECT MAX(sl."createdAt") FROM "service_listings" sl
				WHERE sl."providerId" = spd."id" AND sl."status" = 'ACTIVE'::"ServiceListingStatus"), spd."createdAt") DESC,
			spd."completedRequestsCount" DESC, spd."id" ASC
		LIMIT $1`, cityScore, interestScore), args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanIDs(rows)
}
