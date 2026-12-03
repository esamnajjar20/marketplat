// Package platformjobs owns bounded platform maintenance projections and retention.
// It only writes derived projections or reversible archive markers; it never
// performs irreversible account/content deletion.
package platformjobs

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"
)

const DefaultBatchSize = 500

// RunAdminStatsSnapshot stores the same counters exposed by the legacy admin
// summary. The single SQL statement gives all counters one statement snapshot.
func RunAdminStatsSnapshot(ctx context.Context, conn *sql.Conn, now time.Time) (map[string]any, error) {
	if conn == nil {
		return nil, errors.New("admin stats snapshot requires a database connection")
	}
	var payload []byte
	err := conn.QueryRowContext(ctx, `
		WITH bounds AS (
			SELECT date_trunc('day', $1::timestamptz) AS today,
			       (date_trunc('day', $1::timestamptz) - (EXTRACT(DOW FROM $1::timestamptz)::int * INTERVAL '1 day')) AS sunday_week,
			       date_trunc('month', $1::timestamptz) AS month_start
		)
		SELECT jsonb_build_object(
			'totalAds', (SELECT COUNT(*) FROM "ads"),
			'activeAds', (SELECT COUNT(*) FROM "ads" WHERE "status" = 'ACTIVE'),
			'totalUsers', (SELECT COUNT(*) FROM "users"),
			'activeUsers', (SELECT COUNT(*) FROM "users" WHERE "isActive" = TRUE),
			'openReports', (SELECT COUNT(*) FROM "reports" WHERE "status" = 'PENDING'),
			'viewsToday', (SELECT COALESCE(SUM("views"), 0) FROM "ads" a, bounds b WHERE a."createdAt" >= b.today),
			'newUsersToday', (SELECT COUNT(*) FROM "users" u, bounds b WHERE u."createdAt" >= b.today),
			'newUsersThisWeek', (SELECT COUNT(*) FROM "users" u, bounds b WHERE u."createdAt" >= b.sunday_week),
			'newUsersThisMonth', (SELECT COUNT(*) FROM "users" u, bounds b WHERE u."createdAt" >= b.month_start)
		)::text
	`, now.UTC()).Scan(&payload)
	if err != nil {
		return nil, fmt.Errorf("calculate admin statistics snapshot: %w", err)
	}
	if _, err := conn.ExecContext(ctx, `
		INSERT INTO "admin_stats_snapshots" ("snapshotKey", "payload", "computedAt", "updatedAt")
		VALUES ('platform', $1::jsonb, $2, NOW())
		ON CONFLICT ("snapshotKey") DO UPDATE
		SET "payload" = EXCLUDED."payload", "computedAt" = EXCLUDED."computedAt", "updatedAt" = NOW()
	`, string(payload), now.UTC()); err != nil {
		return nil, fmt.Errorf("persist admin statistics snapshot: %w", err)
	}
	return map[string]any{"snapshotKey": "platform", "computedAt": now.UTC().Format(time.RFC3339Nano)}, nil
}

// RunAdminTrendSnapshot materializes the last 90 UTC calendar days in one
// set-based statement. Re-running a day replaces its counts idempotently.
func RunAdminTrendSnapshot(ctx context.Context, conn *sql.Conn, now time.Time) (map[string]any, error) {
	if conn == nil {
		return nil, errors.New("admin trend snapshot requires a database connection")
	}
	result, err := conn.ExecContext(ctx, `
		WITH days AS (
			SELECT generate_series(date_trunc('day', $1::timestamptz) - INTERVAL '89 days',
			                      date_trunc('day', $1::timestamptz), INTERVAL '1 day')::date AS day
		), counts AS (
			SELECT d.day, 'users'::varchar(16) AS kind, COUNT(u."id")::bigint AS count
			FROM days d LEFT JOIN "users" u ON u."createdAt" >= d.day AND u."createdAt" < d.day + INTERVAL '1 day'
			GROUP BY d.day
			UNION ALL
			SELECT d.day, 'ads'::varchar(16), COUNT(a."id")::bigint
			FROM days d LEFT JOIN "ads" a ON a."createdAt" >= d.day AND a."createdAt" < d.day + INTERVAL '1 day'
			GROUP BY d.day
			UNION ALL
			SELECT d.day, 'reports'::varchar(16), COUNT(r."id")::bigint
			FROM days d LEFT JOIN "reports" r ON r."createdAt" >= d.day AND r."createdAt" < d.day + INTERVAL '1 day'
			GROUP BY d.day
		)
		INSERT INTO "admin_trend_snapshots" ("day", "kind", "count", "computedAt")
		SELECT day, kind, count, $1 FROM counts
		ON CONFLICT ("day", "kind") DO UPDATE SET "count" = EXCLUDED."count", "computedAt" = EXCLUDED."computedAt"
	`, now.UTC())
	if err != nil {
		return nil, fmt.Errorf("build admin trend snapshots: %w", err)
	}
	rows, _ := result.RowsAffected()
	pruned, err := conn.ExecContext(ctx, `DELETE FROM "admin_trend_snapshots" WHERE "day" < ($1::date - INTERVAL '89 days')`, now.UTC())
	if err != nil {
		return nil, fmt.Errorf("prune old admin trend snapshots: %w", err)
	}
	prunedRows, _ := pruned.RowsAffected()
	return map[string]any{"rowsUpserted": rows, "rowsPruned": prunedRows, "days": 90}, nil
}

