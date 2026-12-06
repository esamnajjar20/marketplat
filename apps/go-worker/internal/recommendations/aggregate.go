// Package recommendations reimplements the Express
// recommendations.service.ts rails (GET /recommendations: AD, PRODUCT and
// SERVICE_LISTING) in Go. Item 12 of the migration plan: first shipped as
// a shadow (Express keeps serving; this handler's IDs are compared in
// logs), then cut over behind GO_WORKER_RECOMMENDATIONS_ENABLED. Every
// constant, weight, decay bucket, pool size and ranking rule below mirrors
// apps/api/src/modules/discovery/recommendations/recommendations.repository.ts
// and recommendations.service.ts exactly — change them together or not at all.
package recommendations

import (
	"context"
	"database/sql"
	"fmt"
	"log/slog"
	"sort"
	"strings"
	"time"
)

const (
	DefaultLimit      = 8
	DetailCoViewShare = 0.3

	// Behavior signal weights (BEHAVIOR_SIGNAL_WEIGHTS).
	WeightView           = 1.0
	WeightCreated        = 2.0
	WeightCategoryBrowse = 3.0
	WeightSearch         = 4.0
	WeightFavorite       = 6.0
	WeightContact        = 8.0
	// Reference-item category weight in detail-page mode
	// (recommendations.service.ts pushes score 6).
	WeightReference = 6.0

	ViewSignalLookbackDays = 30
	CategorySignalTake     = 200
	FavoriteSignalTake     = 200
	CreatedSignalTake      = 50
	ViewedSignalTake       = 200
	ExclusionLimit         = 500

	TrendingPoolSize      = 60
	TrendingViewsNormK    = 10.0
	TrendingRecencyDays   = 30.0
	TrendingViewsWeight   = 0.7
	TrendingRecencyWeight = 0.3
	TrendingCityBoost     = 0.1
	WeightedCityBoost     = 2.0
	FollowedStoreBoost    = 1.5

	CoViewMaxIDs    = 24
	CoViewFreshness = 30 * time.Minute
)

// Entity identifies one recommendation rail.
type Entity string

const (
	EntityAd      Entity = "AD"
	EntityProduct Entity = "PRODUCT"
	EntityService Entity = "SERVICE_LISTING"
)

// DetailCoViewLimit mirrors recommendations.service.ts's detailCoViewLimit.
func DetailCoViewLimit(limit int) int {
	n := int(float64(limit) * DetailCoViewShare)
	if n < 1 {
		return 1
	}
	return n
}

// SignalRow is one behavioral signal before decay and aggregation.
type SignalRow struct {
	CategoryID   string // empty means "no category"; skipped
	SignalWeight float64
	CreatedAt    time.Time
	ApplyDecay   bool // false for created/favorite signals
}

// behaviorDecay mirrors BEHAVIOR_DECAY: (3d,1) (7d,.85) (14d,.65) (30d,.4), else 0.
func behaviorDecay(createdAt time.Time, nowMs int64) float64 {
	ageDays := float64(nowMs-createdAt.UnixMilli()) / (24 * 60 * 60 * 1000)
	switch {
	case ageDays <= 3:
		return 1
	case ageDays <= 7:
		return 0.85
	case ageDays <= 14:
		return 0.65
	case ageDays <= 30:
		return 0.4
	default:
		return 0
	}
}

// CategoryScore is one aggregated category weight.
type CategoryScore struct {
	CategoryID string
	Score      float64
}

// AggregateSignals mirrors aggregateCategorySignals: decayed weight sum per
// category, sorted score DESC then categoryId ASC.
func AggregateSignals(rows []SignalRow, nowMs int64) []CategoryScore {
	scores := map[string]float64{}
	for _, row := range rows {
		if row.CategoryID == "" {
			continue
		}
		decay := 1.0
		if row.ApplyDecay {
			decay = behaviorDecay(row.CreatedAt, nowMs)
		}
		if decay <= 0 {
			continue
		}
		scores[row.CategoryID] += row.SignalWeight * decay
	}
	out := make([]CategoryScore, 0, len(scores))
	for id, score := range scores {
		out = append(out, CategoryScore{CategoryID: id, Score: score})
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Score != out[j].Score {
			return out[i].Score > out[j].Score
		}
		return out[i].CategoryID < out[j].CategoryID
	})
	return out
}

// TrendingCandidate carries the fields rankTrendingCandidates needs. City
// holds the candidate's own city for AD/PRODUCT; for SERVICE_LISTING the
// scanner pre-resolves the array membership and stores the requested city
// here when the provider's serviceAreaCities contains it (so the same
// equality check in RankTrending serves all three entities).
type TrendingCandidate struct {
	ID         string
	Views      int
	CreatedAt  time.Time
	IsPinned   bool
	IsFeatured bool
	City       string
}

