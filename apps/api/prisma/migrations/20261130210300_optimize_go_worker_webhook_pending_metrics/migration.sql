-- Partial index for pending webhook-delivery metrics.
-- Keep this as the only statement in its migration for CONCURRENTLY.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "webhook_deliveries_metrics_pending_idx"
  ON "webhook_deliveries" ("createdAt")
  WHERE "status" = 'PENDING';
