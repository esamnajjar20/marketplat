package search

import (
	"context"
	"database/sql"
	"fmt"
	"math"
	"strings"
	"time"
)

// Query mirrors the validated SearchQuery from search.validation.ts
// (defaults already applied by the caller or ApplyDefaults).
type Query struct {
	Q          string   `json:"q"`
	City       string   `json:"city"`
	Type       string   `json:"type"` // all | ads | products | stores | services
	CategoryID string   `json:"categoryId"`
	MinPrice   *float64 `json:"minPrice"`
	MaxPrice   *float64 `json:"maxPrice"`
	Condition  string   `json:"condition"`
	Sort       string   `json:"sort"`
	Page       int      `json:"page"`
	Limit      int      `json:"limit"`
	Lat        *float64 `json:"lat"`
	Lng        *float64 `json:"lng"`
	RadiusKm   float64  `json:"radius"`
}

// ApplyDefaults mirrors searchQuerySchema + getPaginationParams defaults
// and caps: type=all, sort=relevance, page [1..1000], limit [1..100]
// (the Zod schema caps at 50 for HTTP; getPaginationParams re-caps at
// 100 internally — the repository path sees the HTTP-validated value),
// radius default 10.
func (q *Query) ApplyDefaults() {
	if q.Type == "" {
		q.Type = "all"
	}
	if q.Sort == "" {
		q.Sort = "relevance"
	}
	if q.Page < 1 {
		q.Page = 1
	}
	if q.Page > 1000 {
		q.Page = 1000
	}
	if q.Limit < 1 {
		q.Limit = 20
	}
	if q.Limit > 100 {
		q.Limit = 100
	}
	if q.RadiusKm <= 0 {
		q.RadiusKm = 10
	}
}

// RowID is the shadow comparison unit: one ordered result.
type RowID struct {
	ID   string `json:"id"`
	Type string `json:"type"`
}

// Result is the shadow payload: ordered IDs + exact total + timing.
type Result struct {
	Rows       []RowID `json:"rows"`
	Total      int64   `json:"total"`
	DurationMs int64   `json:"durationMs"`
}

// sortOrderBySQL mirrors SORT_ORDER_BY_SQL verbatim. `rank` is ts_rank
// when q is present, 0 otherwise — same fallback-to-recency semantics.
var sortOrderBySQL = map[string]string{
	"relevance":  `rank DESC, created_at DESC, type ASC, id ASC`,
	"rating":     `rating DESC, rank DESC, created_at DESC, type ASC, id ASC`,
	"newest":     `created_at DESC, type ASC, id ASC`,
	"views":      `views DESC, rank DESC, created_at DESC, type ASC, id ASC`,
	"price_asc":  `NULLIF(price, '')::numeric ASC NULLS LAST, rank DESC, created_at DESC, type ASC, id ASC`,
	"price_desc": `NULLIF(price, '')::numeric DESC NULLS LAST, rank DESC, created_at DESC, type ASC, id ASC`,
	"distance":   `distance_km ASC NULLS LAST, rank DESC, created_at DESC, type ASC, id ASC`,
}

// buildOrderBySQL mirrors buildOrderBySql: the preferred-type CASE boost
// applies only to sort=relevance. preferredTypes values come from the
// fixed intent-detection enum, never raw user input, so a literal join
// is safe here exactly as Prisma.join was there.
func buildOrderBySQL(sort string, preferredTypes []string) string {
	base := sortOrderBySQL[sort]
	if base == "" {
		base = sortOrderBySQL["relevance"]
	}
	if sort != "relevance" || len(preferredTypes) == 0 {
		return base
	}
	quoted := make([]string, len(preferredTypes))
	for i, tp := range preferredTypes {
		quoted[i] = "'" + tp + "'"
	}
	return "(CASE WHEN type IN (" + strings.Join(quoted, ", ") + ") THEN 0 ELSE 1 END), " + base
}

