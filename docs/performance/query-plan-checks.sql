-- Run only against staging or a read replica with representative data.
-- Replace the sample IDs with real IDs. EXPLAIN ANALYZE executes the SELECT.
-- READ ONLY prevents accidental writes during this diagnostic session.
BEGIN READ ONLY;

-- Store analytics: top active products by views.
EXPLAIN (ANALYZE, BUFFERS, VERBOSE, FORMAT TEXT)
SELECT id, name, views, images
FROM products
WHERE "storeId" = 'REPLACE_WITH_STORE_ID'
  AND status = 'ACTIVE'::"ProductStatus"
ORDER BY views DESC
LIMIT 5;

-- Provider analytics: top active service listings by views.
EXPLAIN (ANALYZE, BUFFERS, VERBOSE, FORMAT TEXT)
SELECT id, title, views
FROM service_listings
WHERE "providerId" = 'REPLACE_WITH_PROVIDER_ID'
  AND status = 'ACTIVE'::"ServiceListingStatus"
ORDER BY views DESC
LIMIT 5;

-- Check whether existing indexes are being used. Stats reset on restart or
-- explicit reset; inspect uptime before interpreting idx_scan = 0.
SELECT schemaname, relname AS table_name, indexrelname AS index_name,
       idx_scan, idx_tup_read, idx_tup_fetch
FROM pg_stat_user_indexes
WHERE relname IN ('products', 'service_listings')
ORDER BY relname, idx_scan DESC;

-- If pg_stat_statements is enabled, identify the actual expensive normalized
-- queries rather than adding an index based solely on the ORM query shape.
SELECT calls, round(mean_exec_time::numeric, 2) AS mean_ms,
       round(total_exec_time::numeric, 2) AS total_ms,
       rows, shared_blks_hit, shared_blks_read, left(query, 500) AS query
FROM pg_stat_statements
WHERE query ILIKE '%products%'
   OR query ILIKE '%service_listings%'
   OR query ILIKE '%COUNT(*)::bigint AS count%'
   OR (query ILIKE '%UNION ALL%' AND (query ILIKE '%store_details%' OR query ILIKE '%ads%'))
ORDER BY total_exec_time DESC
LIMIT 40;

-- Search's exact-count half of the UNION query is intentionally kept for API
-- pagination compatibility. Use this focused view to confirm whether it is
-- the dominant cost before considering a contract change to hasMore/approximate
-- counts. The API's five-second result cache should reduce repeated work; this
-- query verifies the real cache effectiveness and DB cost after deployment.
SELECT calls, round(mean_exec_time::numeric, 2) AS mean_ms,
       round(total_exec_time::numeric, 2) AS total_ms, rows,
       shared_blks_hit, shared_blks_read, left(query, 700) AS query
FROM pg_stat_statements
WHERE query ILIKE '%COUNT(*)::bigint AS count%'
ORDER BY total_exec_time DESC
LIMIT 10;

ROLLBACK;

-- Candidate indexes only; do NOT execute until the plans above show a benefit
-- and write amplification / index size are acceptable:
-- CREATE INDEX CONCURRENTLY idx_products_store_status_views_desc
--   ON products ("storeId", status, views DESC, id);
-- CREATE INDEX CONCURRENTLY idx_service_listings_provider_status_views_desc
--   ON service_listings ("providerId", status, views DESC, id);
