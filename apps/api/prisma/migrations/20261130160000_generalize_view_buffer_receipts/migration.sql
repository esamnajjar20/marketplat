-- The shared view buffer now writes ads, products, stores, and service listings.
-- Preserve historical values and retain adCount during the coordinated rollout
-- so an older API/worker instance can still write its legacy receipt shape.
ALTER TABLE "view_buffer_flush_batches" ADD COLUMN "entityCount" INTEGER NOT NULL DEFAULT 0;
UPDATE "view_buffer_flush_batches" SET "entityCount" = "adCount";