// perBranchLimit mirrors perBranchLimit: keeping exactly the first K
// rows (K = global offset + page size) per branch is sufficient — no row
// ranked after K in one branch can enter the global first K.
func perBranchLimit(skip, take int) int { return skip + take }

// marker-based parameter resolution. Each "§name§" token stands for one
// bound value; every textual occurrence becomes its own positional
// placeholder in left-to-right order, exactly as Prisma binds a reused
// fragment once per usage. Markers never appear in real SQL text.
type markerValue struct {
	name  string
	value any
}

func resolveMarkers(sqlText string, markers []markerValue) (string, []any) {
	var args []any
	var out strings.Builder
	rest := sqlText
	for {
		bestIdx := -1
		var best markerValue
		for _, m := range markers {
			token := "§" + m.name + "§"
			if idx := strings.Index(rest, token); idx >= 0 && (bestIdx < 0 || idx < bestIdx) {
				bestIdx = idx
				best = m
			}
		}
		if bestIdx < 0 {
			out.WriteString(rest)
			break
		}
		out.WriteString(rest[:bestIdx])
		args = append(args, best.value)
		fmt.Fprintf(&out, "$%d", len(args))
		rest = rest[bestIdx+len(best.name)+4:] // len("§")*2 bytes each = 4 total
	}
	return out.String(), args
}

func haversineExpr(latCol, lngCol string) string {
	// Verbatim haversineExprSql — see search.repository.ts's comment on
	// keeping this byte-for-byte identical to service-providers'.
	return `6371 * acos(
      LEAST(1, GREATEST(-1,
        cos(radians(§glat§)) * cos(radians(` + latCol + `)) *
        cos(radians(` + lngCol + `) - radians(§glng§)) +
        sin(radians(§glat§)) * sin(radians(` + latCol + `))
      ))
    )`
}

func boundingBoxSQL(latCol, lngCol string) string {
	// Verbatim boundingBoxSql; the lat/lng deltas are computed by the
	// caller (same formula: radiusKm/111 and radiusKm/(111*max(cos,0.01))).
	return latCol + ` IS NOT NULL AND ` + lngCol + ` IS NOT NULL
    AND ` + latCol + ` BETWEEN §bblatmin§ AND §bblatmax§
    AND ` + lngCol + ` BETWEEN §bblngmin§ AND §bblngmax§`
}

// tsVectorExpr is the indexed full-text expression — must stay
// byte-for-byte identical to the search_idx GIN index expression.
func tsVectorExpr(titleCol, descCol string) string {
	return `setweight(to_tsvector('simple', arabic_normalize(coalesce(` + titleCol + `, ''))), 'A') ||
      setweight(to_tsvector('simple', arabic_normalize(coalesce(` + descCol + `, ''))), 'B')`
}

func tsQueryFragment() string {
	return `to_tsquery('simple', arabic_normalize(§ts§))`
}

// branchParams carries everything a branch builder needs.
type branchParams struct {
	tsQuery    bool // whether §ts§ markers carry a real tsquery string
	categoryID string
	city       string
	geo        bool // lat/lng present
	minPrice   *float64
	maxPrice   *float64
	condition  string
}

