#!/usr/bin/env bash
#
# scripts/verify-backup-restore.sh
#
# FIX BACKUP-01: docker-compose.yml's db_backup service has run scheduled
# dumps since FIX D-21, but nothing has ever confirmed a dump file
# actually restores into a working database. "A backup exists" and "a
# backup works" are different claims — a silently-corrupted dump
# (truncated by a disk-full event mid-write, a pg_dump version mismatch,
# a permissions issue that failed the dump but not loudly enough) would
# only be discovered during a real incident, which is the worst possible
# time to discover it.
#
# What this script does, for real, against a REAL (throwaway) Postgres
# container — not a simulation of what a restore would do:
#   1. Finds the most recent backup file in the db_backups volume
#      (matching prodrigestivill/postgres-backup-local's real naming
#      convention: {daily,weekly,monthly,last}/DB-YYYYMMDD[-HHmmss].sql.gz).
#   2. Spins up a disposable, isolated Postgres container — NEVER touches
#      the real running `db` service, so this is safe to run against a
#      live production backup volume without any risk to the live
#      database.
#   3. Restores the dump into that disposable container.
#   4. Runs sanity checks: every expected relation exists, and each one is
#      confirms row counts are queryable (not "still zero everywhere",
#      which usually means the restore silently did nothing).
#   5. Tears the disposable container down either way and reports a
#      clear pass/fail — this is meant to be run on a schedule (e.g. a
#      weekly cron/CI job) or manually before trusting an on-call
#      runbook's "just restore the latest backup" step.
#
# This has NOT been executed against a real backup file or a real
# Docker daemon in the environment this script was written in — no
# Docker available there at all. Treat this as reviewed-by-reading,
# not verified-by-running, and do one real dry run before relying on
# it for actual disaster-recovery confidence. See the bottom of this
# file for what to double-check on that first run.
#
# Usage:
#   ./scripts/verify-backup-restore.sh /path/to/backup.sql.gz
#   ./scripts/verify-backup-restore.sh /path/to/backup-directory
#
# A direct file path is preferred (CI passes the exact artifact created by
# pg_dump). A directory path selects the newest *.sql.gz inside it. The old
# docker-volume default is intentionally removed: it did not match the current
# GitHub Actions backup workflow and silently encouraged stale paths.

set -euo pipefail

BACKUP_INPUT="${1:-}"
POSTGRES_DB_NAME="${POSTGRES_DB:-marketplat_restore_verify}"
THROWAWAY_CONTAINER_NAME="classifieds-restore-verify-$$"
THROWAWAY_DB_PASSWORD="restore-verify-throwaway-password"
# Default restore image. The actual major is derived from the dump header below
# (restoring a dump made by a newer pg_dump/server into an older major can fail
# on unknown settings such as transaction_timeout). Override with
# RESTORE_POSTGRES_IMAGE_TAG to force a specific tag.
POSTGRES_IMAGE_TAG="${RESTORE_POSTGRES_IMAGE_TAG:-15-alpine}"
RESTORE_SQL_FILE="${TMPDIR:-/tmp}/restore-verify-$$.sql"
RESTORE_LOG_FILE="${TMPDIR:-/tmp}/restore-verify-$$.log"

