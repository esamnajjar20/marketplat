-- Durable, retryable outbound webhook delivery queue. Only an allowlisted
-- projection of completed outbox events is stored; the source payload is not
-- copied to this table.
CREATE TABLE "webhook_deliveries" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "eventId" TEXT NOT NULL,
  "eventType" VARCHAR(80) NOT NULL,
  "aggregateType" VARCHAR(80) NOT NULL,
  "aggregateId" VARCHAR(128) NOT NULL,
  "payload" JSONB NOT NULL,
  "status" VARCHAR(16) NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "nextAttemptAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lockedAt" TIMESTAMPTZ(3),
  "leaseToken" UUID,
  "lastError" VARCHAR(1000),
  "responseStatus" INTEGER,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deliveredAt" TIMESTAMPTZ(3),
  CONSTRAINT "webhook_deliveries_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "webhook_deliveries_event_id_key" UNIQUE ("eventId"),
  CONSTRAINT "webhook_deliveries_status_check" CHECK ("status" IN ('PENDING', 'PROCESSING', 'DELIVERED', 'DEAD')),
  CONSTRAINT "webhook_deliveries_attempts_check" CHECK ("attempts" >= 0),
  CONSTRAINT "webhook_deliveries_response_status_check" CHECK ("responseStatus" IS NULL OR ("responseStatus" BETWEEN 100 AND 599))
);

CREATE INDEX "webhook_deliveries_status_next_attempt_idx"
  ON "webhook_deliveries" ("status", "nextAttemptAt");
CREATE INDEX "webhook_deliveries_status_locked_at_idx"
  ON "webhook_deliveries" ("status", "lockedAt");
CREATE INDEX "webhook_deliveries_created_at_idx"
  ON "webhook_deliveries" ("createdAt");

CREATE INDEX "direct_upload_intents_status_expires_at_idx"
  ON "direct_upload_intents" ("status", "expiresAt");


-- Supports the bounded projection scan without reading every completed event.
CREATE INDEX "outbox_events_webhook_projection_idx"
  ON "outbox_events" ("processedAt", "eventType", "createdAt");