func adBranch(p branchParams) string {
	conds := []string{
		`a."status" = 'ACTIVE'`,
		`a."userId" IN (SELECT "id" FROM "users" WHERE "isActive" = true)`,
		`a."sellerProfileId" IN (
      SELECT sp."id" FROM "seller_profiles" sp
      INNER JOIN "users" owner ON owner."id" = sp."userId"
      WHERE sp."suspended" = false AND owner."isActive" = true
    )`,
		`(a."storeId" IS NULL OR a."storeId" IN (
      SELECT sd."id" FROM "store_details" sd
      JOIN "seller_profiles" store_seller ON store_seller."id" = sd."sellerProfileId"
      JOIN "users" store_owner ON store_owner."id" = store_seller."userId"
      WHERE sd."status" = 'ACTIVE' AND store_seller."suspended" = false AND store_owner."isActive" = true
    ))`,
	}
	vector := tsVectorExpr(`a."title"`, `a."description"`)
	if p.tsQuery {
		conds = append(conds, `(
      `+vector+`
    ) @@ `+tsQueryFragment())
	}
	if p.categoryID != "" {
		conds = append(conds, `a."categoryId" = §cat§`)
	}
	if p.city != "" {
		conds = append(conds, `a."city" = §city§`)
	}
	if p.minPrice != nil {
		conds = append(conds, `a."price" >= §minp§`)
	}
	if p.maxPrice != nil {
		conds = append(conds, `a."price" <= §maxp§`)
	}
	if p.condition != "" {
		conds = append(conds, `a."condition" = §cond§`)
	}

	rankExpr := `0`
	if p.tsQuery {
		rankExpr = `ts_rank(
        ` + vector + `,
        ` + tsQueryFragment() + `
      )`
	}

	distanceExpr := `NULL::float`
	if p.geo {
		distanceExpr = haversineExpr(`a."latitude"`, `a."longitude"`)
	}
	// City and radius both answer "where" — radius narrows only when no
	// explicit city filter is set (see search.repository.ts adBranch).
	if p.geo && p.city == "" {
		conds = append(conds, `(
      a."latitude" IS NULL OR (`+boundingBoxSQL(`a."latitude"`, `a."longitude"`)+`
        AND (`+distanceExpr+`) <= §radius§)
    )`)
	}

	return `
    SELECT
      a."id" AS id, 'ad'::text AS type, a."title" AS title, a."description" AS description,
      (a."images")[1] AS image, a."city" AS city,
      coalesce(sp."averageRating", 0)::float AS rating, a."views" AS views,
      a."price"::text AS price,
      coalesce(sp."id", a."userId") AS seller_id,
      coalesce(sp."displayName", u."name") AS seller_name,
      coalesce(sp."verified", false) AS seller_verified,
      (CASE WHEN sp."id" IS NULL THEN 'user' ELSE 'seller_profile' END)::text AS seller_type,
      a."id" AS url_id, a."createdAt" AS created_at,
      (` + rankExpr + `)::float AS rank,
      a."latitude"::float AS latitude,
      a."longitude"::float AS longitude,
      (` + distanceExpr + `)::float AS distance_km
    FROM "ads" a
    LEFT JOIN "seller_profiles" sp ON sp."id" = a."sellerProfileId"
    JOIN "users" u ON u."id" = a."userId"
    WHERE ` + strings.Join(conds, " AND ")
}

