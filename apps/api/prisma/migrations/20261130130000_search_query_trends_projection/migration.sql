ALTER TABLE "search_suggestion_index_state"
  ADD COLUMN "trendingRows" BIGINT NOT NULL DEFAULT 0;

ALTER TABLE "search_suggestion_index_state"
  ADD CONSTRAINT "search_suggestion_index_state_trending_rows_check"
  CHECK ("trendingRows" >= 0);

-- Rebuildable, privacy-filtered search trends used only as a low-priority
-- autocomplete source. A term is exposed only after five distinct sessions
-- searched it in the rolling 14-day window. Raw event rows remain canonical.
CREATE MATERIALIZED VIEW "search_query_trends_mv" AS
WITH normalized_queries AS (
  SELECT
    lower(arabic_normalize(btrim("metadata" ->> 'q'))) AS "normalizedValue",
    btrim("metadata" ->> 'q') AS "displayValue",
    "sessionId"
  FROM "analytics_events"
  WHERE "event" = 'SEARCH'::"AnalyticsEventType"
    AND "createdAt" >= NOW() - INTERVAL '14 days'
    AND "metadata" IS NOT NULL
    AND jsonb_typeof("metadata") = 'object'
    AND "metadata" ? 'q'
    AND "sessionId" <> ''
    AND length(btrim("metadata" ->> 'q')) BETWEEN 2 AND 64
    -- Search phrases can contain personal or identifying data. Keep the
    -- public suggestion projection conservative: no email, URL, or phone-only
    -- values, and no control characters.
    AND position('@' IN ("metadata" ->> 'q')) = 0
    AND ("metadata" ->> 'q') !~* '(https?://|www\.)'
    AND btrim("metadata" ->> 'q') !~ '^[+()0-9 .-]{7,}$'
    AND btrim("metadata" ->> 'q') !~ '[[:cntrl:]]'
), grouped_queries AS (
  SELECT
    "normalizedValue",
    min("displayValue") AS "displayValue",
    count(DISTINCT "sessionId")::bigint AS "searchCount"
  FROM normalized_queries
  WHERE "normalizedValue" <> ''
  GROUP BY "normalizedValue"
  HAVING count(DISTINCT "sessionId") >= 5
)
SELECT "normalizedValue", "displayValue", "searchCount"
FROM grouped_queries
WITH NO DATA;

-- The unique index is required for REFRESH MATERIALIZED VIEW CONCURRENTLY.
CREATE UNIQUE INDEX "search_query_trends_mv_normalized_unique_idx"
  ON "search_query_trends_mv" ("normalizedValue");
CREATE INDEX "search_query_trends_mv_prefix_idx"
  ON "search_query_trends_mv" ("normalizedValue" text_pattern_ops);
CREATE INDEX "search_query_trends_mv_prefix_popularity_idx"
  ON "search_query_trends_mv" ("normalizedValue" text_pattern_ops, "searchCount" DESC);

COMMENT ON MATERIALIZED VIEW "search_query_trends_mv" IS
  'Privacy-filtered normalized popular search phrases; only terms observed in five or more distinct sessions during the last 14 days are exposed to autocomplete.';