func trendingCompositeScore(c TrendingCandidate, nowMs int64) float64 {
	viewsScore := float64(c.Views) / (float64(c.Views) + TrendingViewsNormK)
	ageDays := float64(nowMs-c.CreatedAt.UnixMilli()) / (24 * 60 * 60 * 1000)
	recencyScore := 1 / (1 + ageDays/TrendingRecencyDays)
	return viewsScore*TrendingViewsWeight + recencyScore*TrendingRecencyWeight
}

// RankTrending mirrors rankTrendingCandidates: dedupe by id (first
// occurrence wins), optional pinned/featured tiers (AD only), composite
// score DESC (with +0.1 city boost), createdAt DESC, id ASC.
func RankTrending(pools [][]TrendingCandidate, limit int, city string, tiers bool) []TrendingCandidate {
	byID := map[string]TrendingCandidate{}
	order := []string{}
	for _, pool := range pools {
		for _, item := range pool {
			if _, seen := byID[item.ID]; !seen {
				byID[item.ID] = item
				order = append(order, item.ID)
			}
		}
	}
	items := make([]TrendingCandidate, 0, len(order))
	for _, id := range order {
		items = append(items, byID[id])
	}
	nowMs := time.Now().UnixMilli()
	cityScore := func(c TrendingCandidate) float64 {
		if city != "" && c.City == city {
			return TrendingCityBoost
		}
		return 0
	}
	sort.SliceStable(items, func(i, j int) bool {
		a, b := items[i], items[j]
		if tiers {
			if a.IsPinned != b.IsPinned {
				return a.IsPinned
			}
			if a.IsFeatured != b.IsFeatured {
				return a.IsFeatured
			}
		}
		diff := trendingCompositeScore(b, nowMs) + cityScore(b) - trendingCompositeScore(a, nowMs) - cityScore(a)
		if diff != 0 {
			return diff < 0
		}
		if !a.CreatedAt.Equal(b.CreatedAt) {
			return a.CreatedAt.After(b.CreatedAt)
		}
		return a.ID < b.ID
	})
	if len(items) > limit {
		items = items[:limit]
	}
	return items
}

// Request is the shadow/cutover input for one rail. Mirrors the effective
// inputs of the corresponding recommendations.service.ts method; the Type
// picks the rail (empty defaults to AD, same as the Express endpoint).
type Request struct {
	Type                    string   `json:"type"`
	Limit                   int      `json:"limit"`
	City                    string   `json:"city"`
	UserID                  string   `json:"userId"`
	ExcludeAdID             string   `json:"excludeAdId"`
	ExcludeProductID        string   `json:"excludeProductId"`
	ExcludeServiceListingID string   `json:"excludeServiceListingId"`
	ExcludeStoreID          string   `json:"excludeStoreId"`
	ServiceTypeID           string   `json:"serviceTypeId"`
	Lat                     *float64 `json:"lat"`
	Lng                     *float64 `json:"lng"`
}

// Response is the shadow comparison payload. Full row serialization for
// the cutover lands with item 12 PR B; the shadow compares ordered IDs.
type Response struct {
	IDs          []string         `json:"ids"`
	StageMs      map[string]int64 `json:"stageMs"`
	DurationMs   int64            `json:"durationMs"`
	CityResolved string           `json:"cityResolved,omitempty"`
	SignalCount  int              `json:"signalCount"`
}

// Aggregator runs rail aggregations against Postgres.
type Aggregator struct {
	DB            *sql.DB
	CoViewEnabled bool
	Logger        *slog.Logger
}

func (a *Aggregator) log() *slog.Logger {
	if a.Logger != nil {
		return a.Logger
	}
	return slog.Default()
}

