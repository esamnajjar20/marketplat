-- Go-owned durable background jobs for the remaining platform operations.
-- All queues use PostgreSQL to avoid introducing another billed service.

CREATE TABLE IF NOT EXISTS "go_notification_jobs" (
  "id" TEXT PRIMARY KEY,
  "jobType" VARCHAR(24) NOT NULL,
  "userId" TEXT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "payload" JSONB NOT NULL,
  "dedupeKey" VARCHAR(240),
  "availableAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "lockedAt" TIMESTAMP(3),
  "lockedBy" VARCHAR(120),
  "completedAt" TIMESTAMP(3),
  "deadLetterAt" TIMESTAMP(3),
  "lastError" VARCHAR(1000),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "go_notification_jobs_type_check" CHECK ("jobType" IN ('PUSH', 'EMAIL_FALLBACK')),
  CONSTRAINT "go_notification_jobs_attempts_check" CHECK ("attempts" >= 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS "go_notification_jobs_dedupe_key_key"
  ON "go_notification_jobs"("dedupeKey") WHERE "dedupeKey" IS NOT NULL AND "completedAt" IS NULL AND "deadLetterAt" IS NULL;
CREATE INDEX IF NOT EXISTS "go_notification_jobs_due_idx"
  ON "go_notification_jobs"("availableAt", "createdAt")
  WHERE "completedAt" IS NULL AND "deadLetterAt" IS NULL;
CREATE INDEX IF NOT EXISTS "go_notification_jobs_lease_idx"
  ON "go_notification_jobs"("lockedAt")
  WHERE "completedAt" IS NULL AND "deadLetterAt" IS NULL AND "lockedAt" IS NOT NULL;

CREATE TABLE IF NOT EXISTS "go_notification_delivery_targets" (
  "id" TEXT PRIMARY KEY,
  "jobId" TEXT NOT NULL REFERENCES "go_notification_jobs"("id") ON DELETE CASCADE,
  "channel" VARCHAR(16) NOT NULL,
  "targetId" TEXT NOT NULL,
  "status" VARCHAR(16) NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "availableAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lockedAt" TIMESTAMP(3),
  "lockedBy" VARCHAR(120),
  "processedAt" TIMESTAMP(3),
  "lastError" VARCHAR(1000),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "go_notification_delivery_channel_check" CHECK ("channel" IN ('WEB_PUSH', 'FCM')),
  CONSTRAINT "go_notification_delivery_status_check" CHECK ("status" IN ('PENDING', 'SENT', 'GONE', 'FAILED')),
  UNIQUE ("jobId", "channel", "targetId")
);
CREATE INDEX IF NOT EXISTS "go_notification_delivery_due_idx"
  ON "go_notification_delivery_targets"("availableAt", "createdAt") WHERE "status" = 'PENDING';
CREATE INDEX IF NOT EXISTS "go_notification_delivery_lease_idx"
  ON "go_notification_delivery_targets"("lockedAt") WHERE "status" = 'PENDING' AND "lockedAt" IS NOT NULL;

ALTER TABLE "failed_background_tasks"
  ADD COLUMN IF NOT EXISTS "attempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "nextAttemptAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "lockedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "lockedBy" VARCHAR(120),
  ADD COLUMN IF NOT EXISTS "lastAttemptAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "replayStatus" VARCHAR(16) NOT NULL DEFAULT 'UNATTEMPTED',
  ADD COLUMN IF NOT EXISTS "replayError" VARCHAR(1000);
CREATE INDEX IF NOT EXISTS "failed_background_tasks_replay_idx"
  ON "failed_background_tasks"("nextAttemptAt", "createdAt")
  WHERE "resolved" = FALSE AND "replayStatus" IN ('UNATTEMPTED', 'RETRY');

CREATE TABLE IF NOT EXISTS "admin_stats_snapshots" (
  "snapshotKey" VARCHAR(64) PRIMARY KEY,
  "payload" JSONB NOT NULL,
  "computedAt" TIMESTAMP(3) NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS "admin_trend_snapshots" (
  "day" DATE NOT NULL,
  "kind" VARCHAR(16) NOT NULL,
  "count" BIGINT NOT NULL,
  "computedAt" TIMESTAMP(3) NOT NULL,
  PRIMARY KEY ("day", "kind"),
  CONSTRAINT "admin_trend_snapshots_kind_check" CHECK ("kind" IN ('users', 'ads', 'reports'))
);
CREATE INDEX IF NOT EXISTS "admin_trend_snapshots_day_idx" ON "admin_trend_snapshots"("day" DESC);

CREATE TABLE IF NOT EXISTS "counter_reconciliation_runs" (
  "id" BIGSERIAL PRIMARY KEY,
  "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completedAt" TIMESTAMP(3),
  "sellerProfilesChecked" INTEGER NOT NULL DEFAULT 0,
  "storeDetailsChecked" INTEGER NOT NULL DEFAULT 0,
  "serviceProvidersChecked" INTEGER NOT NULL DEFAULT 0,
  "aggregateEntitiesQueued" INTEGER NOT NULL DEFAULT 0,
  "status" VARCHAR(16) NOT NULL DEFAULT 'RUNNING',
  "lastError" VARCHAR(1000)
);

ALTER TABLE "conversations"
  ADD COLUMN IF NOT EXISTS "retentionArchivedAt" TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "conversations_retention_idx"
  ON "conversations"("updatedAt", "id") WHERE "retentionArchivedAt" IS NULL;

CREATE TABLE IF NOT EXISTS "marketplace_order_expiry_jobs" (
  "orderId" TEXT PRIMARY KEY REFERENCES "marketplace_orders"("id") ON DELETE CASCADE,
  "availableAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "lockedAt" TIMESTAMP(3),
  "lockedBy" VARCHAR(120),
  "completedAt" TIMESTAMP(3),
  "deadLetterAt" TIMESTAMP(3),
  "lastError" VARCHAR(1000),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "marketplace_order_expiry_jobs_due_idx"
  ON "marketplace_order_expiry_jobs"("availableAt", "createdAt")
  WHERE "completedAt" IS NULL AND "deadLetterAt" IS NULL;