// RunAdminTodayTrendSnapshot refreshes only the current UTC day. The full 90-day
// backfill runs once daily; this lightweight job keeps today's bars current
// without repeatedly rescanning historical rows.
func RunAdminTodayTrendSnapshot(ctx context.Context, conn *sql.Conn, now time.Time) (map[string]any, error) {
	if conn == nil {
		return nil, errors.New("admin today trend snapshot requires a database connection")
	}
	result, err := conn.ExecContext(ctx, `
		WITH today AS (
			SELECT date_trunc('day', $1::timestamptz)::date AS day
		), counts AS (
			SELECT day, 'users'::varchar(16) AS kind, COUNT(u."id")::bigint AS count
			FROM today LEFT JOIN "users" u
			  ON u."createdAt" >= today.day AND u."createdAt" < today.day + INTERVAL '1 day'
			GROUP BY day
			UNION ALL
			SELECT day, 'ads'::varchar(16), COUNT(a."id")::bigint
			FROM today LEFT JOIN "ads" a
			  ON a."createdAt" >= today.day AND a."createdAt" < today.day + INTERVAL '1 day'
			GROUP BY day
			UNION ALL
			SELECT day, 'reports'::varchar(16), COUNT(r."id")::bigint
			FROM today LEFT JOIN "reports" r
			  ON r."createdAt" >= today.day AND r."createdAt" < today.day + INTERVAL '1 day'
			GROUP BY day
		)
		INSERT INTO "admin_trend_snapshots" ("day", "kind", "count", "computedAt")
		SELECT day, kind, count, $1 FROM counts
		ON CONFLICT ("day", "kind") DO UPDATE
		SET "count" = EXCLUDED."count", "computedAt" = EXCLUDED."computedAt"
	`, now.UTC())
	if err != nil {
		return nil, fmt.Errorf("refresh current admin trend snapshot: %w", err)
	}
	rows, _ := result.RowsAffected()
	return map[string]any{"rowsUpserted": rows, "day": now.UTC().Format("2006-01-02")}, nil
}

