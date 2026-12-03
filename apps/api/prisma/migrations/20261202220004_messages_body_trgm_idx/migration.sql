-- Single statement on purpose: CONCURRENTLY must not share a transaction/script.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "messages_body_trgm_idx"
  ON "messages" USING GIN ("body" gin_trgm_ops)
  WHERE "deletedAt" IS NULL;
