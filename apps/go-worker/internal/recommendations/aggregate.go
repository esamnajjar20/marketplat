// Package recommendations reimplements the Express
// recommendations.service.ts AD rail aggregation (GET /recommendations
// default mode) in Go. Item 12 of the migration plan: first shipped as a
// shadow (Express keeps serving; this handler's IDs are compared in logs),
// then cut over behind GO_WORKER_RECOMMENDATIONS_ENABLED. Every constant,
// weight, decay bucket, pool size and ranking rule below mirrors
// apps/api/src/modules/discovery/recommendations/recommendations.repository.ts
// and recommendations.service.ts exactly — change them together or not at all.
package recommendations

import (
	"context"
	"database/sql"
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
	// Reference-ad category weight in detail-page mode
	// (recommendations.service.ts pushes score 6).
	WeightReferenceAd = 6.0

	ViewSignalLookbackDays = 30
	CategorySignalTake     = 200
	FavoriteSignalTake     = 200
	CreatedSignalTake      = 50
	ExclusionLimit         = 500

	TrendingPoolSize      = 60
	TrendingViewsNormK    = 10.0
	TrendingRecencyDays   = 30.0
	TrendingViewsWeight   = 0.7
	TrendingRecencyWeight = 0.3
	TrendingCityBoost     = 0.1
	WeightedCityBoost     = 2.0

	CoViewMaxIDs    = 24
	CoViewFreshness = 30 * time.Minute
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

// TrendingCandidate carries the fields rankTrendingCandidates needs.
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

// RankTrending mirrors rankTrendingCandidates for AD: dedupe by id
// (first occurrence wins), tiers isPinned then isFeatured, composite
// score DESC (with +0.1 city boost), createdAt DESC, id ASC.
func RankTrending(pools [][]TrendingCandidate, limit int, city string) []TrendingCandidate {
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
		if a.IsPinned != b.IsPinned {
			return a.IsPinned
		}
		if a.IsFeatured != b.IsFeatured {
			return a.IsFeatured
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

// Request is the shadow/cutover input for the AD rail. Mirrors the
// effective inputs of recommendations.service.ts getRecommendations.
type Request struct {
	Limit       int    `json:"limit"`
	City        string `json:"city"`
	ExcludeAdID string `json:"excludeAdId"`
	UserID      string `json:"userId"`
}

// Response is the shadow comparison payload. Full row serialization for
// the cutover lands with item 12 PR B; the shadow compares ordered IDs.
type Response struct {
	AdIDs        []string         `json:"adIds"`
	StageMs      map[string]int64 `json:"stageMs"`
	DurationMs   int64            `json:"durationMs"`
	CityResolved string           `json:"cityResolved,omitempty"`
	SignalCount  int              `json:"signalCount"`
}

// Aggregator runs the AD rail aggregation against Postgres.
type Aggregator struct {
	DB            *sql.DB
	CoViewEnabled bool
	Logger        *slog.Logger
	QueryTimeout  time.Duration
}

func (a *Aggregator) log() *slog.Logger {
	if a.Logger != nil {
		return a.Logger
	}
	return slog.Default()
}

// AggregateAds mirrors recommendations.service.ts getRecommendations for
// the default AD rail, returning the ordered ad ID list. Signal failures
// degrade exactly like the Express original: log and continue with the
// signals gathered so far.
func (a *Aggregator) AggregateAds(ctx context.Context, req Request) (*Response, error) {
	started := time.Now()
	stageMs := map[string]int64{}
	stage := func(name string, fn func() error) error {
		t := time.Now()
		err := fn()
		stageMs[name] = time.Since(t).Milliseconds()
		return err
	}

	limit := req.Limit
	if limit <= 0 {
		limit = DefaultLimit
	}
	userID := strings.TrimSpace(req.UserID)

	hardExclude := map[string]bool{}
	softExclude := map[string]bool{}
	interests := []SignalRow{}

	city := strings.TrimSpace(req.City)
	refCategoryID := ""

	if req.ExcludeAdID != "" {
		hardExclude[req.ExcludeAdID] = true
		_ = stage("referenceAd", func() error {
			var cat sql.NullString
			err := a.DB.QueryRowContext(ctx,
				`SELECT a."categoryId" FROM "ads" a WHERE a."id" = $1 AND a."status" <> 'DELETED'::"AdStatus"`,
				req.ExcludeAdID).Scan(&cat)
			if err == nil && cat.Valid {
				refCategoryID = cat.String
			}
			if err != nil && err != sql.ErrNoRows {
				a.log().Warn("recommendations: reference ad lookup failed", "error", err)
			}
			return nil
		})
	}

	if city == "" && userID != "" {
		_ = stage("userCity", func() error {
			var c sql.NullString
			err := a.DB.QueryRowContext(ctx, `SELECT u."city" FROM "users" u WHERE u."id" = $1`, userID).Scan(&c)
			if err == nil && c.Valid {
				city = strings.TrimSpace(c.String)
			}
			if err != nil && err != sql.ErrNoRows {
				a.log().Error("recommendations: user city lookup failed", "error", err)
			}
			return nil
		})
	}

	if userID != "" {
		_ = stage("signals", func() error {
			rows, err := a.adCategorySignals(ctx, userID)
			if err != nil {
				a.log().Error("recommendations: gather signals failed", "error", err)
				return nil
			}
			interests = rows
			return nil
		})
		_ = stage("exclusions", func() error {
			owned, favorited, err := a.excludedAdIDs(ctx, userID)
			if err != nil {
				a.log().Error("recommendations: exclusions failed", "error", err)
				return nil
			}
			for _, id := range owned {
				softExclude[id] = true
			}
			for _, id := range favorited {
				softExclude[id] = true
			}
			return nil
		})
	}

	if refCategoryID != "" {
		interests = append(interests, SignalRow{CategoryID: refCategoryID, SignalWeight: WeightReferenceAd, CreatedAt: time.Now(), ApplyDecay: false})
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
		out = append(out, extra...)
		return out
	}

	personalized := []string{}
	if req.ExcludeAdID != "" && a.CoViewEnabled {
		_ = stage("coView", func() error {
			ids, err := a.findCoViewedIDs(ctx, "AD", req.ExcludeAdID, DetailCoViewLimit(limit))
			if err != nil {
				a.log().Warn("recommendations: co-view projection unavailable; category fallback", "error", err)
				return nil
			}
			excluded := map[string]bool{}
			for _, id := range excludeList() {
				excluded[id] = true
			}
			visible, err := a.filterVisibleAdIDs(ctx, ids, excluded)
			if err != nil {
				a.log().Warn("recommendations: co-view visibility filter failed", "error", err)
				return nil
			}
			personalized = visible
			return nil
		})
	}

	if len(weights) > 0 && len(personalized) < limit {
		_ = stage("weightedCity", func() error {
			ids, err := a.findByWeightedCategories(ctx, weights, excludeList(personalized...), limit-len(personalized), city)
			if err != nil {
				a.log().Error("recommendations: weighted category fetch failed", "error", err)
				return nil
			}
			personalized = append(personalized, ids...)
			return nil
		})
		if city != "" && len(personalized) < limit {
			_ = stage("weightedAll", func() error {
				ids, err := a.findByWeightedCategories(ctx, weights, excludeList(personalized...), limit-len(personalized), "")
				if err != nil {
					a.log().Error("recommendations: weighted category fetch failed", "error", err)
					return nil
				}
				personalized = append(personalized, ids...)
				return nil
			})
		}
	}

	ranked := personalized
	if len(ranked) < limit {
		if city != "" {
			_ = stage("trendingCity", func() error {
				ids, err := a.findTrending(ctx, excludeList(ranked...), limit-len(ranked), city)
				if err != nil {
					a.log().Error("recommendations: city trending failed", "error", err)
					return nil
				}
				ranked = append(ranked, ids...)
				return nil
			})
		}
		if len(ranked) < limit {
			_ = stage("trendingAll", func() error {
				ids, err := a.findTrending(ctx, excludeList(ranked...), limit-len(ranked), "")
				if err != nil {
					a.log().Error("recommendations: trending failed", "error", err)
					return nil
				}
				ranked = append(ranked, ids...)
				return nil
			})
		}
	}

	if len(ranked) < limit && len(softExclude) > 0 {
		// Last resort: allow owned/favorited back in (never the reference ad).
		_ = stage("lastResort", func() error {
			hard := []string{}
			for id := range hardExclude {
				hard = append(hard, id)
			}
			ids, err := a.findTrending(ctx, append(hard, ranked...), limit-len(ranked), "")
			if err != nil {
				a.log().Error("recommendations: last-resort backfill failed", "error", err)
				return nil
			}
			ranked = append(ranked, ids...)
			return nil
		})
	}

	return &Response{
		AdIDs:        ranked,
		StageMs:      stageMs,
		DurationMs:   time.Since(started).Milliseconds(),
		CityResolved: city,
		SignalCount:  len(weights),
	}, nil
}

// adCategorySignals mirrors getAdCategoryInterest: view/search/browse/
// contact events (decayed), created ads and favorites (undecayed).
func (a *Aggregator) adCategorySignals(ctx context.Context, userID string) ([]SignalRow, error) {
	since := time.Now().Add(-ViewSignalLookbackDays * 24 * time.Hour)
	out := []SignalRow{}

	eventRows, err := a.DB.QueryContext(ctx, `
		SELECT
			a."categoryId" AS "categoryId",
			$2::float8 AS "signalWeight",
			e."createdAt" AS "createdAt"
		FROM "analytics_events" e
		JOIN "ads" a ON a."id" = e.metadata->>'adId'
		WHERE e."userId" = $1
			AND e."event" = 'AD_VIEW'::"AnalyticsEventType"
			AND e."createdAt" >= $3
			AND a."categoryId" IS NOT NULL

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

		UNION ALL

		SELECT
			a."categoryId" AS "categoryId",
			$6::float8 AS "signalWeight",
			e."createdAt" AS "createdAt"
		FROM "analytics_events" e
		JOIN "ads" a ON a."id" = e.metadata->>'adId'
		WHERE e."userId" = $1
			AND e."event" = 'CONTACT_CLICK'::"AnalyticsEventType"
			AND e."createdAt" >= $3
			AND e.metadata->>'adId' IS NOT NULL
			AND a."categoryId" IS NOT NULL

		ORDER BY "createdAt" DESC
		LIMIT $7`,
		userID, WeightView, since, WeightSearch, WeightCategoryBrowse, WeightContact, CategorySignalTake)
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
		{`SELECT a."categoryId", $2::float8, ua."createdAt"
			FROM "user_activities" ua
			JOIN "ads" a ON a."id" = ua."entityId"
			WHERE ua."userId" = $1
				AND ua."type" = 'AD_CREATED'::"UserActivityType"
				AND ua."entityType" = 'AD'::"ActivityEntityType"
				AND ua."entityId" IS NOT NULL
				AND a."categoryId" IS NOT NULL
			ORDER BY ua."createdAt" DESC
			LIMIT $3`, WeightCreated, CreatedSignalTake},
		{`SELECT a."categoryId", $2::float8, f."createdAt"
			FROM "favorites" f
			JOIN "ads" a ON a."id" = f."entityId"
			WHERE f."userId" = $1
				AND f."entityType" = 'AD'
				AND a."categoryId" IS NOT NULL
			ORDER BY f."createdAt" DESC
			LIMIT $3`, WeightFavorite, FavoriteSignalTake},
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

// excludedAdIDs mirrors excludedAdIds: newest 500 owned ads + newest 500
// AD favorites.
func (a *Aggregator) excludedAdIDs(ctx context.Context, userID string) (owned, favorited []string, err error) {
	ownedRows, err := a.DB.QueryContext(ctx,
		`SELECT a."id" FROM "ads" a WHERE a."userId" = $1 ORDER BY a."createdAt" DESC LIMIT $2`,
		userID, ExclusionLimit)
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
		`SELECT f."entityId" FROM "favorites" f WHERE f."userId" = $1 AND f."entityType" = 'AD' ORDER BY f."createdAt" DESC LIMIT $2`,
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

// adVisibilityFragment is the shared visibility WHERE used by the AD
// weighted/co-view/trending queries (see the SEC-FIX comment in the TS
// original): active, unflagged ads by active authors with unsuspended
// sellers and, when present, an active store.
const adVisibilityFragment = `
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
	))`

// filterVisibleAdIDs mirrors findCoViewed's row filter: keep the input
// order, drop excluded and non-visible ads.
func (a *Aggregator) filterVisibleAdIDs(ctx context.Context, ids []string, excluded map[string]bool) ([]string, error) {
	candidates := []string{}
	for _, id := range ids {
		if !excluded[id] {
			candidates = append(candidates, id)
		}
	}
	if len(candidates) == 0 {
		return nil, nil
	}
	rows, err := a.DB.QueryContext(ctx, `
		SELECT a."id"
		FROM "ads" a
		JOIN "seller_profiles" sp ON sp."id" = a."sellerProfileId"
		WHERE a."id" = ANY($1::text[]) AND `+adVisibilityFragment,
		stringArray(candidates))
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

// findByWeightedCategories mirrors the AD findByWeightedCategories: rank
// by (weight + city boost) DESC, isFeatured DESC, createdAt DESC.
func (a *Aggregator) findByWeightedCategories(ctx context.Context, weights []CategoryScore, excludeIDs []string, limit int, city string) ([]string, error) {
	if len(weights) == 0 || limit <= 0 {
		return nil, nil
	}
	catIDs := make([]string, len(weights))
	catWeights := make([]float64, len(weights))
	for i, w := range weights {
		catIDs[i] = w.CategoryID
		catWeights[i] = w.Score
	}
	cityBoost := `0::float8`
	args := []any{stringArray(catIDs), float64Array(catWeights), stringArray(excludeIDs), limit}
	if strings.TrimSpace(city) != "" {
		cityBoost = `CASE WHEN a."city" = $5 THEN 2::float8 ELSE 0::float8 END`
		args = append(args, strings.TrimSpace(city))
	}
	rows, err := a.DB.QueryContext(ctx, `
		SELECT a."id"
		FROM "ads" a
		JOIN (SELECT * FROM unnest($1::text[], $2::float8[])) AS w("categoryId", weight)
			ON w."categoryId" = a."categoryId"
		JOIN "seller_profiles" sp ON sp."id" = a."sellerProfileId"
		WHERE `+adVisibilityFragment+`
			AND a."id" <> ALL($3::text[])
		ORDER BY (w.weight + `+cityBoost+`) DESC, a."isFeatured" DESC, a."createdAt" DESC
		LIMIT $4`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanIDs(rows)
}

// findTrending mirrors the AD findTrending: two bounded pools (top by
// views, most recent) merged and ranked by the composite score.
func (a *Aggregator) findTrending(ctx context.Context, excludeIDs []string, limit int, city string) ([]string, error) {
	if limit <= 0 {
		return nil, nil
	}
	pool := func(orderBy string) ([]TrendingCandidate, error) {
		rows, err := a.DB.QueryContext(ctx, `
			SELECT a."id", a."views", a."createdAt", a."isPinned", a."isFeatured", COALESCE(a."city", '')
			FROM "ads" a
			JOIN "seller_profiles" sp ON sp."id" = a."sellerProfileId"
			WHERE `+adVisibilityFragment+`
				AND a."id" <> ALL($1::text[])
			ORDER BY `+orderBy+`
			LIMIT $2`, stringArray(excludeIDs), TrendingPoolSize)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		out := []TrendingCandidate{}
		for rows.Next() {
			var c TrendingCandidate
			if err := rows.Scan(&c.ID, &c.Views, &c.CreatedAt, &c.IsPinned, &c.IsFeatured, &c.City); err != nil {
				return nil, err
			}
			out = append(out, c)
		}
		return out, rows.Err()
	}
	topByViews, err := pool(`a."isPinned" DESC, a."isFeatured" DESC, a."views" DESC, a."createdAt" DESC`)
	if err != nil {
		return nil, err
	}
	mostRecent, err := pool(`a."isPinned" DESC, a."isFeatured" DESC, a."createdAt" DESC`)
	if err != nil {
		return nil, err
	}
	ranked := RankTrending([][]TrendingCandidate{topByViews, mostRecent}, limit, strings.TrimSpace(city))
	ids := make([]string, len(ranked))
	for i, c := range ranked {
		ids[i] = c.ID
	}
	return ids, nil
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