func productBranch(p branchParams) string {
	conds := []string{
		`p."status" = 'ACTIVE'`,
		`st."status" = 'ACTIVE'`,
		`sp."suspended" = false`,
		`EXISTS (SELECT 1 FROM "users" owner WHERE owner."id" = sp."userId" AND owner."isActive" = true)`,
	}
	vector := tsVectorExpr(`p."name"`, `p."description"`)
	if p.tsQuery {
		conds = append(conds, `(
      `+vector+`
    ) @@ `+tsQueryFragment())
	}
	if p.categoryID != "" {
		conds = append(conds, `p."categoryId" = §cat§`)
	}
	// Product has no own city — inherited from its store.
	if p.city != "" {
		conds = append(conds, `st."city" = §city§`)
	}
	if p.minPrice != nil {
		conds = append(conds, `coalesce(p."discountPrice", p."price") >= §minp§`)
	}
	if p.maxPrice != nil {
		conds = append(conds, `coalesce(p."discountPrice", p."price") <= §maxp§`)
	}
	if p.condition != "" {
		return "" // products carry no condition filter
	}

	rankExpr := `0`
	if p.tsQuery {
		rankExpr = `ts_rank(
        ` + vector + `,
        ` + tsQueryFragment() + `
      )`
	}

	distanceExpr := `NULL::float`
	if p.geo {
		distanceExpr = haversineExpr(`st."latitude"`, `st."longitude"`)
	}
	if p.geo && p.city == "" {
		conds = append(conds, `(
      st."latitude" IS NULL OR (`+boundingBoxSQL(`st."latitude"`, `st."longitude"`)+`
        AND (`+distanceExpr+`) <= §radius§)
    )`)
	}

	return `
    SELECT
      p."id" AS id, 'product'::text AS type, p."name" AS title, p."description" AS description,
      (p."images")[1] AS image, st."city" AS city,
      coalesce(sp."averageRating", 0)::float AS rating, p."views" AS views,
      p."price"::text AS price,
      st."id" AS seller_id, st."name" AS seller_name,
      coalesce(sp."verified", false) AS seller_verified,
      'store'::text AS seller_type,
      p."id" AS url_id, p."createdAt" AS created_at,
      (` + rankExpr + `)::float AS rank,
      st."latitude"::float AS latitude,
      st."longitude"::float AS longitude,
      (` + distanceExpr + `)::float AS distance_km
    FROM "products" p
    JOIN "store_details" st ON st."id" = p."storeId"
    LEFT JOIN "seller_profiles" sp ON sp."id" = st."sellerProfileId"
    WHERE ` + strings.Join(conds, " AND ")
}

func storeBranch(p branchParams) string {
	// Stores have no category/price/condition of their own — such a
	// filter can never match, so the branch opts out entirely.
	if p.categoryID != "" || p.minPrice != nil || p.maxPrice != nil || p.condition != "" {
		return ""
	}
	conds := []string{
		`st."status" = 'ACTIVE'`,
		`sp."suspended" = false`,
		`EXISTS (SELECT 1 FROM "users" owner WHERE owner."id" = sp."userId" AND owner."isActive" = true)`,
	}
	vector := tsVectorExpr(`st."name"`, `st."description"`)
	if p.tsQuery {
		conds = append(conds, `(
      `+vector+`
    ) @@ `+tsQueryFragment())
	}
	if p.city != "" {
		conds = append(conds, `st."city" = §city§`)
	}

	rankExpr := `0`
	if p.tsQuery {
		rankExpr = `ts_rank(
        ` + vector + `,
        ` + tsQueryFragment() + `
      )`
	}

	distanceExpr := `NULL::float`
	if p.geo {
		distanceExpr = haversineExpr(`st."latitude"`, `st."longitude"`)
	}
	if p.geo && p.city == "" {
		conds = append(conds, `(
      st."latitude" IS NULL OR (`+boundingBoxSQL(`st."latitude"`, `st."longitude"`)+`
        AND (`+distanceExpr+`) <= §radius§)
    )`)
	}

	return `
    SELECT
      st."id" AS id, 'store'::text AS type, st."name" AS title, st."description" AS description,
      st."logoUrl" AS image, st."city" AS city,
      coalesce(sp."averageRating", 0)::float AS rating,
      0 AS views,
      NULL::text AS price,
      st."id" AS seller_id, st."name" AS seller_name,
      coalesce(sp."verified", false) AS seller_verified,
      'store'::text AS seller_type,
      st."id" AS url_id, st."createdAt" AS created_at,
      (` + rankExpr + `)::float AS rank,
      st."latitude"::float AS latitude,
      st."longitude"::float AS longitude,
      (` + distanceExpr + `)::float AS distance_km
    FROM "store_details" st
    LEFT JOIN "seller_profiles" sp ON sp."id" = st."sellerProfileId"
    WHERE ` + strings.Join(conds, " AND ")
}

