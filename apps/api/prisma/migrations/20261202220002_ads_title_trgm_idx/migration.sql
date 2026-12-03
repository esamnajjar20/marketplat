-- Single statement on purpose: CONCURRENTLY must not share a transaction/script.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "ads_title_trgm_idx"
  ON "ads" USING GIN ("title" gin_trgm_ops);
