-- Keep post-commit notification fan-out durable when Go owns Outbox processing.
-- Express-created events are considered published by default; Go explicitly
-- clears this marker when it commits one of the notification-producing event types.
ALTER TABLE "outbox_events"
  ADD COLUMN "notificationsPublishedAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP;

CREATE INDEX "outbox_events_notifications_published_created_idx"
  ON "outbox_events" ("notificationsPublishedAt", "availableAt", "createdAt");