// RunCounterReconciliation compares only projections with an authoritative
// source and requeues mismatches into the existing aggregate worker. It does
// not mutate seller_profiles directly and does not guess views/follower/sales
// semantics that are not reconstructable from current source data.
func RunCounterReconciliation(ctx context.Context, conn *sql.Conn, batchSize int, now time.Time) (map[string]any, error) {
	if conn == nil {
		return nil, errors.New("counter reconciliation requires a database connection")
	}
	if batchSize <= 0 || batchSize > 5000 {
		return nil, errors.New("counter reconciliation batch size must be between 1 and 5000")
	}
	var runID int64
	if err := conn.QueryRowContext(ctx, `INSERT INTO "counter_reconciliation_runs" ("startedAt", "status") VALUES ($1, 'RUNNING') RETURNING "id"`, now.UTC()).Scan(&runID); err != nil {
		return nil, fmt.Errorf("start counter reconciliation run: %w", err)
	}
	if _, err := conn.ExecContext(ctx, `DELETE FROM "counter_reconciliation_runs" WHERE "status" IN ('COMPLETED','FAILED') AND "startedAt" < $1::timestamp - INTERVAL '180 days'`, now.UTC()); err != nil {
		return nil, fmt.Errorf("prune old counter reconciliation runs: %w", err)
	}
	var sellersChecked, storesChecked, providersChecked, queued int64
	err := conn.QueryRowContext(ctx, `
		WITH rating_sources AS (
			SELECT r."sellerProfileId", r."score"::numeric AS score
			FROM "seller_ratings" r JOIN "users" u ON u."id" = r."raterId"
			LEFT JOIN "seller_profiles" rp ON rp."userId" = u."id"
			WHERE u."isActive" = TRUE AND (rp."id" IS NULL OR rp."suspended" = FALSE)
			UNION ALL
			SELECT r."sellerProfileId", r."score"::numeric FROM "service_reviews" r
			JOIN "users" u ON u."id" = r."raterId"
			LEFT JOIN "seller_profiles" rp ON rp."userId" = u."id"
			WHERE u."isActive" = TRUE AND (rp."id" IS NULL OR rp."suspended" = FALSE)
			UNION ALL
			SELECT r."sellerProfileId", r."score"::numeric FROM "store_reviews" r
			JOIN "users" u ON u."id" = r."raterId"
			LEFT JOIN "seller_profiles" rp ON rp."userId" = u."id"
			WHERE u."isActive" = TRUE AND (rp."id" IS NULL OR rp."suspended" = FALSE)
		), ratings AS (
			SELECT "sellerProfileId", COUNT(*)::integer AS total_count, ROUND(AVG(score), 2) AS avg_rating
			FROM rating_sources GROUP BY "sellerProfileId"
		), ads AS (
			SELECT "sellerProfileId", COUNT(*)::integer AS total_ads,
			       COUNT(*) FILTER (WHERE "status" = 'ACTIVE'::"AdStatus")::integer AS active_ads
			FROM "ads" WHERE "sellerProfileId" IS NOT NULL GROUP BY "sellerProfileId"
		), provider_counts AS (
			SELECT l."providerId",
			       COUNT(*) FILTER (WHERE r."status" = 'COMPLETED')::integer AS completed,
			       COUNT(*) FILTER (WHERE r."status" = 'REJECTED' OR (r."status" = 'CANCELLED' AND
		          (r."cancelledBy" = 'PROVIDER' OR (r."cancelledBy" IS NULL AND r."respondedAt" IS NOT NULL))))::integer AS unsuccessful
			FROM "service_listings" l JOIN "service_requests" r ON r."listingId" = l."id"
			GROUP BY l."providerId"
		), store_sales AS (
			SELECT s."storeId", COUNT(*)::integer AS total_sales, MAX(s."soldAt") AS last_sale_at
			FROM "sale_records" s
			WHERE s."storeId" IS NOT NULL
			  AND (s."refundedAmount" < s."totalPrice" OR (s."totalPrice" = 0 AND s."refundedAmount" = 0))
			GROUP BY s."storeId"
		), mismatches AS (
			SELECT sp."id", 'SELLER_RATING'::text AS kind
			FROM "seller_profiles" sp LEFT JOIN ratings r ON r."sellerProfileId" = sp."id"
			WHERE sp."totalRatings" <> COALESCE(r.total_count, 0)
			   OR sp."averageRating" <> COALESCE(r.avg_rating, 0)
			UNION ALL
			SELECT sp."id", 'SELLER_AD_COUNTS'::text
			FROM "seller_profiles" sp LEFT JOIN ads a ON a."sellerProfileId" = sp."id"
			WHERE sp."totalAds" <> COALESCE(a.total_ads, 0)
			   OR sp."activeAds" <> COALESCE(a.active_ads, 0)
			UNION ALL
			SELECT pd."id", 'SERVICE_PROVIDER'::text
			FROM "service_provider_details" pd LEFT JOIN provider_counts pc ON pc."providerId" = pd."id"
			WHERE pd."completedRequestsCount" <> COALESCE(pc.completed, 0)
			   OR pd."fulfillmentRate" IS DISTINCT FROM CASE
			      WHEN COALESCE(pc.completed, 0) + COALESCE(pc.unsuccessful, 0) = 0 THEN NULL
			      ELSE ROUND(pc.completed::numeric * 100 / (pc.completed + pc.unsuccessful), 2)
			   END
			UNION ALL
			SELECT st."id", 'STORE_SALES'::text
			FROM "store_details" st
			LEFT JOIN store_sales ss ON ss."storeId" = st."id"
			LEFT JOIN "sales_stats_cache" cache ON cache."storeId" = st."id"
			WHERE cache."id" IS NULL
			   OR cache."totalSales" <> COALESCE(ss.total_sales, 0)
			   OR cache."lastSaleAt" IS DISTINCT FROM ss.last_sale_at
		), limited AS (
			SELECT * FROM mismatches ORDER BY kind, id LIMIT $1
		), queued_rows AS (
			INSERT INTO "aggregation_dirty_entities" ("id", "kind", "entityId", "createdAt", "updatedAt")
			SELECT 'agg_' || md5(kind || ':' || id), kind, id, NOW(), NOW() FROM limited
			ON CONFLICT ("kind", "entityId") DO UPDATE SET "updatedAt" = NOW()
			RETURNING "kind", "entityId"
		)
		SELECT
		  (SELECT COUNT(*) FROM "seller_profiles"),
		  (SELECT COUNT(*) FROM "store_details"),
		  (SELECT COUNT(*) FROM "service_provider_details"),
		  (SELECT COUNT(*) FROM queued_rows)
	`, batchSize).Scan(&sellersChecked, &storesChecked, &providersChecked, &queued)
	if err != nil {
		_, _ = conn.ExecContext(context.Background(), `UPDATE "counter_reconciliation_runs" SET "status"='FAILED', "lastError"=$2, "completedAt"=NOW() WHERE "id"=$1`, runID, truncate(err.Error(), 900))
		return nil, fmt.Errorf("find and enqueue counter mismatches: %w", err)
	}
	_, err = conn.ExecContext(ctx, `UPDATE "counter_reconciliation_runs" SET "status"='COMPLETED', "sellerProfilesChecked"=$2, "storeDetailsChecked"=$3, "serviceProvidersChecked"=$4, "aggregateEntitiesQueued"=$5, "completedAt"=$6 WHERE "id"=$1`, runID, sellersChecked, storesChecked, providersChecked, queued, now.UTC())
	if err != nil {
		return nil, fmt.Errorf("complete counter reconciliation run: %w", err)
	}
	return map[string]any{"runId": runID, "sellerProfilesChecked": sellersChecked, "storeDetailsChecked": storesChecked, "serviceProvidersChecked": providersChecked, "aggregateEntitiesQueued": queued, "batchLimit": batchSize}, nil
}