// entityConfig holds the per-entity SQL shapes. Mirrors the three
// repositories' own comments about their join chains and filters.
type entityConfig struct {
	table             string // ads / products / service_listings
	alias             string // a / p / sl
	statusEnum        string // AdStatus / ProductStatus / ServiceListingStatus
	viewEvent         string // AD_VIEW / PRODUCT_VIEW / SERVICE_VIEW
	viewMetadataKey   string // adId / productId / serviceListingId
	contactEvent      string // CONTACT_CLICK for AD only (else empty)
	createdActivity   string // AD_CREATED / PRODUCT_CREATED / SERVICE_CREATED
	createdEntityType string // AD / PRODUCT / SERVICE_LISTING
	// visibilityFrom is the FROM/JOIN tail after the base table;
	// visibilityWhere the shared filter (see the SEC-FIX comments in the
	// TS originals).
	visibilityFrom  string
	visibilityWhere string
	// weightedOrderExtra is appended to the weighted ORDER BY (AD's
	// isFeatured tier).
	weightedOrderExtra string
	// weightedCityBoost renders the +2 city CASE for the weighted query
	// at the given placeholder (e.g. $5).
	weightedCityBoost func(param string) string
	followedStore     bool // PRODUCT: +1.5 boost for followed stores
	tiers             bool // AD: isPinned/isFeatured trending tiers
	// candidateCity selects the trending candidate's city expression.
	candidateCity  string
	cityIsArray    bool // SERVICE_LISTING: serviceAreaCities is text[]
	hasServiceType bool // SERVICE_LISTING: optional serviceTypeId filter
}

var entityConfigs = map[Entity]entityConfig{
	EntityAd: {
		table:             "ads",
		alias:             "a",
		statusEnum:        "AdStatus",
		viewEvent:         "AD_VIEW",
		viewMetadataKey:   "adId",
		contactEvent:      "CONTACT_CLICK",
		createdActivity:   "AD_CREATED",
		createdEntityType: "AD",
		visibilityFrom:    `"ads" a JOIN "seller_profiles" sp ON sp."id" = a."sellerProfileId"`,
		visibilityWhere: `
	a."status" = 'ACTIVE'::"AdStatus" AND a."flaggedForReview" = false
	AND sp."suspended" = false
	AND EXISTS (SELECT 1 FROM "users" owner WHERE owner."id" = sp."userId" AND owner."isActive" = true)
	AND EXISTS (SELECT 1 FROM "users" author WHERE author."id" = a."userId" AND author."isActive" = true)
	AND (a."storeId" IS NULL OR EXISTS (
		SELECT 1 FROM "store_details" sd
		JOIN "seller_profiles" store_seller ON store_seller."id" = sd."sellerProfileId"
		JOIN "users" store_owner ON store_owner."id" = store_seller."userId"
		WHERE sd."id" = a."storeId" AND sd."status" = 'ACTIVE'::"StoreStatus"
			AND store_seller."suspended" = false AND store_owner."isActive" = true
	))`,
		weightedOrderExtra: `, a."isFeatured" DESC`,
		weightedCityBoost: func(param string) string {
			return `CASE WHEN a."city" = ` + param + ` THEN 2::float8 ELSE 0::float8 END`
		},
		tiers:         true,
		candidateCity: `COALESCE(a."city", '')`,
	},
	EntityProduct: {
		table:             "products",
		alias:             "p",
		statusEnum:        "ProductStatus",
		viewEvent:         "PRODUCT_VIEW",
		viewMetadataKey:   "productId",
		createdActivity:   "PRODUCT_CREATED",
		createdEntityType: "PRODUCT",
		visibilityFrom: `"products" p
	JOIN "store_details" sd ON sd."id" = p."storeId"
	JOIN "seller_profiles" sp ON sp."id" = sd."sellerProfileId"`,
		visibilityWhere: `
	p."status" = 'ACTIVE'::"ProductStatus"
	AND sd."status" = 'ACTIVE'::"StoreStatus"
	AND sp."suspended" = false
	AND EXISTS (SELECT 1 FROM "users" owner WHERE owner."id" = sp."userId" AND owner."isActive" = true)`,
		weightedCityBoost: func(param string) string {
			return `CASE WHEN sd."city" = ` + param + ` THEN 2::float8 ELSE 0::float8 END`
		},
		followedStore: true,
		candidateCity: `COALESCE(sd."city", '')`,
	},
	EntityService: {
		table:             "service_listings",
		alias:             "sl",
		statusEnum:        "ServiceListingStatus",
		viewEvent:         "SERVICE_VIEW",
		viewMetadataKey:   "serviceListingId",
		createdActivity:   "SERVICE_CREATED",
		createdEntityType: "SERVICE_LISTING",
		visibilityFrom: `"service_listings" sl
	JOIN "service_provider_details" spd ON spd."id" = sl."providerId"
	JOIN "seller_profiles" sp ON sp."id" = spd."sellerProfileId"`,
		visibilityWhere: `
	sl."status" = 'ACTIVE'::"ServiceListingStatus"
	AND sp."suspended" = false
	AND EXISTS (SELECT 1 FROM "users" owner WHERE owner."id" = sp."userId" AND owner."isActive" = true)`,
		weightedCityBoost: func(param string) string {
			return `CASE WHEN ` + param + ` = ANY(spd."serviceAreaCities") THEN 2::float8 ELSE 0::float8 END`
		},
		candidateCity:  `spd."serviceAreaCities"::text`,
		cityIsArray:    true,
		hasServiceType: true,
	},
}

