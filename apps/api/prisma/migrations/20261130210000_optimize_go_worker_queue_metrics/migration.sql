-- Partial index for unprocessed Outbox queue gauges.
-- Keep this as the only statement in its migration: PostgreSQL cannot run
-- CREATE INDEX CONCURRENTLY in a transaction block.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "outbox_events_metrics_pending_idx"
  ON "outbox_events" ("createdAt")
  WHERE "processedAt" IS NULL AND "deadLetterAt" IS NULL;
