-- Tighten the privacy filter for popular search suggestions. A phone number
-- can be embedded in otherwise normal-looking text (e.g. "call me 0599...")
-- and may use Arabic-Indic or Eastern Arabic digits, so checking only a
-- phone-only ASCII expression is insufficient. The projection is rebuilt
-- from canonical analytics_events and still exposes only aggregates seen in
-- at least five distinct sessions.
-- Disable reads of the old generation before dropping it. The API sees a
-- stale shared search-index timestamp and safely falls back to live catalog
-- queries until Go refreshes both projections again.
UPDATE "search_suggestion_index_state"
SET "refreshedAt" = NOW() - INTERVAL '31 minutes',
    "lastError" = NULL,
    "updatedAt" = NOW()
WHERE "singletonId" = 1;

DROP MATERIALIZED VIEW IF EXISTS "search_query_trends_mv";

CREATE MATERIALIZED VIEW "search_query_trends_mv" AS
WITH normalized_queries AS (
  SELECT
    lower(arabic_normalize(btrim(e."metadata" ->> 'q'))) AS "normalizedValue",
    btrim(e."metadata" ->> 'q') AS "displayValue",
    e."sessionId"
  FROM "analytics_events" e
  WHERE e."event" = 'SEARCH'::"AnalyticsEventType"
    AND e."createdAt" >= NOW() - INTERVAL '14 days'
    AND e."metadata" IS NOT NULL
    AND jsonb_typeof(e."metadata") = 'object'
    AND e."metadata" ? 'q'
    AND e."sessionId" <> ''
    AND length(btrim(e."metadata" ->> 'q')) BETWEEN 2 AND 64
    AND position('@' IN (e."metadata" ->> 'q')) = 0
    AND (e."metadata" ->> 'q') !~* '(https?://|www\.)'
    -- Normalize both Arabic-Indic (٠١٢٣٤٥٦٧٨٩) and Eastern Arabic
    -- (۰۱۲۳۴۵۶۷۸۹) digits before counting. Reject phone-like digit runs
    -- anywhere in a phrase, not only queries consisting entirely of digits.
    AND length(regexp_replace(
      translate(
        btrim(e."metadata" ->> 'q'),
        '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹',
        '01234567890123456789'
      ),
      '[^0-9]', '', 'g'
    )) < 7
    AND btrim(e."metadata" ->> 'q') !~ '[[:cntrl:]]'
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

CREATE UNIQUE INDEX "search_query_trends_mv_normalized_unique_idx"
  ON "search_query_trends_mv" ("normalizedValue");
CREATE INDEX "search_query_trends_mv_prefix_idx"
  ON "search_query_trends_mv" ("normalizedValue" text_pattern_ops);
CREATE INDEX "search_query_trends_mv_prefix_popularity_idx"
  ON "search_query_trends_mv" ("normalizedValue" text_pattern_ops, "searchCount" DESC);

COMMENT ON MATERIALIZED VIEW "search_query_trends_mv" IS
  'Privacy-filtered normalized search phrases seen in at least five distinct sessions in the rolling 14-day window; email, URL, control characters, and phrases containing seven or more ASCII/Arabic-Indic digits are excluded.';
