-- Single statement on purpose: CONCURRENTLY must not share a transaction/script.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "service_listings_title_trgm_idx"
  ON "service_listings" USING GIN ("title" gin_trgm_ops);
