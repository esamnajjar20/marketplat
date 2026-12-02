-- Durable encrypted email delivery queue consumed by the Go worker.
-- Message contents (including one-time authentication links) are encrypted
-- by the API before insertion; the worker decrypts only in memory.
CREATE TABLE IF NOT EXISTS "email_outbox" (
  "id" TEXT NOT NULL,
  "idempotencyKey" VARCHAR(64) NOT NULL,
  "payload" BYTEA NOT NULL,
  "status" VARCHAR(16) NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "availableAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lockedAt" TIMESTAMP(3),
  "lockedBy" VARCHAR(100),
  "sentAt" TIMESTAMP(3),
  "deadLetterAt" TIMESTAMP(3),
  "lastError" VARCHAR(1000),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "email_outbox_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "email_outbox_status_check" CHECK ("status" IN ('PENDING', 'SENT', 'DEAD'))
);
CREATE UNIQUE INDEX IF NOT EXISTS "email_outbox_idempotencyKey_key" ON "email_outbox"("idempotencyKey");
-- Keep queue indexes small: only pending jobs participate in claims/lease
-- recovery, and only dead rows participate in retention cleanup.
CREATE INDEX IF NOT EXISTS "email_outbox_due_idx"
  ON "email_outbox"("availableAt", "createdAt")
  WHERE "status" = 'PENDING';
CREATE INDEX IF NOT EXISTS "email_outbox_locked_idx"
  ON "email_outbox"("lockedAt")
  WHERE "status" = 'PENDING' AND "lockedAt" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "email_outbox_dead_idx"
  ON "email_outbox"("deadLetterAt", "createdAt")
  WHERE "status" = 'DEAD' AND "deadLetterAt" IS NOT NULL;
