-- Persistent per-user cooldown for the native Go unread-notification email fallback.
-- This avoids a second Redis dependency and keeps rate-limit claims atomic across
-- multiple Go worker instances.
CREATE TABLE IF NOT EXISTS "notification_email_fallback_limits" (
  "userId" TEXT NOT NULL,
  "nextAllowedAt" TIMESTAMP(3) NOT NULL,
  "claimToken" VARCHAR(64),
  "claimUntil" TIMESTAMP(3),
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "notification_email_fallback_limits_pkey" PRIMARY KEY ("userId"),
  CONSTRAINT "notification_email_fallback_limits_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

