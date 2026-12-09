-- Per-seller invoice numbering. Existing invoice numbers are NOT changed.
-- 1) New counter table, seeded from the highest existing number per seller/year.
CREATE TABLE "seller_invoice_counters" (
  "sellerId" TEXT NOT NULL,
  "year" INTEGER NOT NULL,
  "nextValue" INTEGER NOT NULL DEFAULT 1,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "seller_invoice_counters_pkey" PRIMARY KEY ("sellerId", "year")
);

INSERT INTO "seller_invoice_counters" ("sellerId", "year", "nextValue", "updatedAt")
SELECT
  "sellerId",
  split_part("invoiceNumber", '-', 2)::int AS yr,
  MAX(split_part("invoiceNumber", '-', 3)::int) + 1,
  CURRENT_TIMESTAMP
FROM "sale_records"
WHERE "invoiceNumber" ~ '^INV-[0-9]{4}-[0-9]+$'
GROUP BY "sellerId", split_part("invoiceNumber", '-', 2)::int;

-- 2) Uniqueness moves from global to (sellerId, invoiceNumber). Every existing
-- row already satisfies it because it was globally unique.
DROP INDEX IF EXISTS "sale_records_invoiceNumber_key";
CREATE UNIQUE INDEX "sale_records_sellerId_invoiceNumber_key" ON "sale_records"("sellerId", "invoiceNumber");
DROP INDEX IF EXISTS "sale_records_sellerId_invoiceNumber_idx";
