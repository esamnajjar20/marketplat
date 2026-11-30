-- Rebuildable co-view affinity projection for detail-page recommendations.
-- Raw analytics_events remain the source of truth. The projection stores only
-- item-to-item aggregates; it never stores user IDs or session IDs.
CREATE MATERIALIZED VIEW "recommendation_item_affinity_mv" AS
WITH view_events AS (
  SELECT
    e."sessionId",
    e."createdAt",
    CASE e."event"
      WHEN 'AD_VIEW'::"AnalyticsEventType" THEN 'AD'
      WHEN 'PRODUCT_VIEW'::"AnalyticsEventType" THEN 'PRODUCT'
      WHEN 'SERVICE_VIEW'::"AnalyticsEventType" THEN 'SERVICE_LISTING'
      ELSE NULL
    END AS "entityType",
    CASE e."event"
      WHEN 'AD_VIEW'::"AnalyticsEventType" THEN e."metadata" ->> 'adId'
      WHEN 'PRODUCT_VIEW'::"AnalyticsEventType" THEN e."metadata" ->> 'productId'
      WHEN 'SERVICE_VIEW'::"AnalyticsEventType" THEN e."metadata" ->> 'serviceListingId'
      ELSE NULL
    END AS "entityId"
  FROM "analytics_events" e
  WHERE e."event" IN (
    'AD_VIEW'::"AnalyticsEventType",
    'PRODUCT_VIEW'::"AnalyticsEventType",
    'SERVICE_VIEW'::"AnalyticsEventType"
  )
    AND e."createdAt" >= NOW() - INTERVAL '30 days'
    AND e."sessionId" <> ''
    AND jsonb_typeof(e."metadata") = 'object'
), deduplicated_views AS (
  -- One row per entity per session; repeated refreshes of the same detail
  -- page must not inflate co-view counts within a single session.
  SELECT DISTINCT ON (v."sessionId", v."entityType", v."entityId")
    v."sessionId", v."createdAt", v."entityType", v."entityId"
  FROM view_events v
  WHERE v."entityType" IS NOT NULL
    AND v."entityId" IS NOT NULL
    AND btrim(v."entityId") <> ''
  ORDER BY v."sessionId", v."entityType", v."entityId", v."createdAt" DESC
), bounded_session_views AS (
  -- Bound pair generation so one unusually long session cannot dominate the
  -- refresh. The ten most recently viewed distinct items per type are enough
  -- to capture the short discovery path represented by a session.
  SELECT x."sessionId", x."createdAt", x."entityType", x."entityId"
  FROM (
    SELECT
      d.*,
      ROW_NUMBER() OVER (
        PARTITION BY d."sessionId", d."entityType"
        ORDER BY d."createdAt" DESC, d."entityId" ASC
      ) AS "sessionItemRank"
    FROM deduplicated_views d
  ) x
  WHERE x."sessionItemRank" <= 10
), directional_pairs AS (
  SELECT
    src."sessionId",
    src."entityType" AS "sourceType",
    src."entityId" AS "sourceId",
    dst."entityType" AS "relatedType",
    dst."entityId" AS "relatedId",
    GREATEST(src."createdAt", dst."createdAt") AS "lastCoViewedAt"
  FROM bounded_session_views src
  JOIN bounded_session_views dst
    ON dst."sessionId" = src."sessionId"
   AND dst."entityType" = src."entityType"
   AND dst."entityId" <> src."entityId"
   AND dst."createdAt" BETWEEN src."createdAt" - INTERVAL '30 minutes'
                             AND src."createdAt" + INTERVAL '30 minutes'
), aggregated_pairs AS (
  SELECT
    p."sourceType",
    p."sourceId",
    p."relatedType",
    p."relatedId",
    COUNT(DISTINCT p."sessionId")::bigint AS "coViewSessions",
    MAX(p."lastCoViewedAt") AS "lastCoViewedAt"
  FROM directional_pairs p
  GROUP BY p."sourceType", p."sourceId", p."relatedType", p."relatedId"
  HAVING COUNT(DISTINCT p."sessionId") >= 2
), ranked_pairs AS (
  SELECT
    a.*,
    ROW_NUMBER() OVER (
      PARTITION BY a."sourceType", a."sourceId", a."relatedType"
      ORDER BY a."coViewSessions" DESC, a."lastCoViewedAt" DESC, a."relatedId" ASC
    ) AS "relatedRank"
  FROM aggregated_pairs a
)
SELECT
  r."sourceType",
  r."sourceId",
  r."relatedType",
  r."relatedId",
  r."coViewSessions",
  r."lastCoViewedAt"
FROM ranked_pairs r
WHERE r."relatedRank" <= 40
WITH NO DATA;

-- The first index is required by REFRESH MATERIALIZED VIEW CONCURRENTLY.
CREATE UNIQUE INDEX "recommendation_item_affinity_mv_pair_unique_idx"
  ON "recommendation_item_affinity_mv" ("sourceType", "sourceId", "relatedType", "relatedId");
CREATE INDEX "recommendation_item_affinity_mv_lookup_idx"
  ON "recommendation_item_affinity_mv" ("sourceType", "sourceId", "relatedType", "coViewSessions" DESC, "lastCoViewedAt" DESC);

CREATE TABLE "recommendation_affinity_index_state" (
  "singletonId" INTEGER PRIMARY KEY CHECK ("singletonId" = 1),
  "refreshedAt" TIMESTAMPTZ,
  "indexedPairs" BIGINT NOT NULL DEFAULT 0 CHECK ("indexedPairs" >= 0),
  "lastDurationMs" BIGINT NOT NULL DEFAULT 0 CHECK ("lastDurationMs" >= 0),
  "lastError" VARCHAR(1000),
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO "recommendation_affinity_index_state" ("singletonId") VALUES (1);

COMMENT ON MATERIALIZED VIEW "recommendation_item_affinity_mv" IS
  'Rebuildable same-type item co-view relationships from distinct anonymous or authenticated sessions in the last 30 days. Contains aggregated item IDs only; no user or session identifiers.';