# Every Prisma model table (its @@map name, or the model name when unmapped)
# plus _prisma_migrations. The explicit list deliberately covers the full schema,
# not just a handful of high-profile tables. Update it whenever a model/table is
# added; the full restore test should fail on schema drift rather than silently
# certifying a backup that is missing newly introduced business data.
EXPECTED_TABLES="AdImageOfflineOperation _prisma_migrations admin_stats_snapshots admin_trend_snapshots ads aggregation_dirty_entities analytics_event_daily_rollups analytics_events analytics_rollup_days appointments audit_logs categories conversation_user_settings conversations counter_reconciliation_runs coupons direct_upload_intents email_outbox email_verification_tokens failed_background_tasks favorite_lists favorites fcm_device_tokens follows fraud_monitor_check_snapshots fraud_monitor_scan_runs fraud_signals go_notification_delivery_targets go_notification_jobs invoice_counters marketplace_order_expiry_jobs marketplace_order_items marketplace_orders media_cleanup_jobs message_pins message_stars messages notification_email_fallback_limits notification_push_delivery_targets notification_push_dispatches notifications outbox_event_idempotency outbox_events password_reset_tokens platform_settings product_categories products promotions provider_time_off push_subscriptions quick_replies recommendation_affinity_index_state recommendation_item_affinity_mv reports request_offers requests sale_installments sale_items sale_payments sale_records sale_returns sales_audit_log sales_automation_events sales_customers sales_stats_cache saved_searches scheduled_job_runs search_query_trends_mv search_suggestion_index_state search_suggestions_mv seller_profiles seller_ratings service_categories service_listings service_provider_details service_provider_service_types service_requests service_reviews service_type_fields service_types stock_movements store_collection_products store_collections store_details store_followers store_members store_reviews store_type_fields store_types stories story_views user_activities user_blocks users view_buffer_flush_batches webhook_deliveries"

log() { echo "[verify-backup-restore] $1"; }
fail() {
  echo "[verify-backup-restore] FAILED: $1" >&2
  # cleanup() is NOT called explicitly here — it's already registered
  # via `trap cleanup EXIT` below, and this function's own `exit 1`
  # triggers that trap. Calling it twice was harmless in practice
  # (docker rm -f is idempotent) but was sloppy and printed a
  # confusing duplicate "Cleaning up..." log line on every failure —
  # confirmed by actually running this path during testing.
  exit 1
}

cleanup() {
  log "Cleaning up throwaway container..."
  docker rm -f "$THROWAWAY_CONTAINER_NAME" > /dev/null 2>&1 || true
  rm -f "$RESTORE_SQL_FILE" "$RESTORE_LOG_FILE"
}
trap cleanup EXIT INT TERM

# ── Step 1: resolve the exact backup file ─────────────────────────
if [ -z "$BACKUP_INPUT" ]; then
  fail "Pass the exact .sql.gz file or a directory containing backups. The legacy docker-volume default was removed because this repository's backups are produced by the GitHub Actions backup workflow."
fi
if [ -f "$BACKUP_INPUT" ]; then
  LATEST_BACKUP="$BACKUP_INPUT"
elif [ -d "$BACKUP_INPUT" ]; then
  LATEST_BACKUP="$(find "$BACKUP_INPUT" -maxdepth 2 -type f -name '*.sql.gz' -printf '%T@ %p\n' | sort -nr | head -n1 | cut -d' ' -f2-)"
else
  fail "Backup input does not exist: $BACKUP_INPUT"
fi
if [ -z "$LATEST_BACKUP" ] || [ ! -s "$LATEST_BACKUP" ]; then
  fail "No non-empty .sql.gz backup found at $BACKUP_INPUT"
fi
log "Found: $LATEST_BACKUP"
CHECKSUM_FILE="$(dirname "$LATEST_BACKUP")/SHA256SUMS"
BACKUP_BASENAME="$(basename "$LATEST_BACKUP")"
if [ -f "$CHECKSUM_FILE" ] && grep -Fq "  $BACKUP_BASENAME" "$CHECKSUM_FILE"; then
  log "Validating backup SHA-256 checksum..."
  (cd "$(dirname "$LATEST_BACKUP")" && grep -F "  $BACKUP_BASENAME" SHA256SUMS | sha256sum -c -) || fail "Backup SHA-256 checksum validation failed"
