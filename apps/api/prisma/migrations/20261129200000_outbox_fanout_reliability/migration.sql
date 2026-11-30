-- Independent durable state for notification fan-out.
-- Keeps Outbox event processing and read-side publication retries isolated.
ALTER TABLE "outbox_events"
  ADD COLUMN "notificationFanoutAttempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "notificationFanoutAvailableAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN "notificationFanoutCursor" TEXT,
  ADD COLUMN "notificationFanoutDeadLetterAt" TIMESTAMP(3),
  ADD COLUMN "notificationFanoutLastError" VARCHAR(1000);

CREATE INDEX "outbox_events_fanout_due_idx"
  ON "outbox_events" ("notificationFanoutDeadLetterAt", "notificationFanoutAvailableAt", "processedAt", "createdAt");

-- Prefix/keyset lookup used by Go and Express fan-out paging.
CREATE INDEX "notifications_idempotency_key_pattern_idx"
  ON "notifications" ("idempotencyKey" text_pattern_ops)
  WHERE "idempotencyKey" IS NOT NULL;