func serviceBranch(p branchParams) string {
	if p.condition != "" {
		return ""
	}
	conds := []string{
		`sl."status" = 'ACTIVE'`,
		`sp."suspended" = false`,
		`EXISTS (SELECT 1 FROM "users" owner WHERE owner."id" = sp."userId" AND owner."isActive" = true)`,
	}
	vector := tsVectorExpr(`sl."title"`, `sl."description"`)
	if p.tsQuery {
		conds = append(conds, `(
      `+vector+`
    ) @@ `+tsQueryFragment())
	}
	if p.categoryID != "" {
		conds = append(conds, `sl."categoryId" = §cat§`)
	}
	if p.city != "" {
		// serviceAreaCities is text[] — containment, not equality.
		conds = append(conds, `§city§ = ANY(pr."serviceAreaCities")`)
	}
	if p.minPrice != nil {
		conds = append(conds, `sl."price" >= §minp§`)
	}
	if p.maxPrice != nil {
		conds = append(conds, `sl."price" <= §maxp§`)
	}

	rankExpr := `0`
	if p.tsQuery {
		rankExpr = `ts_rank(
        ` + vector + `,
        ` + tsQueryFragment() + `
      )`
	}

	// The active city filter already matched every row, so its value IS
	// the representative city; otherwise the array's first entry.
	cityExpr := `pr."serviceAreaCities"[1]`
	if p.city != "" {
		cityExpr = `§city§::text`
	}

	distanceExpr := `NULL::float`
	if p.geo {
		distanceExpr = haversineExpr(`pr."latitude"`, `pr."longitude"`)
		// Unlike the other branches, city (array containment) and radius
		// (pin distance) are separate mechanisms and DO stack.
		conds = append(conds, `(
      pr."latitude" IS NULL OR (`+boundingBoxSQL(`pr."latitude"`, `pr."longitude"`)+`
        AND (`+distanceExpr+`) <= §radius§)
    )`)
	}

	return `
    SELECT
      sl."id" AS id, 'service'::text AS type, sl."title" AS title, sl."description" AS description,
      (sl."images")[1] AS image,
      ` + cityExpr + ` AS city,
      coalesce(sp."averageRating", 0)::float AS rating, sl."views" AS views,
      sl."price"::text AS price,
      pr."id" AS seller_id, pr."businessName" AS seller_name,
      coalesce(sp."verified", false) AS seller_verified,
      'service_provider'::text AS seller_type,
      sl."id" AS url_id, sl."createdAt" AS created_at,
      (` + rankExpr + `)::float AS rank,
      pr."latitude"::float AS latitude,
      pr."longitude"::float AS longitude,
      (` + distanceExpr + `)::float AS distance_km
    FROM "service_listings" sl
    JOIN "service_provider_details" pr ON pr."id" = sl."providerId"
    LEFT JOIN "seller_profiles" sp ON sp."id" = pr."sellerProfileId"
    WHERE ` + strings.Join(conds, " AND ")
}

// Searcher runs the unified search query against Postgres.
type Searcher struct {
	DB *sql.DB
}