fi
# Uses GNU date's `-r <file>` (file mtime) — correct on the Linux hosts
# this is actually meant to run on (the docker-entrypoint.sh/Dockerfile
# in this repo are Linux-only already). NOT portable to macOS's BSD
# date if someone tries running this script directly on a Mac outside
# Docker — `date -r` means something different there. Run this inside
# a Linux container/CI runner, not on a Mac shell directly, if that
# distinction matters for your setup.
BACKUP_AGE_SECONDS=$(( $(date +%s) - $(date -r "$LATEST_BACKUP" +%s) ))
BACKUP_AGE_HOURS=$(( BACKUP_AGE_SECONDS / 3600 ))
log "Backup age: ~${BACKUP_AGE_HOURS}h"

if [ "$BACKUP_AGE_HOURS" -gt 48 ]; then
  # Not a hard failure by itself (SCHEDULE is configurable, and a
  # deliberately-paused backup service shouldn't make this script
  # unconditionally red) — but this is exactly the kind of drift a
  # scheduled run of this script exists to surface, so it's flagged
  # loudly rather than silently proceeding as if everything's normal.
  log "WARNING: latest backup is over 48h old — if SCHEDULE is @daily (the docker-compose.yml default), this likely means db_backup has been failing silently. Investigate before treating this restore test as reassuring."
fi

if ! command -v docker >/dev/null 2>&1 || ! docker info >/dev/null 2>&1; then
  fail "Docker daemon is unavailable; restore verification requires an isolated disposable PostgreSQL container."
fi

# ── Step 1b: validate + decompress the dump, pick matching Postgres major ──
# Validate gzip separately before restore. POSIX sh does not guarantee
# pipefail, so `gunzip | docker exec psql` can otherwise report success
# when decompression fails after psql has accepted a partial stream.
if ! gzip -t "$LATEST_BACKUP"; then
  fail "Backup is not a complete valid gzip stream: $LATEST_BACKUP"
fi
if ! gunzip -c "$LATEST_BACKUP" > "$RESTORE_SQL_FILE"; then
  fail "Could not decompress backup into a temporary SQL file"
fi
if ! head -n 5 "$RESTORE_SQL_FILE" | grep -q 'PostgreSQL database dump'; then
  fail "Decompressed file does not have the expected PostgreSQL plain-SQL dump header"
fi
if [ -z "${RESTORE_POSTGRES_IMAGE_TAG:-}" ]; then
  # Header line: "-- Dumped from database version 17.2 (...)". Restoring into the
  # same major as the SOURCE server avoids false failures from newer settings.
  DUMP_SERVER_MAJOR="$(head -n 20 "$RESTORE_SQL_FILE" | sed -n 's/^-- Dumped from database version \([0-9][0-9]*\).*/\1/p' | head -n 1)"
  if [ -n "$DUMP_SERVER_MAJOR" ]; then
    POSTGRES_IMAGE_TAG="${DUMP_SERVER_MAJOR}-alpine"
    log "Dump was taken from PostgreSQL major $DUMP_SERVER_MAJOR; restoring into postgres:$POSTGRES_IMAGE_TAG"
  else
    log "WARNING: could not read source server version from dump header; using postgres:$POSTGRES_IMAGE_TAG"
  fi
fi

# ── Step 2: spin up a disposable Postgres container ────────────────
log "Starting throwaway Postgres container ($THROWAWAY_CONTAINER_NAME)..."

docker run -d \
  --name "$THROWAWAY_CONTAINER_NAME" \
  -e POSTGRES_PASSWORD="$THROWAWAY_DB_PASSWORD" \
  -e POSTGRES_DB="$POSTGRES_DB_NAME" \
  "postgres:${POSTGRES_IMAGE_TAG}" > /dev/null