// RunConversationRetention archives stale conversations for both participants.
// It preserves messages and attachments; only the existing per-user archive
// marker is set. The caller controls retention days by validated config.
func RunConversationRetention(ctx context.Context, conn *sql.Conn, retentionDays, batchSize int, now time.Time) (map[string]any, error) {
	if conn == nil {
		return nil, errors.New("conversation retention requires a database connection")
	}
	if retentionDays < 30 || retentionDays > 3650 || batchSize < 1 || batchSize > 5000 {
		return nil, errors.New("conversation retention requires 30..3650 days and batch size 1..5000")
	}
	var conversationsArchived, participantSettingsUpdated int64
	err := conn.QueryRowContext(ctx, `
		WITH stale AS (
			SELECT c."id" FROM "conversations" c
			WHERE c."retentionArchivedAt" IS NULL
			  AND c."updatedAt" < $1::timestamp - ($2 * INTERVAL '1 day')
			  AND NOT EXISTS (
			    SELECT 1 FROM "conversation_user_settings" pinned
			    WHERE pinned."conversationId" = c."id"
			      AND pinned."pinnedAt" IS NOT NULL
			      AND pinned."deletedAt" IS NULL
			  )
			ORDER BY c."updatedAt" ASC, c."id" ASC
			LIMIT $3 FOR UPDATE SKIP LOCKED
		), marked AS (
			UPDATE "conversations" c SET "retentionArchivedAt" = $1
			FROM stale WHERE c."id" = stale."id"
			RETURNING c."id"
		), settings AS (
			UPDATE "conversation_user_settings" s
			SET "archivedAt" = COALESCE(s."archivedAt", $1), "updatedAt" = $1
			FROM marked m
			WHERE s."conversationId" = m."id" AND s."deletedAt" IS NULL
			RETURNING s."id"
		)
		SELECT (SELECT COUNT(*) FROM marked), (SELECT COUNT(*) FROM settings)
	`, now.UTC(), retentionDays, batchSize).Scan(&conversationsArchived, &participantSettingsUpdated)
	if err != nil {
		return nil, fmt.Errorf("archive stale conversations: %w", err)
	}
	return map[string]any{"conversationsArchived": conversationsArchived, "participantSettingsUpdated": participantSettingsUpdated, "retentionDays": retentionDays, "messagesDeleted": 0}, nil
}

// RunCouponExpiry marks elapsed coupons inactive in bounded batches. The
// original dates and usage history are retained; checkout continues to reject
// expired coupons independently as a final guard.
func RunCouponExpiry(ctx context.Context, conn *sql.Conn, batchSize int, now time.Time) (map[string]any, error) {
	if conn == nil {
		return nil, errors.New("coupon expiry requires a database connection")
	}
	if batchSize < 1 || batchSize > 5000 {
		return nil, errors.New("coupon expiry batch size must be between 1 and 5000")
	}
	result, err := conn.ExecContext(ctx, `
		WITH expired AS (
			SELECT "id" FROM "coupons"
			WHERE "isActive" = TRUE AND "endsAt" IS NOT NULL AND "endsAt" <= $1
			ORDER BY "endsAt" ASC, "id" ASC LIMIT $2 FOR UPDATE SKIP LOCKED
		)
		UPDATE "coupons" c SET "isActive" = FALSE, "updatedAt" = $1
		FROM expired WHERE c."id" = expired."id"
	`, now.UTC(), batchSize)
	if err != nil {
		return nil, fmt.Errorf("deactivate expired coupons: %w", err)
	}
	rows, _ := result.RowsAffected()
	return map[string]any{"couponsDeactivated": rows}, nil
}

func truncate(value string, max int) string {
	if len(value) > max {
		return value[:max]
	}
	return value
}
