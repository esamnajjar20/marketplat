-- Accelerate case-insensitive conversation search (Prisma contains -> ILIKE).
-- The trigram indexes are created by the four migrations that follow, one
-- statement per migration: CREATE INDEX CONCURRENTLY cannot run inside a
-- transaction block or alongside other statements in the same script.
-- Requires a role allowed to create the pg_trgm extension on the target DB.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