// Aggregate recomputes one rail and returns its ordered ID list. Signal
// failures degrade exactly like the Express originals: log and continue
// with the signals gathered so far.
func (a *Aggregator) Aggregate(ctx context.Context, entity Entity, req Request) (*Response, error) {
	cfg, ok := entityConfigs[entity]
	if !ok {
		return nil, fmt.Errorf("unknown entity %q", entity)
	}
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

	// The reference item for detail-page mode.
	referenceID := req.ExcludeAdID
	if entity == EntityProduct {
		referenceID = req.ExcludeProductID
	} else if entity == EntityService {
		referenceID = req.ExcludeServiceListingID
	}
	serviceTypeID := strings.TrimSpace(req.ServiceTypeID)

	hardExclude := map[string]bool{}
	softExclude := map[string]bool{}
	interests := []SignalRow{}
	followedStoreIDs := []string{}

	city := strings.TrimSpace(req.City)

	if referenceID != "" {
		hardExclude[referenceID] = true
		stage("reference", func() {
			var cat sql.NullString
			err := a.DB.QueryRowContext(ctx, fmt.Sprintf(
				`SELECT t."categoryId" FROM "%s" t WHERE t."id" = $1 AND t."status" <> 'DELETED'::"%s"`,
				cfg.table, cfg.statusEnum), referenceID).Scan(&cat)
			if err == nil && cat.Valid && cat.String != "" {
				interests = append(interests, SignalRow{
					CategoryID: cat.String, SignalWeight: WeightReference,
					CreatedAt: time.Now(), ApplyDecay: false,
				})
			}
			if err != nil && err != sql.ErrNoRows {
				a.log().Warn("recommendations: reference lookup failed", "entity", entity, "error", err)
			}
		})
	}

	if city == "" && userID != "" {
		stage("userCity", func() {
			var c sql.NullString
			err := a.DB.QueryRowContext(ctx, `SELECT u."city" FROM "users" u WHERE u."id" = $1`, userID).Scan(&c)
			if err == nil && c.Valid {
				city = strings.TrimSpace(c.String)
			}
			if err != nil && err != sql.ErrNoRows {
				a.log().Error("recommendations: user city lookup failed", "entity", entity, "error", err)
			}
		})
	}

	if userID != "" {
		stage("signals", func() {
			rows, err := a.categorySignals(ctx, cfg, userID)
			if err != nil {
				a.log().Error("recommendations: gather signals failed", "entity", entity, "error", err)
				return
			}
			interests = append(interests, rows...)
		})
		stage("exclusions", func() {
			owned, favorited, err := a.excludedIDs(ctx, cfg, userID)
			if err != nil {
				a.log().Error("recommendations: exclusions failed", "entity", entity, "error", err)
				return
			}
			for _, id := range owned {
				softExclude[id] = true
			}
			for _, id := range favorited {
				softExclude[id] = true
			}
		})
		if cfg.followedStore {
			stage("followedStores", func() {
				ids, err := a.followedStoreIDs(ctx, userID)
				if err != nil {
					a.log().Error("recommendations: followed stores failed", "error", err)
					return
				}
				followedStoreIDs = ids
			})
		}
	}

	weights := AggregateSignals(interests, time.Now().UnixMilli())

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

	personalized := []string{}
	if referenceID != "" && a.CoViewEnabled {
		stage("coView", func() {
			ids, err := a.findCoViewedIDs(ctx, string(entity), referenceID, DetailCoViewLimit(limit))
			if err != nil {
				a.log().Warn("recommendations: co-view projection unavailable; category fallback", "entity", entity, "error", err)
				return
			}
			excluded := map[string]bool{}
			for _, id := range excludeList() {
				excluded[id] = true
			}
			visible, err := a.filterVisibleIDs(ctx, cfg, ids, excluded, serviceTypeID)
			if err != nil {
				a.log().Warn("recommendations: co-view visibility filter failed", "entity", entity, "error", err)
				return
			}
			personalized = visible
		})
	}

	if len(weights) > 0 && len(personalized) < limit {
		stage("weightedCity", func() {
			ids, err := a.findByWeightedCategories(ctx, cfg, weights, excludeList(personalized...), limit-len(personalized), city, followedStoreIDs, serviceTypeID)
			if err != nil {
				a.log().Error("recommendations: weighted category fetch failed", "entity", entity, "error", err)
				return
			}
			personalized = append(personalized, ids...)
		})
		if city != "" && len(personalized) < limit {
			stage("weightedAll", func() {
				ids, err := a.findByWeightedCategories(ctx, cfg, weights, excludeList(personalized...), limit-len(personalized), "", followedStoreIDs, serviceTypeID)
				if err != nil {
					a.log().Error("recommendations: weighted category fetch failed", "entity", entity, "error", err)
					return
				}
				personalized = append(personalized, ids...)
			})
		}
	}

	ranked := personalized
	if len(ranked) < limit {
		if city != "" {
			stage("trendingCity", func() {
				ids, err := a.findTrending(ctx, cfg, excludeList(ranked...), limit-len(ranked), city, serviceTypeID)
				if err != nil {
					a.log().Error("recommendations: city trending failed", "entity", entity, "error", err)
					return
				}
				ranked = append(ranked, ids...)
			})
		}
		if len(ranked) < limit {
			stage("trendingAll", func() {
				ids, err := a.findTrending(ctx, cfg, excludeList(ranked...), limit-len(ranked), "", serviceTypeID)
				if err != nil {
					a.log().Error("recommendations: trending failed", "entity", entity, "error", err)
					return
				}
				ranked = append(ranked, ids...)
			})
		}
	}

	if len(ranked) < limit && len(softExclude) > 0 {
		// Last resort: allow owned/favorited back in (never the reference item).
		stage("lastResort", func() {
			hard := []string{}
			for id := range hardExclude {
				hard = append(hard, id)
			}
			ids, err := a.findTrending(ctx, cfg, append(hard, ranked...), limit-len(ranked), "", serviceTypeID)
			if err != nil {
				a.log().Error("recommendations: last-resort backfill failed", "entity", entity, "error", err)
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
		SignalCount:  len(weights),
	}, nil
}

// categorySignals mirrors getAdCategoryInterest / getProductCategoryInterest
// / getServiceCategoryInterest: view + search/browse (+ contact for AD)
// events decayed, created and favorite signals undecayed.
func (a *Aggregator) categorySignals(ctx context.Context, cfg entityConfig, userID string) ([]SignalRow, error) {
	since := time.Now().Add(-ViewSignalLookbackDays * 24 * time.Hour)
	out := []SignalRow{}

	contactUnion := ""
	args := []any{userID, WeightView, since, WeightSearch, WeightCategoryBrowse}
	if cfg.contactEvent != "" {
		contactUnion = fmt.Sprintf(`
		UNION ALL

		SELECT
			t."categoryId" AS "categoryId",
			$6::float8 AS "signalWeight",
			e."createdAt" AS "createdAt"
		FROM "analytics_events" e
		JOIN "%s" t ON t."id" = e.metadata->>'%s'
		WHERE e."userId" = $1
			AND e."event" = '%s'::"AnalyticsEventType"
			AND e."createdAt" >= $3
			AND e.metadata->>'%s' IS NOT NULL
			AND t."categoryId" IS NOT NULL`, cfg.table, cfg.viewMetadataKey, cfg.contactEvent, cfg.viewMetadataKey)
		args = append(args, WeightContact)
	}

	eventRows, err := a.DB.QueryContext(ctx, fmt.Sprintf(`
		SELECT
			t."categoryId" AS "categoryId",
			$2::float8 AS "signalWeight",
			e."createdAt" AS "createdAt"
		FROM "analytics_events" e
		JOIN "%s" t ON t."id" = e.metadata->>'%s'
		WHERE e."userId" = $1
			AND e."event" = '%s'::"AnalyticsEventType"
			AND e."createdAt" >= $3
			AND t."categoryId" IS NOT NULL

		UNION ALL

		SELECT
			e.metadata->>'categoryId' AS "categoryId",
			CASE
				WHEN e."event" = 'SEARCH'::"AnalyticsEventType"
					THEN $4::float8
				ELSE $5::float8
			END AS "signalWeight",
			e."createdAt" AS "createdAt"
		FROM "analytics_events" e
		WHERE e."userId" = $1
			AND e."event" IN ('SEARCH'::"AnalyticsEventType", 'CATEGORY_BROWSE'::"AnalyticsEventType")
			AND e."createdAt" >= $3
			AND e.metadata->>'categoryId' IS NOT NULL
		%s

		ORDER BY "createdAt" DESC
		LIMIT %d`, cfg.table, cfg.viewMetadataKey, cfg.viewEvent, contactUnion, CategorySignalTake), args...)
	if err != nil {
		return nil, err
	}
	defer eventRows.Close()
	for eventRows.Next() {
		var cat sql.NullString
		var w float64
		var createdAt time.Time
		if err := eventRows.Scan(&cat, &w, &createdAt); err != nil {
			return nil, err
		}
		row := SignalRow{SignalWeight: w, CreatedAt: createdAt, ApplyDecay: true}
		if cat.Valid {
			row.CategoryID = cat.String
		}
		out = append(out, row)
	}
	if err := eventRows.Err(); err != nil {
		return nil, err
	}

	undecayed := []struct {
		query  string
		weight float64
		limit  int
	}{
		{fmt.Sprintf(`SELECT t."categoryId", $2::float8, ua."createdAt"
			FROM "user_activities" ua
			JOIN "%s" t ON t."id" = ua."entityId"
			WHERE ua."userId" = $1
				AND ua."type" = '%s'::"UserActivityType"
				AND ua."entityType" = '%s'::"ActivityEntityType"
				AND ua."entityId" IS NOT NULL
				AND t."categoryId" IS NOT NULL
			ORDER BY ua."createdAt" DESC
			LIMIT $3`, cfg.table, cfg.createdActivity, cfg.createdEntityType), WeightCreated, CreatedSignalTake},
		{fmt.Sprintf(`SELECT t."categoryId", $2::float8, f."createdAt"
			FROM "favorites" f
			JOIN "%s" t ON t."id" = f."entityId"
			WHERE f."userId" = $1
				AND f."entityType" = '%s'
				AND t."categoryId" IS NOT NULL
			ORDER BY f."createdAt" DESC
			LIMIT $3`, cfg.table, cfg.favoriteEntity()), WeightFavorite, FavoriteSignalTake},
	}
	for _, q := range undecayed {
		rows, err := a.DB.QueryContext(ctx, q.query, userID, q.weight, q.limit)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var cat sql.NullString
			var w float64
			var createdAt time.Time
			if err := rows.Scan(&cat, &w, &createdAt); err != nil {
				rows.Close()
				return nil, err
			}
			row := SignalRow{SignalWeight: w, CreatedAt: createdAt, ApplyDecay: false}
			if cat.Valid {
				row.CategoryID = cat.String
			}
			out = append(out, row)
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return nil, err
		}
		rows.Close()
	}
	return out, nil
}

func (cfg entityConfig) favoriteEntity() string {
	return cfg.createdEntityType
}

// excludedIDs mirrors excludedAdIds / excludedIds: newest 500 owned items
// plus newest 500 favorites of this entity.
func (a *Aggregator) excludedIDs(ctx context.Context, cfg entityConfig, userID string) (owned, favorited []string, err error) {
	var ownedQuery string
	switch {
	case cfg.table == "ads":
		ownedQuery = `SELECT a."id" FROM "ads" a WHERE a."userId" = $1 ORDER BY a."createdAt" DESC LIMIT $2`
	case cfg.table == "products":
		// A product's owner is the store's seller (Product has no userId).
		ownedQuery = `SELECT p."id" FROM "products" p
			JOIN "store_details" sd ON sd."id" = p."storeId"
			JOIN "seller_profiles" sp ON sp."id" = sd."sellerProfileId"
			WHERE sp."userId" = $1 ORDER BY p."createdAt" DESC LIMIT $2`
	default:
		// A listing's owner is the provider's seller.
		ownedQuery = `SELECT sl."id" FROM "service_listings" sl
			JOIN "service_provider_details" spd ON spd."id" = sl."providerId"
			JOIN "seller_profiles" sp ON sp."id" = spd."sellerProfileId"
			WHERE sp."userId" = $1 ORDER BY sl."createdAt" DESC LIMIT $2`
	}
	ownedRows, err := a.DB.QueryContext(ctx, ownedQuery, userID, ExclusionLimit)
	if err != nil {
		return nil, nil, err
	}
	defer ownedRows.Close()
	for ownedRows.Next() {
		var id string
		if err := ownedRows.Scan(&id); err != nil {
			return nil, nil, err
		}
		owned = append(owned, id)
	}
	if err := ownedRows.Err(); err != nil {
		return nil, nil, err
	}

	favRows, err := a.DB.QueryContext(ctx,
		fmt.Sprintf(`SELECT f."entityId" FROM "favorites" f WHERE f."userId" = $1 AND f."entityType" = '%s' ORDER BY f."createdAt" DESC LIMIT $2`, cfg.favoriteEntity()),
		userID, ExclusionLimit)
	if err != nil {
		return nil, nil, err
	}
	defer favRows.Close()
	for favRows.Next() {
		var id string
		if err := favRows.Scan(&id); err != nil {
			return nil, nil, err
		}
		favorited = append(favorited, id)
	}
	return owned, favorited, favRows.Err()
}

// followedStoreIDs mirrors the product rail's followed-store affinity
// (prisma.storeFollower.findMany).
func (a *Aggregator) followedStoreIDs(ctx context.Context, userID string) ([]string, error) {
	rows, err := a.DB.QueryContext(ctx,
		`SELECT sf."storeId" FROM "store_followers" sf WHERE sf."userId" = $1`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanIDs(rows)
}

// findCoViewedIDs mirrors findCoViewedIds: the affinity projection joined
// to its freshness state, capped at min(CoViewMaxIDs, limit).
func (a *Aggregator) findCoViewedIDs(ctx context.Context, entityType, entityID string, limit int) ([]string, error) {
	if entityID == "" || limit <= 0 {
		return nil, nil
	}
	if limit > CoViewMaxIDs {
		limit = CoViewMaxIDs
	}
	rows, err := a.DB.QueryContext(ctx, `
		SELECT affinity."relatedId"
		FROM "recommendation_item_affinity_mv" affinity
		JOIN "recommendation_affinity_index_state" state
			ON state."singletonId" = 1
		 AND state."refreshedAt" >= NOW() - ($2 || ' minutes')::interval
		 AND state."refreshedAt" <= NOW()
		WHERE affinity."sourceType" = $3
			AND affinity."sourceId" = $1
			AND affinity."relatedType" = $3
		ORDER BY affinity."coViewSessions" DESC,
				 affinity."lastCoViewedAt" DESC,
				 affinity."relatedId" ASC
		LIMIT $4`, entityID, int(CoViewFreshness.Minutes()), entityType, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanIDs(rows)
}

// filterVisibleIDs mirrors the findCoViewed row filters: keep the input
// order, drop excluded and non-visible items.
func (a *Aggregator) filterVisibleIDs(ctx context.Context, cfg entityConfig, ids []string, excluded map[string]bool, serviceTypeID string) ([]string, error) {
	candidates := []string{}
	for _, id := range ids {
		if !excluded[id] {
			candidates = append(candidates, id)
		}
	}
	if len(candidates) == 0 {
		return nil, nil
	}
	args := []any{stringArray(candidates)}
	serviceTypeFilter := ""
	if cfg.hasServiceType && serviceTypeID != "" {
		serviceTypeFilter = fmt.Sprintf(` AND %s."serviceTypeId" = $2`, cfg.alias)
		args = append(args, serviceTypeID)
	}
	rows, err := a.DB.QueryContext(ctx, fmt.Sprintf(`
		SELECT %s."id"
		FROM %s
		WHERE %s."id" = ANY($1::text[]) AND %s%s`,
		cfg.alias, cfg.visibilityFrom, cfg.alias, cfg.visibilityWhere, serviceTypeFilter), args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	visible := map[string]bool{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		visible[id] = true
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	out := []string{}
	for _, id := range candidates {
		if visible[id] {
			out = append(out, id)
		}
	}
	return out, nil
}

// findByWeightedCategories mirrors the weighted-category engine: rank by
// (weight + city boost [+ followed-store boost for products]) DESC, then
// the entity's tie-breakers.
func (a *Aggregator) findByWeightedCategories(ctx context.Context, cfg entityConfig, weights []CategoryScore, excludeIDs []string, limit int, city string, followedStoreIDs []string, serviceTypeID string) ([]string, error) {
	if len(weights) == 0 || limit <= 0 {
		return nil, nil
	}
	catIDs := make([]string, len(weights))
	catWeights := make([]float64, len(weights))
	for i, w := range weights {
		catIDs[i] = w.CategoryID
		catWeights[i] = w.Score
	}
	args := []any{stringArray(catIDs), float64Array(catWeights), stringArray(excludeIDs), limit}
	boosts := "0::float8"
	if strings.TrimSpace(city) != "" {
		args = append(args, strings.TrimSpace(city))
		boosts = cfg.weightedCityBoost(fmt.Sprintf("$%d", len(args)))
	}
	if cfg.followedStore && len(followedStoreIDs) > 0 {
		args = append(args, stringArray(followedStoreIDs))
		boosts += fmt.Sprintf(` + CASE WHEN p."storeId" = ANY($%d::text[]) THEN 1.5::float8 ELSE 0::float8 END`, len(args))
	}
	serviceTypeFilter := ""
	if cfg.hasServiceType && serviceTypeID != "" {
		args = append(args, serviceTypeID)
		serviceTypeFilter = fmt.Sprintf(` AND %s."serviceTypeId" = $%d`, cfg.alias, len(args))
	}
	rows, err := a.DB.QueryContext(ctx, fmt.Sprintf(`
		SELECT %s."id"
		FROM %s
		JOIN (SELECT * FROM unnest($1::text[], $2::float8[])) AS w("categoryId", weight)
			ON w."categoryId" = %s."categoryId"
		WHERE %s
			AND %s."id" <> ALL($3::text[])%s
		ORDER BY (w.weight + %s) DESC%s, %s."createdAt" DESC
		LIMIT $4`,
		cfg.alias, cfg.visibilityFrom, cfg.alias,
		cfg.visibilityWhere, cfg.alias, serviceTypeFilter,
		boosts, cfg.weightedOrderExtra, cfg.alias), args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanIDs(rows)
}

// findTrending mirrors findTrending: two bounded pools (top by views,
// most recent) merged and ranked by the composite score.
func (a *Aggregator) findTrending(ctx context.Context, cfg entityConfig, excludeIDs []string, limit int, city string, serviceTypeID string) ([]string, error) {
	if limit <= 0 {
		return nil, nil
	}
	city = strings.TrimSpace(city)
	serviceTypeFilter := ""
	args := []any{stringArray(excludeIDs), TrendingPoolSize}
	if cfg.hasServiceType && serviceTypeID != "" {
		args = append(args, serviceTypeID)
		serviceTypeFilter = fmt.Sprintf(` AND %s."serviceTypeId" = $3`, cfg.alias)
	}
	pool := func(orderBy string) ([]TrendingCandidate, error) {
		rows, err := a.DB.QueryContext(ctx, fmt.Sprintf(`
			SELECT %s."id", %s."views", %s."createdAt", %s
			FROM %s
			WHERE %s
				AND %s."id" <> ALL($1::text[])%s
			ORDER BY %s
			LIMIT $2`,
			cfg.alias, cfg.alias, cfg.alias,
			candidateExtraColumns(cfg),
			cfg.visibilityFrom, cfg.visibilityWhere, cfg.alias, serviceTypeFilter, orderBy), args...)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		out := []TrendingCandidate{}
		for rows.Next() {
			var c TrendingCandidate
			var cityValue string
			if cfg.tiers {
				if cfg.cityIsArray {
					if err := rows.Scan(&c.ID, &c.Views, &c.CreatedAt, &c.IsPinned, &c.IsFeatured, &cityValue); err != nil {
						return nil, err
					}
				} else if err := rows.Scan(&c.ID, &c.Views, &c.CreatedAt, &c.IsPinned, &c.IsFeatured, &c.City); err != nil {
					return nil, err
				}
			} else if cfg.cityIsArray {
				if err := rows.Scan(&c.ID, &c.Views, &c.CreatedAt, &cityValue); err != nil {
					return nil, err
				}
			} else if err := rows.Scan(&c.ID, &c.Views, &c.CreatedAt, &c.City); err != nil {
				return nil, err
			}
			if cfg.cityIsArray && city != "" && pgTextArrayContains(cityValue, city) {
				// Pre-resolve array membership into the equality RankTrending checks.
				c.City = city
			}
			out = append(out, c)
		}
		return out, rows.Err()
	}

	tierPrefix := ""
	if cfg.tiers {
		tierPrefix = fmt.Sprintf(`%s."isPinned" DESC, %s."isFeatured" DESC, `, cfg.alias, cfg.alias)
	}
	topByViews, err := pool(fmt.Sprintf(`%s%s."views" DESC, %s."createdAt" DESC`, tierPrefix, cfg.alias, cfg.alias))
	if err != nil {
		return nil, err
	}
	mostRecent, err := pool(fmt.Sprintf(`%s%s."createdAt" DESC`, tierPrefix, cfg.alias))
	if err != nil {
		return nil, err
	}
	ranked := RankTrending([][]TrendingCandidate{topByViews, mostRecent}, limit, city, cfg.tiers)
	ids := make([]string, len(ranked))
	for i, c := range ranked {
		ids[i] = c.ID
	}
	return ids, nil
}

func candidateExtraColumns(cfg entityConfig) string {
	if cfg.tiers {
		return fmt.Sprintf(`%s."isPinned", %s."isFeatured", %s`, cfg.alias, cfg.alias, cfg.candidateCity)
	}
	return cfg.candidateCity
}

func scanIDs(rows *sql.Rows) ([]string, error) {
	ids := []string{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}
