// Package aggregationqueue rebuilds derived marketplace aggregates from a
// durable PostgreSQL dirty-entity queue. Source mutations enqueue rows through
// database triggers in the same transaction as the business write.
package aggregationqueue

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"time"
)

const (
	DefaultBatchSize = 100
	DefaultInterval  = 20 * time.Second
	IdleMaxInterval  = 2 * time.Minute
	queryTimeout     = 12 * time.Second
)

type Result struct {
	Claimed          int `json:"claimed"`
	SellerRatings    int `json:"sellerRatings"`
	SellerAdCounts   int `json:"sellerAdCounts"`
	ServiceProviders int `json:"serviceProviders"`
	StoreSales       int `json:"storeSales"`
}

type dirtyEntity struct {
	id       string
	kind     string
	entityID string
}

// CheckReady is intentionally cheap and can be used by deployment health checks.
func CheckReady(ctx context.Context, db *sql.DB) error {
	if db == nil {
		return errors.New("aggregation queue database is required")
	}
	var ready bool
	if err := db.QueryRowContext(ctx, `SELECT to_regclass('aggregation_dirty_entities') IS NOT NULL`).Scan(&ready); err != nil {
		return fmt.Errorf("check aggregation queue table: %w", err)
	}
	if !ready {
		return errors.New("aggregation_dirty_entities table is not installed")
	}
	return nil
}

// Run polls the durable queue until ctx is cancelled. It never requires Redis,
// so Redis restarts cannot discard aggregate-rebuild work.
func Run(ctx context.Context, db *sql.DB, logger *slog.Logger) error {
	if db == nil {
		return errors.New("aggregation queue database is required")
	}
	if logger == nil {
		logger = slog.Default()
	}
	// BANDWIDTH-02: a fixed 20s poll costs one remote query per tick forever.
	// Back off to IdleMaxInterval while the queue stays empty; any claimed row
	// resets the delay to DefaultInterval.
	delay := DefaultInterval

	for {
		runCtx, cancel := context.WithTimeout(ctx, queryTimeout)
		result, err := Flush(runCtx, db, DefaultBatchSize)
		cancel()
		if err != nil && ctx.Err() == nil {
			logger.Error("derived aggregate batch failed; queue rows retained for retry", "error", err)
		} else if result.Claimed > 0 {
			logger.Info("derived aggregate batch completed",
				"claimed", result.Claimed,
				"sellerRatings", result.SellerRatings,
				"sellerAdCounts", result.SellerAdCounts,
				"serviceProviders", result.ServiceProviders,
				"storeSales", result.StoreSales)
		}
		if result.Claimed == DefaultBatchSize && err == nil {
			// A full batch indicates backlog. Drain it immediately in bounded
			// transactions; wait only after the queue falls below the batch cap.
			delay = DefaultInterval
			continue
		}
		delay = nextInterval(delay, result.Claimed > 0 || err != nil)
		timer := time.NewTimer(delay)
		select {
		case <-ctx.Done():
			timer.Stop()
			return nil
		case <-timer.C:
		}
	}
}

// nextInterval returns the next wait: reset on activity/errors, otherwise
// double up to IdleMaxInterval.
func nextInterval(current time.Duration, active bool) time.Duration {
	if active {
		return DefaultInterval
	}
	next := current * 2
	if next > IdleMaxInterval {
		next = IdleMaxInterval
	}
	return next
}

