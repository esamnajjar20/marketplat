-- Service scheduling controls: provider time-off, daily booking cap,
-- appointment reminder/review markers, optional deposit.
ALTER TABLE "service_provider_details" ADD COLUMN "maxAppointmentsPerDay" INTEGER;
ALTER TABLE "service_listings" ADD COLUMN "depositAmount" DECIMAL(10,2);
ALTER TABLE "appointments"
  ADD COLUMN "reminderSentAt" TIMESTAMP(3),
  ADD COLUMN "reviewRequestedAt" TIMESTAMP(3),
  ADD COLUMN "depositAmount" DECIMAL(10,2),
  ADD COLUMN "depositPaidAt" TIMESTAMP(3);

ALTER TABLE "service_provider_details"
  ADD CONSTRAINT "service_provider_details_maxAppointmentsPerDay_check"
  CHECK ("maxAppointmentsPerDay" IS NULL OR "maxAppointmentsPerDay" BETWEEN 1 AND 100);

CREATE TABLE "provider_time_off" (
  "id" TEXT NOT NULL,
  "providerId" TEXT NOT NULL,
  "startDate" DATE NOT NULL,
  "endDate" DATE NOT NULL,
  "reason" VARCHAR(200),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "provider_time_off_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "provider_time_off_range_check" CHECK ("endDate" >= "startDate")
);
CREATE INDEX "provider_time_off_providerId_startDate_endDate_idx"
  ON "provider_time_off"("providerId", "startDate", "endDate");
ALTER TABLE "provider_time_off"
  ADD CONSTRAINT "provider_time_off_providerId_fkey"
  FOREIGN KEY ("providerId") REFERENCES "service_provider_details"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Reminder/review scans only touch rows still needing a marker.
CREATE INDEX "appointments_reminder_due_idx"
  ON "appointments"("scheduledStart") WHERE "status" = 'SCHEDULED' AND "reminderSentAt" IS NULL;
CREATE INDEX "appointments_review_due_idx"
  ON "appointments"("scheduledEnd") WHERE "status" = 'COMPLETED' AND "reviewRequestedAt" IS NULL;

-- Seller quick replies (chat templates).
CREATE TABLE "quick_replies" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "title" VARCHAR(60) NOT NULL,
  "body" VARCHAR(500) NOT NULL,
  "sortOrder" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "quick_replies_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "quick_replies_userId_sortOrder_createdAt_idx" ON "quick_replies"("userId", "sortOrder", "createdAt");
ALTER TABLE "quick_replies"
  ADD CONSTRAINT "quick_replies_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
