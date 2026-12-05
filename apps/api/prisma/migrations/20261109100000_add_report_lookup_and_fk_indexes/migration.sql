-- NOTE: CONCURRENTLY was removed. Prisma runs a multi-statement migration file
-- as one implicit transaction and PostgreSQL rejects CREATE INDEX CONCURRENTLY
-- inside a transaction, so this file failed on every fresh database. Databases
-- where the original version was already applied are unaffected: `prisma migrate
-- deploy` only runs unapplied migrations. On a fresh (empty) database a plain
-- CREATE INDEX is instant.
-- Additive, online indexes for two existing Report access paths.
-- No table rewrite, row update, or existing index/constraint removal.
-- CONCURRENTLY avoids holding a write-blocking table lock for the full build.
CREATE INDEX "reports_userId_createdAt_id_idx"
  ON "reports" ("userId", "createdAt", "id");

CREATE INDEX "reports_adId_idx"
  ON "reports" ("adId");
