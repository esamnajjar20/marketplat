-- Loyalty redemption at POS checkout. The customer balance is derived:
-- earned points minus the sum of sale_records.loyaltyPointsRedeemed.
ALTER TABLE "sale_records"
  ADD COLUMN "loyaltyPointsRedeemed" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "loyaltyDiscount" DECIMAL(10,2) NOT NULL DEFAULT 0;
ALTER TABLE "sale_records" ADD CONSTRAINT "sale_records_loyaltyPointsRedeemed_check"
  CHECK ("loyaltyPointsRedeemed" >= 0);