// Flush claims a bounded batch using SKIP LOCKED, rebuilds grouped projections,
// and deletes queue rows in the same transaction. Any error rolls back both
// the projection updates and acknowledgements, leaving the batch retryable.
func Flush(ctx context.Context, db *sql.DB, batchSize int) (Result, error) {
	if db == nil {
		return Result{}, errors.New("aggregation queue database is required")
	}
	if batchSize <= 0 || batchSize > 1000 {
		return Result{}, errors.New("aggregation queue batch size must be between 1 and 1000")
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return Result{}, fmt.Errorf("begin aggregate batch: %w", err)
	}
	defer tx.Rollback()

	rows, err := tx.QueryContext(ctx, `
		SELECT "id", "kind", "entityId"
		FROM "aggregation_dirty_entities"
		ORDER BY "updatedAt" ASC, "id" ASC
		LIMIT $1
		FOR UPDATE SKIP LOCKED
	`, batchSize)
	if err != nil {
		return Result{}, fmt.Errorf("claim aggregate entities: %w", err)
	}
	claimed := make([]dirtyEntity, 0, batchSize)
	idsByKind := make(map[string][]string, 4)
	queueIDs := make([]string, 0, batchSize)
	for rows.Next() {
		var item dirtyEntity
		if err := rows.Scan(&item.id, &item.kind, &item.entityID); err != nil {
			rows.Close()
			return Result{}, fmt.Errorf("scan aggregate queue row: %w", err)
		}
		claimed = append(claimed, item)
		queueIDs = append(queueIDs, item.id)
		idsByKind[item.kind] = append(idsByKind[item.kind], item.entityID)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return Result{}, fmt.Errorf("iterate aggregate queue rows: %w", err)
	}
	if err := rows.Close(); err != nil {
		return Result{}, fmt.Errorf("close aggregate queue rows: %w", err)
	}
	result := Result{Claimed: len(claimed)}
	if len(claimed) == 0 {
		if err := tx.Commit(); err != nil {
			return Result{}, fmt.Errorf("commit empty aggregate batch: %w", err)
		}
		return result, nil
	}

	for kind := range idsByKind {
		switch kind {
		case "SELLER_RATING", "SELLER_AD_COUNTS", "SERVICE_PROVIDER", "STORE_SALES":
		default:
			return Result{}, fmt.Errorf("unsupported aggregate queue kind %q", kind)
		}
	}

	if ids := idsByKind["SELLER_RATING"]; len(ids) > 0 {
		if err := rebuildSellerRatings(ctx, tx, ids); err != nil {
			return Result{}, err
		}
		result.SellerRatings = len(ids)
	}
	if ids := idsByKind["SELLER_AD_COUNTS"]; len(ids) > 0 {
		if err := rebuildSellerAdCounts(ctx, tx, ids); err != nil {
			return Result{}, err
		}
		result.SellerAdCounts = len(ids)
	}
	if ids := idsByKind["SERVICE_PROVIDER"]; len(ids) > 0 {
		if err := rebuildServiceProviders(ctx, tx, ids); err != nil {
			return Result{}, err
		}
		result.ServiceProviders = len(ids)
	}
	if ids := idsByKind["STORE_SALES"]; len(ids) > 0 {
		if err := rebuildStoreSales(ctx, tx, ids); err != nil {
			return Result{}, err
		}
		result.StoreSales = len(ids)
	}

	if _, err := tx.ExecContext(ctx, `
		DELETE FROM "aggregation_dirty_entities"
		WHERE "id" = ANY($1::text[])
	`, queueIDs); err != nil {
		return Result{}, fmt.Errorf("acknowledge aggregate queue rows: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return Result{}, fmt.Errorf("commit aggregate batch: %w", err)
	}
	return result, nil
}

func rebuildSellerRatings(ctx context.Context, tx *sql.Tx, ids []string) error {
	_, err := tx.ExecContext(ctx, `
		WITH targets AS (
			SELECT unnest($1::text[]) AS "sellerProfileId"
		), all_ratings AS (
			SELECT r."sellerProfileId", r."score"::numeric AS score
			FROM "seller_ratings" r
			JOIN "users" u ON u."id" = r."raterId"
			LEFT JOIN "seller_profiles" rp ON rp."userId" = u."id"
			WHERE r."sellerProfileId" = ANY($1::text[])
			  AND u."isActive" = TRUE
			  AND (rp."id" IS NULL OR rp."suspended" = FALSE)
			UNION ALL
			SELECT r."sellerProfileId", r."score"::numeric
			FROM "service_reviews" r
			JOIN "users" u ON u."id" = r."raterId"
			LEFT JOIN "seller_profiles" rp ON rp."userId" = u."id"
			WHERE r."sellerProfileId" = ANY($1::text[])
			  AND u."isActive" = TRUE
			  AND (rp."id" IS NULL OR rp."suspended" = FALSE)
			UNION ALL
			SELECT r."sellerProfileId", r."score"::numeric
			FROM "store_reviews" r
			JOIN "users" u ON u."id" = r."raterId"
			LEFT JOIN "seller_profiles" rp ON rp."userId" = u."id"
			WHERE r."sellerProfileId" = ANY($1::text[])
			  AND u."isActive" = TRUE
			  AND (rp."id" IS NULL OR rp."suspended" = FALSE)
		), aggregated AS (
			SELECT "sellerProfileId", COUNT(*)::integer AS total_count,
			       ROUND(AVG(score), 2) AS average_rating
			FROM all_ratings
			GROUP BY "sellerProfileId"
		)
		UPDATE "seller_profiles" sp
		SET "totalRatings" = COALESCE(a.total_count, 0),
		    "averageRating" = COALESCE(a.average_rating, 0),
		    "updatedAt" = NOW()
		FROM targets t
		LEFT JOIN aggregated a ON a."sellerProfileId" = t."sellerProfileId"
		WHERE sp."id" = t."sellerProfileId"
	`, ids)
	if err != nil {
		return fmt.Errorf("rebuild seller rating aggregates: %w", err)
	}
	return nil
}

func rebuildSellerAdCounts(ctx context.Context, tx *sql.Tx, ids []string) error {
	_, err := tx.ExecContext(ctx, `
		WITH targets AS (SELECT unnest($1::text[]) AS id), counts AS (
			SELECT a."sellerProfileId",
			       COUNT(*)::integer AS total_ads,
			       COUNT(*) FILTER (WHERE a."status" = 'ACTIVE'::"AdStatus")::integer AS active_ads
		FROM "ads" a
		WHERE a."sellerProfileId" = ANY($1::text[])
		GROUP BY a."sellerProfileId"
		)
		UPDATE "seller_profiles" sp
		SET "totalAds" = COALESCE(c.total_ads, 0),
		    "activeAds" = COALESCE(c.active_ads, 0),
		    "updatedAt" = NOW()
		FROM targets t
		LEFT JOIN counts c ON c."sellerProfileId" = t.id
		WHERE sp."id" = t.id
	`, ids)
	if err != nil {
		return fmt.Errorf("rebuild seller ad counts: %w", err)
	}
	return nil
}

func rebuildServiceProviders(ctx context.Context, tx *sql.Tx, ids []string) error {
	_, err := tx.ExecContext(ctx, `
		WITH targets AS (SELECT unnest($1::text[]) AS id), counts AS (
			SELECT l."providerId",
			       COUNT(*) FILTER (WHERE r."status" = 'COMPLETED')::integer AS completed,
			       COUNT(*) FILTER (
			         WHERE r."status" = 'REJECTED'
			            OR (r."status" = 'CANCELLED' AND (
			                 r."cancelledBy" = 'PROVIDER'
			                 OR (r."cancelledBy" IS NULL AND r."respondedAt" IS NOT NULL)
			            ))
			       )::integer AS unsuccessful
		FROM "service_listings" l
		JOIN "service_requests" r ON r."listingId" = l."id"
		WHERE l."providerId" = ANY($1::text[])
		GROUP BY l."providerId"
		)
		UPDATE "service_provider_details" p
		SET "completedRequestsCount" = COALESCE(c.completed, 0),
		    "fulfillmentRate" = CASE
		      WHEN COALESCE(c.completed, 0) + COALESCE(c.unsuccessful, 0) = 0 THEN NULL
		      ELSE ROUND(
		        c.completed::numeric * 100 /
		        (c.completed + c.unsuccessful), 2
		      )
		    END,
		    "updatedAt" = NOW()
		FROM targets t
		LEFT JOIN counts c ON c."providerId" = t.id
		WHERE p."id" = t.id
	`, ids)
	if err != nil {
		return fmt.Errorf("rebuild service-provider aggregates: %w", err)
	}
	return nil
}

func rebuildStoreSales(ctx context.Context, tx *sql.Tx, ids []string) error {
	// totalRevenue is intentionally left untouched: the legacy column has no
	// currency dimension and cannot safely sum ILS/USD/other store sales.
	// Public stats currently expose only count and lastSaleAt.
	// Remove an old owner's cache row when a store changes owner. sellerId and
	// storeId are both unique, so this cleanup avoids a secondary-unique-key
	// conflict when the new owner's existing cache row is upserted below.
	if _, err := tx.ExecContext(ctx, `
		DELETE FROM "sales_stats_cache" AS ssc
		USING "store_details" st, "seller_profiles" sp
		WHERE st."id" = ANY($1::text[])
		  AND sp."id" = st."sellerProfileId"
		  AND ssc."storeId" = st."id"
		  AND ssc."sellerId" <> sp."userId"
	`, ids); err != nil {
		return fmt.Errorf("remove stale public stats cache ownership: %w", err)
	}
	_, err := tx.ExecContext(ctx, `
		WITH targets AS (SELECT unnest($1::text[]) AS id), aggregates AS (
			SELECT s."storeId",
			       COUNT(*)::integer AS total_sales,
			       MAX(s."soldAt") AS last_sale_at
		FROM "sale_records" s
		WHERE s."storeId" = ANY($1::text[])
		  AND (s."refundedAmount" < s."totalPrice" OR (s."totalPrice" = 0 AND s."refundedAmount" = 0))
		GROUP BY s."storeId"
		)
		INSERT INTO "sales_stats_cache" (
			"id", "sellerId", "storeId", "totalSales",
			"averageRating", "reviewCount", "verifiedSeller", "lastSaleAt", "updatedAt"
		)
		SELECT 'ssc_' || md5(st."id"), sp."userId", st."id",
		       COALESCE(a.total_sales, 0),
		       sp."averageRating", sp."totalRatings", sp."verified", a.last_sale_at, NOW()
		FROM targets t
		JOIN "store_details" st ON st."id" = t.id
		JOIN "seller_profiles" sp ON sp."id" = st."sellerProfileId"
		LEFT JOIN aggregates a ON a."storeId" = st."id"
		ON CONFLICT ("sellerId") DO UPDATE SET
			"storeId" = EXCLUDED."storeId",
			"totalSales" = EXCLUDED."totalSales",
			"averageRating" = EXCLUDED."averageRating",
			"reviewCount" = EXCLUDED."reviewCount",
			"verifiedSeller" = EXCLUDED."verifiedSeller",
			"lastSaleAt" = EXCLUDED."lastSaleAt",
			"updatedAt" = NOW()
	`, ids)
	if err != nil {
		return fmt.Errorf("rebuild public store sales statistics: %w", err)
	}
	return nil
}
