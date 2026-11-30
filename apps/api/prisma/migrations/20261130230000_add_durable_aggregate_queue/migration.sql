-- Durable coalescing queue for derived, eventually-consistent aggregates.
-- Every trigger runs in the same transaction as the source mutation.
CREATE TABLE "aggregation_dirty_entities" (
    "id" TEXT NOT NULL,
    "kind" VARCHAR(40) NOT NULL,
    "entityId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "aggregation_dirty_entities_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "aggregation_dirty_entities_kind_entityId_key"
    ON "aggregation_dirty_entities"("kind", "entityId");
CREATE INDEX "aggregation_dirty_entities_kind_updatedAt_idx"
    ON "aggregation_dirty_entities"("kind", "updatedAt");
CREATE INDEX "aggregation_dirty_entities_updatedAt_id_idx"
    ON "aggregation_dirty_entities"("updatedAt", "id");

ALTER TABLE "sales_stats_cache" ADD COLUMN "lastSaleAt" TIMESTAMP(3);

CREATE OR REPLACE FUNCTION marketplat_mark_aggregate_dirty(p_kind TEXT, p_entity_id TEXT)
RETURNS VOID AS $$
BEGIN
    IF p_entity_id IS NULL OR length(p_entity_id) = 0 THEN
        RETURN;
    END IF;
    INSERT INTO "aggregation_dirty_entities" ("id", "kind", "entityId", "createdAt", "updatedAt")
    VALUES ('agg_' || md5(p_kind || ':' || p_entity_id), p_kind, p_entity_id, NOW(), NOW())
    ON CONFLICT ("kind", "entityId")
    DO UPDATE SET "updatedAt" = NOW();
END;
$$ LANGUAGE plpgsql;

-- Seller rating aggregate: all three public review surfaces share the same
-- SellerProfile.averageRating/totalRatings projection.
CREATE OR REPLACE FUNCTION marketplat_queue_seller_rating_aggregate()
RETURNS TRIGGER AS $$
DECLARE
    old_seller_id TEXT;
    new_seller_id TEXT;
    store_row RECORD;
BEGIN
    IF TG_OP <> 'INSERT' THEN old_seller_id := OLD."sellerProfileId"; END IF;
    IF TG_OP <> 'DELETE' THEN new_seller_id := NEW."sellerProfileId"; END IF;

    IF old_seller_id IS NOT NULL THEN
        PERFORM marketplat_mark_aggregate_dirty('SELLER_RATING', old_seller_id);
        FOR store_row IN SELECT "id" FROM "store_details" WHERE "sellerProfileId" = old_seller_id LOOP
            PERFORM marketplat_mark_aggregate_dirty('STORE_SALES', store_row."id");
        END LOOP;
    END IF;
    IF new_seller_id IS NOT NULL AND new_seller_id IS DISTINCT FROM old_seller_id THEN
        PERFORM marketplat_mark_aggregate_dirty('SELLER_RATING', new_seller_id);
        FOR store_row IN SELECT "id" FROM "store_details" WHERE "sellerProfileId" = new_seller_id LOOP
            PERFORM marketplat_mark_aggregate_dirty('STORE_SALES', store_row."id");
        END LOOP;
    ELSIF new_seller_id IS NOT NULL AND old_seller_id IS NULL THEN
        PERFORM marketplat_mark_aggregate_dirty('SELLER_RATING', new_seller_id);
        FOR store_row IN SELECT "id" FROM "store_details" WHERE "sellerProfileId" = new_seller_id LOOP
            PERFORM marketplat_mark_aggregate_dirty('STORE_SALES', store_row."id");
        END LOOP;
    END IF;

    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER seller_ratings_queue_aggregate
AFTER INSERT OR UPDATE OR DELETE ON "seller_ratings"
FOR EACH ROW EXECUTE FUNCTION marketplat_queue_seller_rating_aggregate();
CREATE TRIGGER service_reviews_queue_aggregate
AFTER INSERT OR UPDATE OR DELETE ON "service_reviews"
FOR EACH ROW EXECUTE FUNCTION marketplat_queue_seller_rating_aggregate();
CREATE TRIGGER store_reviews_queue_aggregate
AFTER INSERT OR UPDATE OR DELETE ON "store_reviews"
FOR EACH ROW EXECUTE FUNCTION marketplat_queue_seller_rating_aggregate();

-- The public aggregate filters out inactive or suspended raters. Requeue
-- every seller they rated when that eligibility changes, not only when a
-- review row itself is inserted/updated/deleted.
CREATE OR REPLACE FUNCTION marketplat_queue_ratings_by_rater(p_user_id TEXT)
RETURNS VOID AS $$
DECLARE
    rated_seller RECORD;
BEGIN
    FOR rated_seller IN
        SELECT "sellerProfileId" FROM "seller_ratings" WHERE "raterId" = p_user_id
        UNION
        SELECT "sellerProfileId" FROM "service_reviews" WHERE "raterId" = p_user_id
        UNION
        SELECT "sellerProfileId" FROM "store_reviews" WHERE "raterId" = p_user_id
    LOOP
        PERFORM marketplat_mark_aggregate_dirty('SELLER_RATING', rated_seller."sellerProfileId");
    END LOOP;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION marketplat_queue_ratings_for_user_status()
RETURNS TRIGGER AS $$
BEGIN
    PERFORM marketplat_queue_ratings_by_rater(NEW."id");
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER users_queue_ratings_on_activation_change
AFTER UPDATE OF "isActive" ON "users"
FOR EACH ROW
WHEN (OLD."isActive" IS DISTINCT FROM NEW."isActive")
EXECUTE FUNCTION marketplat_queue_ratings_for_user_status();

CREATE OR REPLACE FUNCTION marketplat_queue_ratings_for_seller_suspension()
RETURNS TRIGGER AS $$
BEGIN
    PERFORM marketplat_queue_ratings_by_rater(NEW."userId");
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER seller_profiles_queue_ratings_on_suspension
AFTER UPDATE OF "suspended" ON "seller_profiles"
FOR EACH ROW
WHEN (OLD."suspended" IS DISTINCT FROM NEW."suspended")
EXECUTE FUNCTION marketplat_queue_ratings_for_seller_suspension();

-- Moving or removing a seller profile changes whether its user is treated as
-- a seller-rater by PUBLIC_RATER_FILTER. Requeue both identities so existing
-- ratings authored by either account are recalculated with the new eligibility.
CREATE OR REPLACE FUNCTION marketplat_queue_ratings_for_seller_identity_change()
RETURNS TRIGGER AS $$
BEGIN
    IF TG_OP <> 'INSERT' THEN
        PERFORM marketplat_queue_ratings_by_rater(OLD."userId");
    END IF;
    IF TG_OP = 'UPDATE' AND NEW."userId" IS DISTINCT FROM OLD."userId" THEN
        PERFORM marketplat_queue_ratings_by_rater(NEW."userId");
    END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER seller_profiles_queue_ratings_on_identity_change
AFTER UPDATE OF "userId" ON "seller_profiles"
FOR EACH ROW
WHEN (OLD."userId" IS DISTINCT FROM NEW."userId")
EXECUTE FUNCTION marketplat_queue_ratings_for_seller_identity_change();
CREATE TRIGGER seller_profiles_queue_ratings_on_delete
AFTER DELETE ON "seller_profiles"
FOR EACH ROW EXECUTE FUNCTION marketplat_queue_ratings_for_seller_identity_change();

-- Service-provider terminal outcome metrics are projections. The authoritative
-- request status transition remains synchronous and commits with this queue row.
-- Only transitions to/from terminal states enqueue work; ordinary pending or
-- accepted request changes do not cause unnecessary aggregate scans.
CREATE OR REPLACE FUNCTION marketplat_queue_provider_aggregate()
RETURNS TRIGGER AS $$
DECLARE
    old_provider_id TEXT;
    new_provider_id TEXT;
BEGIN
    IF TG_OP <> 'INSERT' AND OLD."status" IN ('COMPLETED', 'CANCELLED', 'REJECTED', 'EXPIRED', 'DISPUTED') THEN
        SELECT "providerId" INTO old_provider_id
        FROM "service_listings" WHERE "id" = OLD."listingId";
        IF old_provider_id IS NOT NULL THEN
            PERFORM marketplat_mark_aggregate_dirty('SERVICE_PROVIDER', old_provider_id);
        END IF;
    END IF;

    IF TG_OP <> 'DELETE' AND NEW."status" IN ('COMPLETED', 'CANCELLED', 'REJECTED', 'EXPIRED', 'DISPUTED') THEN
        SELECT "providerId" INTO new_provider_id
        FROM "service_listings" WHERE "id" = NEW."listingId";
        IF new_provider_id IS NOT NULL AND new_provider_id IS DISTINCT FROM old_provider_id THEN
            PERFORM marketplat_mark_aggregate_dirty('SERVICE_PROVIDER', new_provider_id);
        END IF;
    END IF;

    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER service_requests_queue_provider_aggregate_insert_delete
AFTER INSERT OR DELETE ON "service_requests"
FOR EACH ROW EXECUTE FUNCTION marketplat_queue_provider_aggregate();
CREATE TRIGGER service_requests_queue_provider_aggregate_update
AFTER UPDATE OF "listingId", "status", "cancelledBy", "respondedAt" ON "service_requests"
FOR EACH ROW
WHEN (
    OLD."listingId" IS DISTINCT FROM NEW."listingId"
    OR OLD."status" IS DISTINCT FROM NEW."status"
    OR OLD."cancelledBy" IS DISTINCT FROM NEW."cancelledBy"
    OR OLD."respondedAt" IS DISTINCT FROM NEW."respondedAt"
)
EXECUTE FUNCTION marketplat_queue_provider_aggregate();

-- Deleting a listing cascades its requests. Queue the provider from the
-- listing row itself as well, so the aggregate is refreshed even if cascade
-- trigger ordering means the request's listing is no longer queryable.
CREATE OR REPLACE FUNCTION marketplat_queue_deleted_service_listing_provider()
RETURNS TRIGGER AS $$
BEGIN
    PERFORM marketplat_mark_aggregate_dirty('SERVICE_PROVIDER', OLD."providerId");
    RETURN OLD;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER service_listings_queue_provider_aggregate_delete
AFTER DELETE ON "service_listings"
FOR EACH ROW EXECUTE FUNCTION marketplat_queue_deleted_service_listing_provider();

CREATE OR REPLACE FUNCTION marketplat_queue_changed_service_listing_provider()
RETURNS TRIGGER AS $$
BEGIN
    PERFORM marketplat_mark_aggregate_dirty('SERVICE_PROVIDER', OLD."providerId");
    IF NEW."providerId" IS DISTINCT FROM OLD."providerId" THEN
        PERFORM marketplat_mark_aggregate_dirty('SERVICE_PROVIDER', NEW."providerId");
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER service_listings_queue_provider_aggregate_update
AFTER UPDATE OF "providerId" ON "service_listings"
FOR EACH ROW
WHEN (OLD."providerId" IS DISTINCT FROM NEW."providerId")
EXECUTE FUNCTION marketplat_queue_changed_service_listing_provider();

-- Listing-count projections. totalSales remains transactionally incremented
-- on the first ACTIVE -> SOLD transition; only totalAds/activeAds are rebuilt.
CREATE OR REPLACE FUNCTION marketplat_queue_seller_ad_counts()
RETURNS TRIGGER AS $$
DECLARE
    old_profile_id TEXT;
    new_profile_id TEXT;
BEGIN
    IF TG_OP <> 'INSERT' THEN old_profile_id := OLD."sellerProfileId"; END IF;
    IF TG_OP <> 'DELETE' THEN new_profile_id := NEW."sellerProfileId"; END IF;
    IF old_profile_id IS NOT NULL THEN
        PERFORM marketplat_mark_aggregate_dirty('SELLER_AD_COUNTS', old_profile_id);
    END IF;
    IF new_profile_id IS NOT NULL AND new_profile_id IS DISTINCT FROM old_profile_id THEN
        PERFORM marketplat_mark_aggregate_dirty('SELLER_AD_COUNTS', new_profile_id);
    ELSIF new_profile_id IS NOT NULL AND old_profile_id IS NULL THEN
        PERFORM marketplat_mark_aggregate_dirty('SELLER_AD_COUNTS', new_profile_id);
    END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER ads_queue_seller_counts_insert_delete
AFTER INSERT OR DELETE ON "ads"
FOR EACH ROW EXECUTE FUNCTION marketplat_queue_seller_ad_counts();
CREATE TRIGGER ads_queue_seller_counts_update
AFTER UPDATE OF "status", "sellerProfileId" ON "ads"
FOR EACH ROW
WHEN (OLD."status" IS DISTINCT FROM NEW."status" OR OLD."sellerProfileId" IS DISTINCT FROM NEW."sellerProfileId")
EXECUTE FUNCTION marketplat_queue_seller_ad_counts();

-- Public store sales stats are a read projection. Include insert/update/delete
-- (especially refunds) and store ownership changes in the durable queue.
CREATE OR REPLACE FUNCTION marketplat_queue_store_sales_stats()
RETURNS TRIGGER AS $$
DECLARE
    old_store_id TEXT;
    new_store_id TEXT;
BEGIN
    IF TG_OP <> 'INSERT' THEN old_store_id := OLD."storeId"; END IF;
    IF TG_OP <> 'DELETE' THEN new_store_id := NEW."storeId"; END IF;
    IF old_store_id IS NOT NULL THEN
        PERFORM marketplat_mark_aggregate_dirty('STORE_SALES', old_store_id);
    END IF;
    IF new_store_id IS NOT NULL AND new_store_id IS DISTINCT FROM old_store_id THEN
        PERFORM marketplat_mark_aggregate_dirty('STORE_SALES', new_store_id);
    ELSIF new_store_id IS NOT NULL AND old_store_id IS NULL THEN
        PERFORM marketplat_mark_aggregate_dirty('STORE_SALES', new_store_id);
    END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER sale_records_queue_store_stats_insert_delete
AFTER INSERT OR DELETE ON "sale_records"
FOR EACH ROW EXECUTE FUNCTION marketplat_queue_store_sales_stats();
CREATE TRIGGER sale_records_queue_store_stats_update
AFTER UPDATE OF "storeId", "totalPrice", "refundedAmount", "soldAt" ON "sale_records"
FOR EACH ROW
WHEN (
    OLD."storeId" IS DISTINCT FROM NEW."storeId"
    OR OLD."totalPrice" IS DISTINCT FROM NEW."totalPrice"
    OR OLD."refundedAmount" IS DISTINCT FROM NEW."refundedAmount"
    OR OLD."soldAt" IS DISTINCT FROM NEW."soldAt"
)
EXECUTE FUNCTION marketplat_queue_store_sales_stats();

CREATE OR REPLACE FUNCTION marketplat_queue_new_store_stats()
RETURNS TRIGGER AS $$
BEGIN
    PERFORM marketplat_mark_aggregate_dirty('STORE_SALES', NEW."id");
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER stores_queue_sales_stats
AFTER INSERT ON "store_details"
FOR EACH ROW EXECUTE FUNCTION marketplat_queue_new_store_stats();

-- Rebuild the public cache when the owner or public trust fields change.
CREATE OR REPLACE FUNCTION marketplat_queue_store_stats_for_seller()
RETURNS TRIGGER AS $$
DECLARE
    store_row RECORD;
BEGIN
    FOR store_row IN SELECT "id" FROM "store_details" WHERE "sellerProfileId" = NEW."id" LOOP
        PERFORM marketplat_mark_aggregate_dirty('STORE_SALES', store_row."id");
    END LOOP;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER seller_profiles_queue_store_stats
AFTER UPDATE OF "userId", "averageRating", "totalRatings", "verified" ON "seller_profiles"
FOR EACH ROW
WHEN (
    OLD."userId" IS DISTINCT FROM NEW."userId"
    OR OLD."averageRating" IS DISTINCT FROM NEW."averageRating"
    OR OLD."totalRatings" IS DISTINCT FROM NEW."totalRatings"
    OR OLD."verified" IS DISTINCT FROM NEW."verified"
)
EXECUTE FUNCTION marketplat_queue_store_stats_for_seller();

CREATE OR REPLACE FUNCTION marketplat_queue_store_owner_change()
RETURNS TRIGGER AS $$
BEGIN
    PERFORM marketplat_mark_aggregate_dirty('STORE_SALES', NEW."id");
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER store_details_queue_owner_change
AFTER UPDATE OF "sellerProfileId" ON "store_details"
FOR EACH ROW
WHEN (OLD."sellerProfileId" IS DISTINCT FROM NEW."sellerProfileId")
EXECUTE FUNCTION marketplat_queue_store_owner_change();

-- Backfill once so existing stores/providers/sellers receive a complete cache.
INSERT INTO "aggregation_dirty_entities" ("id", "kind", "entityId", "createdAt", "updatedAt")
SELECT 'agg_' || md5(kind || ':' || entity_id), kind, entity_id, NOW(), NOW()
FROM (
    SELECT 'SELLER_RATING'::TEXT AS kind, "id" AS entity_id FROM "seller_profiles"
    UNION ALL SELECT 'SELLER_AD_COUNTS', "id" FROM "seller_profiles"
    UNION ALL SELECT 'SERVICE_PROVIDER', "id" FROM "service_provider_details"
    UNION ALL SELECT 'STORE_SALES', "id" FROM "store_details"
) AS seed
ON CONFLICT ("kind", "entityId") DO UPDATE SET "updatedAt" = NOW();
