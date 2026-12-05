-- NOTE: CONCURRENTLY was removed. Prisma runs a multi-statement migration file
-- as one implicit transaction and PostgreSQL rejects CREATE INDEX CONCURRENTLY
-- inside a transaction, so this file failed on every fresh database. Databases
-- where the original version was already applied are unaffected: `prisma migrate
-- deploy` only runs unapplied migrations. On a fresh (empty) database a plain
-- CREATE INDEX is instant.
-- Phase 7 Go-worker lifecycle sweeps.
-- Partial concurrent indexes keep the expiry/demotion scans focused on eligible
-- rows and avoid adding write overhead to unrelated request/ad records.
-- These indexes are intentionally not represented in schema.prisma because
-- Prisma 5.22 does not model partial indexes.

CREATE INDEX IF NOT EXISTS "requests_open_expiry_idx"
  ON "requests" ("expiresAt", "id")
  WHERE "status" = 'OPEN'
    AND "expiresAt" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "ads_stale_boost_candidates_idx"
  ON "ads" ("updatedAt", "id")
  WHERE "status" = 'ACTIVE'
    AND ("isFeatured" = TRUE OR "isPinned" = TRUE);
