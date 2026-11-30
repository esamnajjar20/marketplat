-- Partial index for pending notification fan-out metrics.
-- Keep this as the only statement in its migration for CONCURRENTLY.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "outbox_events_metrics_fanout_pending_idx"
  ON "outbox_events" ("processedAt")
  WHERE "processedAt" IS NOT NULL
    AND "notificationsPublishedAt" IS NULL
    AND "notificationFanoutDeadLetterAt" IS NULL;