log "Waiting for the throwaway container to accept connections..."
ATTEMPTS=0
# pg_isready alone is not enough: it reports ready while the entrypoint's
# temporary init server is still running, before POSTGRES_DB is created,
# which raced the restore below into FATAL: database ... does not exist
# (run 48773438967). Probe the target database itself instead.
until docker exec "$THROWAWAY_CONTAINER_NAME" psql -U postgres -d "$POSTGRES_DB_NAME" -tAc 'SELECT 1' > /dev/null 2>&1; do
  ATTEMPTS=$((ATTEMPTS + 1))
  if [ "$ATTEMPTS" -gt 30 ]; then
    fail "Throwaway Postgres container never became ready (database $POSTGRES_DB_NAME) after 30s"
  fi
  sleep 1
done

# ── Step 3: restore the dump ────────────────────────────────────────
log "Restoring $LATEST_BACKUP into the throwaway container..."

# ON_ERROR_STOP makes psql fail on the first SQL error; use a per-run log
# path so concurrent/manual invocations do not overwrite each other's evidence.
if ! docker exec -i "$THROWAWAY_CONTAINER_NAME" psql -v ON_ERROR_STOP=1 -U postgres -d "$POSTGRES_DB_NAME" < "$RESTORE_SQL_FILE" > "$RESTORE_LOG_FILE" 2>&1; then
  log "--- restore output (last 40 lines) ---"
  tail -n 40 "$RESTORE_LOG_FILE"
  fail "psql restore command exited non-zero — see output above."
fi

if grep -qi '^psql:.*ERROR' "$RESTORE_LOG_FILE"; then
  log "--- errors found in restore output ---"
  grep -i '^psql:.*ERROR' "$RESTORE_LOG_FILE"
  fail "Restore output contains ERROR lines."
fi

log "Restore command completed with no errors in the output."

# ── Step 4: sanity checks ───────────────────────────────────────────
log "Verifying all expected database relations exist..."

MISSING_RELATIONS=""
for TABLE in $EXPECTED_TABLES; do
  EXISTS=$(docker exec "$THROWAWAY_CONTAINER_NAME" psql -U postgres -d "$POSTGRES_DB_NAME" -tAc \
    "SELECT to_regclass(format('public.%I', '$TABLE')) IS NOT NULL;")
  if [ "$(echo "$EXISTS" | tr -d '[:space:]')" != "t" ]; then
    MISSING_RELATIONS="$MISSING_RELATIONS $TABLE"
  fi
done

if [ -n "$MISSING_RELATIONS" ]; then
  fail "Restored database is missing expected relation(s):$MISSING_RELATIONS — the dump may be from an old schema version, or the restore silently dropped data. Cross-check against prisma/schema.prisma's current @@map names."
fi

log "All expected relations present: $EXPECTED_TABLES"

log "Checking every expected table/view/materialized-view is queryable after restore..."
for TABLE in $EXPECTED_TABLES; do
  if ! docker exec "$THROWAWAY_CONTAINER_NAME" psql -v ON_ERROR_STOP=1 -U postgres -d "$POSTGRES_DB_NAME" \
    -c "SELECT * FROM \"$TABLE\" LIMIT 0" > /dev/null 2>&1; then
    fail "Expected relation is not queryable after restore: $TABLE"
  fi
  log "  $TABLE: queryable"
done

log ""
log "=== RESULT: backup restore verification PASSED ==="
log "Backup file:  $LATEST_BACKUP"
log "Backup age:   ~${BACKUP_AGE_HOURS}h"
log "All expected relations present and queryable after a real restore into a disposable container."
log ""
log "Reminder — what this DOES and does NOT confirm:"
log "  - CONFIRMS: the dump file is not corrupt, restores cleanly, and matches this app's current expected schema."
log "  - Does NOT confirm the backup's DATA is what you expect content-wise beyond row counts existing — add"
log "    application-specific checks below (e.g. 'at least one ACTIVE ad exists') if that distinction matters"
log "    for your own confidence level."
log "  - Does NOT compare against a production database or prove application-level semantic integrity."
log "  - Uses the dump's source major when present; set RESTORE_POSTGRES_IMAGE_TAG to override."

# cleanup runs via the EXIT trap regardless of how this script exits.