// Search mirrors searchRepository.search: build the eligible branches,
// cap each at skip+take, UNION ALL, global ORDER BY + OFFSET/LIMIT,
// plus the exact COUNT over the unlimited union. Returns ordered IDs
// (shadow shape; full row serialization lands with cutover PR B).
func (s *Searcher) Search(ctx context.Context, query Query) (*Result, error) {
	started := time.Now()
	query.ApplyDefaults()

	intel := Analyze(query.Q)
	tsQuery := intel.TsQueryString != ""
	// PreferredTypes only affect relevance sort — same gate as
	// search.service.ts's buildSearchResponse.
	preferredTypes := []string(nil)
	if query.Sort == "relevance" && strings.TrimSpace(query.Q) != "" {
		preferredTypes = intel.PreferredTypes
	}

	skip := (query.Page - 1) * query.Limit
	take := query.Limit

	typesToQuery := []string{"ads", "products", "stores", "services"}
	if query.Type != "all" {
		typesToQuery = []string{query.Type}
	}

	bp := branchParams{
		tsQuery:    tsQuery,
		categoryID: query.CategoryID,
		city:       query.City,
		geo:        query.Lat != nil && query.Lng != nil,
		minPrice:   query.MinPrice,
		maxPrice:   query.MaxPrice,
		condition:  query.Condition,
	}

	builders := map[string]func(branchParams) string{
		"ads":      adBranch,
		"products": productBranch,
		"stores":   storeBranch,
		"services": serviceBranch,
	}
	var branches []string
	for _, t := range typesToQuery {
		if sql := builders[t](bp); sql != "" {
			branches = append(branches, sql)
		}
	}
	if len(branches) == 0 {
		return &Result{Rows: []RowID{}, Total: 0, DurationMs: time.Since(started).Milliseconds()}, nil
	}

	orderBy := buildOrderBySQL(query.Sort, preferredTypes)
	branchLimit := perBranchLimit(skip, take)

	// Marker values. Geo deltas: latDelta = radiusKm/111,
	// lngDelta = radiusKm/(111*max(cos(lat°), 0.01)) — verbatim formula.
	markers := []markerValue{
		{name: "ts", value: intel.TsQueryString},
		{name: "cat", value: query.CategoryID},
		{name: "city", value: query.City},
		{name: "cond", value: query.Condition},
		{name: "radius", value: query.RadiusKm},
		{name: "branchlimit", value: branchLimit},
		{name: "skip", value: skip},
		{name: "take", value: take},
	}
	if query.MinPrice != nil {
		markers = append(markers, markerValue{name: "minp", value: *query.MinPrice})
	}
	if query.MaxPrice != nil {
		markers = append(markers, markerValue{name: "maxp", value: *query.MaxPrice})
	}
	if bp.geo {
		lat, lng, radiusKm := *query.Lat, *query.Lng, query.RadiusKm
		latDelta := radiusKm / 111
		lngDelta := radiusKm / (111 * math.Max(math.Cos(lat*math.Pi/180), 0.01))
		markers = append(markers,
			markerValue{name: "glat", value: lat},
			markerValue{name: "glng", value: lng},
			markerValue{name: "bblatmin", value: lat - latDelta},
			markerValue{name: "bblatmax", value: lat + latDelta},
			markerValue{name: "bblngmin", value: lng - lngDelta},
			markerValue{name: "bblngmax", value: lng + lngDelta},
		)
	}

	// Rows query: limited branches, global order/offset/limit.
	limited := make([]string, len(branches))
	for i, b := range branches {
		limited[i] = `(SELECT * FROM (` + b + `) branch_rows ORDER BY ` + orderBy + ` LIMIT §branchlimit§)`
	}
	rowsSQL, rowsArgs := resolveMarkers(
		`SELECT id, type FROM (`+strings.Join(limited, ` UNION ALL `)+`) combined
        ORDER BY `+orderBy+`
        OFFSET §skip§
        LIMIT §take§`,
		markers,
	)

	// Count query: exact, over the unlimited union (API compatibility).
	unlimited := make([]string, len(branches))
	for i, b := range branches {
		unlimited[i] = `(` + b + `)`
	}
	countSQL, countArgs := resolveMarkers(
		`SELECT COUNT(*)::bigint AS count FROM (`+strings.Join(unlimited, ` UNION ALL `)+`) combined`,
		markers,
	)

	rows := []RowID{}
	if err := func() error {
		r, err := s.DB.QueryContext(ctx, rowsSQL, rowsArgs...)
		if err != nil {
			return err
		}
		defer r.Close()
		for r.Next() {
			var row RowID
			if err := r.Scan(&row.ID, &row.Type); err != nil {
				return err
			}
			rows = append(rows, row)
		}
		return r.Err()
	}(); err != nil {
		return nil, err
	}

	var total int64
	if err := s.DB.QueryRowContext(ctx, countSQL, countArgs...).Scan(&total); err != nil {
		return nil, err
	}

	return &Result{Rows: rows, Total: total, DurationMs: time.Since(started).Milliseconds()}, nil
}
