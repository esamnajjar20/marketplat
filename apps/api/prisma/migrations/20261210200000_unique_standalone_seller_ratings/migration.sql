-- Preserve historical ad ratings when the existing FK sets adId to NULL.
-- Rows already without an ad have no provenance to recover; treat them as
-- standalone as before. Stop on duplicates rather than deleting any rows.
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE "seller_ratings" ADD COLUMN "detachedFromAd" BOOLEAN NOT NULL DEFAULT false;

CREATE FUNCTION marketplat_mark_detached_seller_rating()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  NEW."detachedFromAd" := true;
  RETURN NEW;
END;
$$;

CREATE TRIGGER seller_ratings_mark_detached
BEFORE UPDATE OF "adId" ON "seller_ratings"
FOR EACH ROW
WHEN (OLD."adId" IS NOT NULL AND NEW."adId" IS NULL)
EXECUTE FUNCTION marketplat_mark_detached_seller_rating();

CREATE UNIQUE INDEX "seller_ratings_one_standalone_per_rater"
ON "seller_ratings" ("sellerProfileId", "raterId")
WHERE "adId" IS NULL AND NOT "detachedFromAd";
COMMIT;
