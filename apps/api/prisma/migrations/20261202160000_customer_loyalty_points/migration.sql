-- Loyalty points: 1 point per 10 currency units collected (net of refunds).
-- Derived value, refreshed by recomputeCustomer; backfilled here for existing customers.
ALTER TABLE "sales_customers" ADD COLUMN "loyaltyPoints" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "sales_customers" ADD CONSTRAINT "sales_customers_loyaltyPoints_check" CHECK ("loyaltyPoints" >= 0);
UPDATE "sales_customers"
SET "loyaltyPoints" = GREATEST(FLOOR(("totalSpent" - "totalDue") / 10), 0)::INTEGER;
