-- Partial index for pending push-dispatch metrics.
-- Keep this as the only statement in its migration for CONCURRENTLY.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "notification_push_dispatches_metrics_pending_idx"
  ON "notification_push_dispatches" ("createdAt")
  WHERE "processedAt" IS NULL AND "deadLetterAt" IS NULL;
