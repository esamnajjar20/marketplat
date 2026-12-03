-- Single statement on purpose: CONCURRENTLY must not share a transaction/script.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "users_name_trgm_idx"
  ON "users" USING GIN ("name" gin_trgm_ops);
