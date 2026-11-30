# Go Worker reliability and operations

This guide documents the reliability improvements shared by `apps/go-worker` and the Express Outbox worker.

## Deployment order

1. Deploy the API version containing the Prisma schema and migration `20261129200000_outbox_fanout_reliability`.
2. Apply database migrations with the repository's normal production command (`prisma migrate deploy`) before enabling the new Go Worker image.
3. Deploy the Go Worker image built with the toolchain pinned in `go.mod` and the updated Dockerfile.
4. Confirm `/healthz` is healthy, `/readyz` reports the enabled consumers as ready, `/internal/diagnostics` shows healthy dependencies, and authenticated `/metrics` is available.
5. Enable `GO_WORKER_OUTBOX_PRIMARY_ENABLED` only after the API and Go Worker versions are compatible and the migration is applied.
6. Keep the Express Outbox recovery loop enabled. It shares the same PostgreSQL row lease and can recover fan-out when the Go worker is unavailable.

Do not enable Go primary mode before applying the migration: readiness checks intentionally reject a database missing the fan-out state columns.

## Notification fan-out guarantees

- Outbox event processing and notification publication are separate stages.
- The native Go worker releases its event lease after the database transaction and lets the independent fan-out loop claim the event.
- When Express invokes the synchronous Go compatibility endpoint, Go retains the caller's lease so Express can finish the same request safely.
- Fan-out reads durable notification rows in keyset pages. The cursor is saved only after the API confirms the page.
- Cache invalidation and Redis Pub/Sub/replay-buffer publication use a strict API path. A failed cache invalidation, missing replay-buffer acknowledgement, or failed Redis publish returns an error so the durable fan-out can retry.
- Fan-out uses its own attempt counter and exponential backoff. After 12 failed claims it is marked dead-lettered and remains visible in metrics/health reports.
- Delivery is **at least once**, not exactly once. A process/network failure after a page was accepted but before its cursor was persisted can replay that page. Clients should apply notification updates idempotently using the durable notification ID.

The fan-out cursor avoids rereading acknowledged pages, but retrying a page after an ambiguous acknowledgement can still duplicate transient SSE delivery. The PostgreSQL notification rows remain the source of truth.

## Activity buffer recovery

`activity_buffer:pending` is staged atomically into `activity_buffer:inflight` before pending list entries are trimmed. Inflight batches are scanned with bounded `HSCAN` calls. PostgreSQL inserts use idempotency keys, and the owning user rows are locked while writes are committed to avoid a concurrent user deletion race.

Invalid activity rows, unknown users, malformed inflight payloads, and isolated PostgreSQL data/constraint failures are stored in the Redis hash `activity_buffer:dead_letter` before the inflight batch is acknowledged. A companion sorted-set index (`activity_buffer:dead_letter:expiry`) expires each record 90 days after its own failure time, so a continuously active queue cannot keep its oldest poison records forever by refreshing one hash TTL. Review records before replaying them; a row with an unknown user or a persistent constraint failure should not be blindly requeued. Batch-level connection, serialization, schema, and timeout errors remain retryable and do not get dead-lettered as row failures.

The Activity and Views queues rely on Redis durability for staged payloads. Configure Redis persistence appropriate to the deployment (AOF or RDB/AOF policy) and a non-evicting policy for these queue keys. Acknowledged or staged data cannot be recovered if the Redis instance itself loses its persisted dataset.

## Circuit breaker and retries

The Go notification fan-out callback has a circuit breaker: after five downstream failures it pauses new callback attempts for 30 seconds, then allows one half-open probe. SQL/claim errors do not count as downstream HTTP failures. Durable retry timestamps continue to govern when an event is eligible again.

## Metrics and dashboard

- `GET /metrics` is protected by the same Bearer token as internal worker endpoints.
- `monitoring/prometheus.yml.example` is a scrape configuration template. Store the token in a file readable only by Prometheus; do not commit the token.
- Import `monitoring/grafana-dashboard.json` into Grafana and select the Prometheus data source.
- Load `monitoring/alerts.yml` into Prometheus rule evaluation. Thresholds are starter values and should be tuned after measuring normal production traffic.

Metrics include worker job runs/failures/duration, Outbox and notification fan-out queues, fan-out dead letters, Activity and Views Redis-buffer depths, Push Dispatch backlog, database pool use, and Go runtime memory/goroutines.

## Manual fan-out recovery

Inspect `notificationFanoutLastError`, `notificationFanoutAttempts`, `notificationFanoutCursor`, and `notificationFanoutDeadLetterAt` for the affected Outbox row before intervention. After resolving the underlying cause, an operator can explicitly requeue one event while preserving the acknowledged cursor:

```sql
UPDATE "outbox_events"
SET "notificationFanoutDeadLetterAt" = NULL,
    "notificationFanoutAttempts" = 0,
    "notificationFanoutAvailableAt" = NOW(),
    "notificationFanoutLastError" = NULL,
    "lockedAt" = NULL,
    "lockedBy" = NULL
WHERE "id" = '<event-id>'
  AND "processedAt" IS NOT NULL
  AND "notificationsPublishedAt" IS NULL;
```

Do not clear `notificationFanoutCursor` unless you intentionally want to replay all notification pages. Replays are at-least-once.


## Resource-efficiency notes

- Projection refresh checks run every 5 minutes; full search/recommendation
  rebuilds run no more often than every 20 minutes unless an operator invokes
  the internal refresh endpoint explicitly.
- Projection row counts are approximate `pg_class.reltuples` estimates after
  `ANALYZE`; they must not be used for business decisions.
- Push target concurrency follows the container-aware Go scheduler and is
  bounded at 10 to avoid fixed high fan-out on small containers.
- The Prometheus example uses a 30-second scrape cadence. Queue gauges use
  partial indexes added by migration `20261130210000_optimize_go_worker_queue_metrics`.


## Resource efficiency

The performance and resource profile is documented in [`PERFORMANCE-OPTIMIZATION-AR.md`](./PERFORMANCE-OPTIMIZATION-AR.md). Index refreshes defer when the DB pool cannot keep one spare connection, and optional consumers stay opt-in.
