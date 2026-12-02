-- Store coupons redeemed at POS checkout.
CREATE TABLE "coupons" (
  "id" TEXT NOT NULL,
  "storeId" TEXT NOT NULL,
  "code" VARCHAR(32) NOT NULL,
  "description" VARCHAR(200),
  "discountType" "DiscountType" NOT NULL,
  "discountValue" DECIMAL(10,2) NOT NULL,
  "minPurchase" DECIMAL(10,2),
  "startsAt" TIMESTAMP(3),
  "endsAt" TIMESTAMP(3),
  "maxUses" INTEGER,
  "usageCount" INTEGER NOT NULL DEFAULT 0,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "coupons_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "coupons_discountValue_check" CHECK ("discountValue" > 0),
  CONSTRAINT "coupons_percentage_check" CHECK ("discountType" <> 'PERCENTAGE' OR "discountValue" <= 100),
  CONSTRAINT "coupons_usage_check" CHECK ("usageCount" >= 0)
);
CREATE UNIQUE INDEX "coupons_storeId_code_key" ON "coupons"("storeId", "code");
CREATE INDEX "coupons_storeId_isActive_idx" ON "coupons"("storeId", "isActive");
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_storeId_fkey"
  FOREIGN KEY ("storeId") REFERENCES "store_details"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "sale_records"
  ADD COLUMN "couponId" TEXT,
  ADD COLUMN "couponCode" TEXT,
  ADD COLUMN "couponDiscount" DECIMAL(10,2) NOT NULL DEFAULT 0;
ALTER TABLE "sale_records" ADD CONSTRAINT "sale_records_couponId_fkey"
  FOREIGN KEY ("couponId") REFERENCES "coupons"("id") ON DELETE SET NULL ON UPDATE CASCADE;
