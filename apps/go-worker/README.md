# MarketPlat Go Worker (pilot)

> **Code layout and contribution guide:** see [ARCHITECTURE.md](ARCHITECTURE.md).


This is a separately deployable Go worker for maintenance, scheduling, and background processing. Express remains the main HTTP/business backend and keeps a coordinated Outbox fallback.

## What it does

- Serves `GET /healthz` for database-focused liveness checks and `GET /readyz` for readiness of enabled background consumers.
- Serves protected maintenance, reporting, Redis-buffer, outbox, admin-export, and sales-insights endpoints. Every internal endpoint requires `Authorization: Bearer <GO_WORKER_TOKEN>`.
- When `GO_WORKER_OUTBOX_ENABLED=true`, runs the primary transactional Outbox consumer in the Go process: atomic claims, 120-second leases, 30-second heartbeat, bounded processing retries/backoff, dead-letter quarantine, durable post-commit notification fan-out recovery, queue health, and processed-event retention. Express automatically resumes polling when the Go status endpoint is unavailable/disabled or pending events include a type not yet allowlisted in Go.
- Evaluates saved-search matches for newly created and republished ads, products, and service listings in 500-row keyset pages. The Arabic-aware Go matcher is checked against a 72-case differential corpus generated from the API TypeScript matcher; each page commits its cursor with durable notification and push-dispatch intents.
- Rebuilds compact UTC daily analytics rollups in bounded per-day transactions; raw events remain the source of truth and rollup coverage is tracked separately.
- Deletes expired rows from `analytics_events` in bounded batches (default 5,000), using the retention window supplied by Express so fallback semantics remain aligned.
- Uses a process-local fast gate plus a PostgreSQL advisory lock so duplicate requests are rejected immediately and separate Go worker instances cannot overlap the same task.
- Auth-token retention removes expired or used password-reset tokens and expired email-verification tokens in batches of 500. Used email-verification tokens are retained until expiry as a short-lived audit trail.
- Notification retention deletes read notifications older than 90 days in batches of 500, but preserves any notification with an unfinished push dispatch (including dead letters).
- Failed-background-task retention deletes only resolved records whose `resolvedAt` is older than the Express-configured retention window (default 30 days), in batches of 500. Unresolved records and resolved records with a NULL `resolvedAt` are never deleted.
- Daily notification digest groups five low-priority notification types in PostgreSQL, inserts one Arabic digest for each user with at least two eligible rows, and marks only the source rows read in the same atomic SQL statement. Critical notification types are excluded; prior digest rows are excluded. Users are processed in keyset-paginated batches of 100.
- Maintenance and reporting jobs return aggregate metadata only. The sales-insights endpoint returns seller-scoped dashboard metrics; CSV endpoints return only the two explicitly requested export datasets. No auth-token values or internal maintenance row IDs are returned.

## Durable Cloudinary media cleanup queue

Express remains responsible for authenticated uploads, file validation, Cloudinary
transformation presets, and deciding which media assets are no longer referenced.
The upload helpers already apply the project's WebP/resizing presets in Cloudinary;
Go does not duplicate or re-encode those transformations.

When an explicitly identified image, video, or raw asset cannot be deleted inline,
Express inserts its `publicId` and `resourceType` into `media_cleanup_jobs`. Go owns
the primary bounded cleanup pass through `POST /internal/jobs/cleanup-media-assets`:
atomic `SKIP LOCKED` claims, UUID lease tokens, stale-lease recovery, bounded
concurrency, exponential retry (5 minutes to 24 hours), dead-letter quarantine
after 12 attempts, and 30-day pruning of completed queue rows. A failed delete
never removes the associated queue row. Cloudinary `not found` is treated as
success, so retries after ambiguous provider responses are safe.

The worker only deletes IDs already present in the durable queue. It does not
list Cloudinary folders or bulk-delete resources, because those assets may still
be referenced by live ads, products, stories, stores, profiles, or messages.
Message image/audio/raw attachment cleanup is enqueued in the same PostgreSQL
transaction as message soft-delete; raw public IDs retain their file extension.
The Express upload layer continues to validate and upload assets, while
Cloudinary performs the configured upload-time transformations.

The daily Go scheduler also includes `report:cleanup-media-assets`; the dedicated
`.github/workflows/media-cleanup.yml` backstop invokes Go four times per day and
runs the Express/Prisma fallback when Go is unavailable. Both paths share
advisory lock `731904306`.

Apply migration `20261102130000_add_media_cleanup_queue` before deploying the API
and Go worker versions together. Set `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`,
and `CLOUDINARY_API_SECRET` on Go for direct deletion; the Express fallback uses
the same variables already required by API uploads. `GET /internal/media/cleanup/status`
returns aggregate pending/processing/dead counts, and `/internal/diagnostics`
reports the queue migration as `mediaCleanupQueue`. No Cloudinary secret is
returned by either status route.

## Read-only Data Integrity Engine (admin-triggered)

The protected `POST /internal/integrity/scan` endpoint runs a bounded,
read-only, repeatable-read snapshot over 13 fixed consistency checks. The
Express admin route is `POST /admin/data-integrity/scan` and is restricted to
`ADMIN` or higher. The Monitoring Center exposes it as a manual scan; opening
the page does not start a database scan. Concurrent requests from one Express
process share one in-flight scan.

The checks cover: active ads past expiry; open requests past expiry; promotion
status/window/usage drift; promotion/store-product ownership mismatch; negative
stock; zero-stock products still marked available; stock-movement delta
mismatch; missing marketplace-order status timestamps; order seller/store
mismatch; order-item/product-store mismatch; accepted request/offer mismatch;
push-dispatch/notification recipient mismatch; and invalid appointment time
ranges. Each check returns an exact count plus at most 10 stable-ID samples.
No names, emails, phone numbers, addresses, tokens, or free-form user content
are returned. SQL definitions are static and reviewed; the transaction is
explicitly read-only and statements have a 12-second timeout. The HTTP handler
has a 22-second deadline. Any failed check fails the whole scan rather than
returning a partial report.

This first release is deliberately **diagnostic only**: it does not repair,
update, delete, or enqueue records. Findings are signals for an administrator
to review against the source record and business context. The read-only scan endpoint itself reads existing tables; the history layer
introduced in the next section adds its own migrations. It requires the same
`GO_WORKER_URL` and `GO_WORKER_TOKEN` values already used by the API-to-Go integration. The route
is opt-in at the UI level and the panel shows an explicit read-only notice.

## Read-only Fraud Abuse Monitor (moderator-triggered)

The protected `POST /internal/fraud/monitor/scan` endpoint performs one bounded,
read-only, repeatable-read snapshot over the existing `reports`, `users`, `ads`,
`analytics_events`, and `fraud_signals` tables. The authenticated Express route is
`POST /admin/fraud/monitor/scan` (MODERATOR+). The admin Fraud page exposes a
manual scan panel and a separate aggregate-only history view; reading the page
loads history but does not launch a scan.

Six conservative patterns are reported: a reporter with at least 8 pending
reports across at least 5 targets in 24 hours; a target with at least 5 distinct
pending reporters whose reports arrived within a two-hour span during the last
6 hours; a user account created in the last 48 hours that filed at least 3
pending reports across distinct targets in the last 24 hours; a user with at
least 6 unreviewed fraud signals in the last 24 hours; a new account with at
least 4 active ads created in 24 hours; and a signed-in user with at least 30
contact clicks across 12 distinct ads in 15 minutes. Each result returns
an exact case count and up to 10 samples containing opaque IDs, counts, and
relevant timestamps only. No report notes, contact details, names, or emails
are returned.

These are **review indicators, not proof of abuse**. Multiple fraud signals
may belong to the same listing; a burst of reports may be legitimate; account
age alone is not suspicious. The monitor never creates fraud signals, changes
risk scores, bans accounts, updates report status, or hides content. Any action
remains with the existing Express fraud/reports moderation flows and a human
moderator.

Go is the primary reader through the shared `requestJsonWithGoFallback`
coordinator; when Go is missing, unavailable, times out, or returns an invalid
payload, Express runs the same fixed SQL checks as a read-only fallback. Both
implementations use a repeatable-read snapshot, a 12-second SQL statement
timeout, and at most 10 samples per check. The Go handler has a 22-second
request deadline. A shared transaction-scoped advisory lock (`731904303`) prevents Go and Express
fallback scans from overlapping, including after an ambiguous Go timeout. The supporting report index is added by migration
`20261102143000_add_fraud_monitor_report_index`; apply migrations before
releasing the API/Go version together.

The daily Go scheduler also adds `report:fraud-monitor` (07:45 Asia/Gaza
metadata; invoked by the existing daily GitHub workflow). Go delegates this
allowlisted job to the compiled Express script adapter. The script invokes the
same Go-first scan with the read-only Express fallback and persists the result
in `fraud_monitor_scan_runs` plus four per-check aggregate snapshots. A unique
`scheduledFor` date makes a completed daily scan idempotent across scheduler
retries. Manual scans are also recorded. The history endpoint is
`GET /admin/fraud/monitor/history` (MODERATOR+); it returns the 14 newest runs
and compares the latest two successful snapshots by check code.

History intentionally stores counts and execution metadata only. It never
persists sample user IDs, target IDs, report notes, names, emails, phone numbers,
or listing text. Completed/failed history is retained for 180 days. The daily
job marks abandoned RUNNING rows as failed after 45 minutes and prunes old rows;
child check snapshots are removed by the foreign-key cascade.

The history migration is `20261102150000_add_fraud_monitor_history`; apply it
along with the report index before release. `/internal/diagnostics` now reports
`fraudMonitoring` as ready only when the source tables, report index, and both
history tables are present.

## Outbound Webhook Delivery

The worker can deliver a privacy-minimal, HMAC-SHA256-signed projection of selected completed Outbox events to one operator-configured HTTPS endpoint. It is disabled by default. Configure `GO_WORKER_WEBHOOK_URL` and `GO_WORKER_WEBHOOK_SECRET` together; use a random secret with at least 32 characters. The destination is deployment-controlled, HTTPS-only outside loopback development, and URL query strings are rejected so credentials are not exposed through request errors.

The durable `webhook_deliveries` queue is created by migration `20261130150000_add_webhook_delivery_queue`. It uses `SKIP LOCKED`, per-delivery lease tokens, bounded batches, 12 attempts with exponential backoff, a terminal `DEAD` state, and 30-day retention for successful deliveries. Delivery is at-least-once, so consumers must validate the HMAC against the raw request body and persist the `Idempotency-Key` before acknowledging. The worker sends only event identity, type, aggregate identity and occurrence time; it never forwards the original Outbox payload.

See [`WEBHOOKS-AR.md`](./WEBHOOKS-AR.md) for the signed request contract, receiver verification example, allowed event types, retry behavior, monitoring endpoint and Prometheus metrics. The protected `GET /internal/webhooks/delivery/status` endpoint reports queue counters. Keep the configured endpoint and secret in deployment secrets, never source control.

## Abandoned Direct-Upload Cleanup

The media cleanup worker now sweeps expired `PENDING` `direct_upload_intents` after a 24-hour grace period and atomically moves their Cloudinary `publicId` values into the existing `media_cleanup_jobs` queue. The sweep is capped at 100 intents per run and uses `FOR UPDATE SKIP LOCKED`; `CONSUMED` intents are never selected. Go and Express fallback use the same bounded SQL behavior. The existing explicit-ID Cloudinary delete worker remains the only component that performs deletion—there is no folder-wide scan.

## Environment

- `GO_WORKER_DATABASE_URL` — preferred dedicated connection string. If unset, the worker uses `DIRECT_URL`, then `DATABASE_URL`. Use a direct/session PostgreSQL connection because the worker uses a session-level advisory lock; avoid transaction-pooler URLs for this worker.
- `GO_WORKER_TOKEN` — long random secret, shared with the API service. It protects the worker routes and the Go-to-API scheduler callback.
- `GO_WORKER_API_URL` — HTTPS origin of the Express API, reachable from the Go service (for example `https://marketplat-nz19.onrender.com`). Go uses it for the allowlisted scheduled-job adapter and durable, paginated post-commit notification fan-out callbacks; do not include a path, query, or credentials.
- `GO_WORKER_OUTBOX_ENABLED` — optional, defaults to `false`. Set to `true` only after Prisma migration `20261129190000_outbox_notification_fanout_retries` has been applied, the API callback routes are deployed, and both services share the same database, Redis cache configuration, and `GO_WORKER_TOKEN`. Go then becomes the primary Outbox poller; Express remains the automatic fallback and can recover pending notification fan-out.
- On the **API service**, set `GO_WORKER_OUTBOX_PRIMARY_ENABLED=true` in the same rollout to allow Express to pause its source-Outbox polling only after the protected Go status endpoint confirms coverage. It defaults to disabled so an optional/sleeping Go service is not polled while idle.
- `EDGE_WORKER_PURGE_URL` and `EDGE_WORKER_PURGE_TOKEN` — optional pair, same variable names and values as on the API services. When both are set, the Go Outbox poller also claims `EDGE_CACHE_PURGE` events and delivers them to the edge purge endpoint (permanent 4xx rejections are acknowledged, mirroring the Express consumer, because a lost purge is harmless — cached entries still expire by TTL). Without them the Go poller leaves those events for the Express fallback worker. When no Express outbox process is deployed, this pair is required or purge events accumulate unprocessed.
- `GO_WORKER_WEBHOOK_URL` and `GO_WORKER_WEBHOOK_SECRET` — optional pair for one outbound webhook consumer. Use an HTTPS URL without credentials/query/fragment and a random signing secret of at least 32 characters. The worker delivers selected completed Outbox events with HMAC-SHA256; see `WEBHOOKS-AR.md`.
- `GO_WORKER_SEARCH_INDEX_ENABLED` — optional refresh worker for catalog autocomplete and privacy-filtered search trends; apply `20261102110000_search_suggestion_materialized_index`, `20261130130000_search_query_trends_projection`, and `20261130190000_harden_search_trend_privacy` first.
- `GO_WORKER_RECOMMENDATION_INDEX_ENABLED` — opt-in refresh worker for the rebuildable co-view item-affinity projection; apply `20261130170000_recommendation_item_affinity_projection` first.
- `GO_WORKER_EMAIL_OUTBOX_ENABLED` — opt-in durable email delivery consumer. Apply `20261202190000_add_go_email_outbox` first and configure the same `EMAIL_OUTBOX_ENCRYPTION_KEY` plus a complete Gmail OAuth, Resend, or SMTP provider on both API and Go. If the flag is set without a complete provider, Go now disables this consumer during configuration (and reports the reason) instead of starting a worker that cannot deliver messages.
- `GO_WORKER_FAILED_TASK_REPLAY_ENABLED` — opt-in worker for the two allowlisted idempotent favorite-ad notification fan-outs. Defaults to `false`; only tasks no older than seven days are replayed automatically, and only HTTP 400/413/422 are treated as immediately permanent. 404/401/403/429/5xx retry within the bounded attempt policy. Deploy the API callback before enabling this flag.
- `GO_WORKER_ADMIN_STATS_SNAPSHOT_ENABLED` — opt-in 10-minute admin stats/trend snapshot worker. Defaults to `false` to avoid periodic aggregate queries on small database connection budgets. When disabled, the scheduled job is delegated to the existing Express adapter.
- `GO_WORKER_NATIVE_EMAIL_FALLBACK_ENABLED` — optional native Go handling for unread-notification email fallback. Requires `GO_WORKER_NOTIFICATION_QUEUE_ENABLED=true`, `GO_WORKER_EMAIL_OUTBOX_ENABLED=true`, `EMAIL_OUTBOX_ENABLED=true` on the API with the same 32-byte base64url encryption key, migration `20261202210000_go_native_email_fallback`, a dedicated `REDIS_PRESENCE_URL` matching the API, and an absolute `FRONTEND_URL`. Go then performs eligibility, preference/quiet-hours checks, presence lookup, the five-item/24-hour digest, cross-instance cooldown claims and encrypted `email_outbox` insertion without calling the Express email-fallback adapter. If optional native prerequisites are missing/invalid or schema/provider readiness fails, Go logs the reason and keeps the existing Express callback path; missing prerequisites do not stop the worker process. Keep the flag disabled until both deployments and `/readyz` reports `notificationQueue: ready` plus `emailOutbox: ready` are verified.
- `NOTIFICATION_EMAIL_FALLBACK_GAP_MINUTES` — optional cooldown between digest enqueue attempts per user (default `60`, valid range 1–10080).
- `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT` — optional native Go Web Push provider. Use the exact key pair already used by the browser subscriptions; the public key must also match `NEXT_PUBLIC_VAPID_PUBLIC_KEY` on the frontend. If Go VAPID/FCM is incomplete, it keeps using the authenticated Express push-provider adapter.
- `GO_WORKER_ADDR` — optional, defaults to `:8081`.
- `ANALYTICS_RETENTION_DAYS` — shared with the API service (default `90`, range 1–3650). The Express endpoint passes its validated value when using the HTTP fallback; the native Go scheduler uses this same variable, so keep it identical in both services.
- `ANALYTICS_RETENTION_BATCH_SIZE` — optional, defaults to `5000` (valid range: 1–50000).
- `FAILED_TASK_RETENTION_DAYS` — shared with the API service (default `30`, range 1–3650). Go's native scheduler uses it for resolved failed-task retention; unresolved records are retained and logged by task type.
- `DB_MAX_OPEN_CONNS` — optional, defaults to `2`. Keep the pool as small as the enabled workers allow. Existing minimums are Outbox alone or webhook alone `2`; Outbox+webhook or Push+webhook `3`; Outbox+Push `4`; Outbox+Push+webhook `5`. Email Outbox adds one independent claim/delivery loop: Email+one other worker `3`, Email+Outbox+Push `5`, and Email+webhook plus another worker `4`, and Email+Outbox+Push+webhook `6`. Search/recommendation index refresh reserves another connection. Go retains at most one idle PostgreSQL connection per process for 45 seconds; the configured open-connection cap still controls peak concurrency. Leave practical headroom for authenticated internal HTTP handlers and other worker activity; these are minimum guards, not throughput targets.
- `GO_WORKER_BUFFER_REDIS_URL` — preferred dedicated Redis URL for the Go activity/views buffers (`redis://` or `rediss://`). It must match the API's `REDIS_BUFFER_URL`; Go also accepts the shared `REDIS_BUFFER_URL` directly. If both are unset, the legacy `GO_WORKER_REDIS_URL`, `REDIS_URL` or `REDIS_HOST` settings remain supported.
- `GO_WORKER_BUFFER_REDIS_HOST/PORT/USERNAME/PASSWORD/TLS/DB` — host/ACL/TLS alternative for the buffer service (when using host/port mode, configure the equivalent API endpoint/credentials too). The previous `GO_WORKER_REDIS_*` names are backward-compatible aliases. The RESP client uses bounded network timeouts and supports Redis ACL AUTH and TLS.
- `GO_WORKER_CACHE_REDIS_URL` (or shared `REDIS_CACHE_URL`) — optional dedicated SWR cache Redis URL (`redis://` or `rediss://`) for `CACHE_GENERATION_BUMP` outbox events. Without it, `REDIS_CACHE_HOST` or the primary Redis config is used. The worker also accepts `GO_WORKER_CACHE_REDIS_HOST/PORT/USERNAME/PASSWORD/TLS` and the API-compatible `REDIS_CACHE_HOST/PORT/USERNAME/PASSWORD/TLS` variables.

The API can independently route `sessions`, `rate limits`, `pub/sub`, `queues`, `presence`, `activity/views buffers` and `cache` using its `REDIS_*_URL` variables. The API and Go Worker must point to the same buffer endpoint for those shared keys. Each process connects directly to its configured Redis TCP endpoint; the Cloudflare Smart Gateway is not a Redis TCP proxy and never receives Redis passwords. REST-only Redis providers need a purpose-built HTTPS adapter and are not compatible with these socket URLs. Stateful services use one authoritative endpoint/provider-managed HA rather than round-robin writes to unrelated Redis instances.

## Go-owned transactional Outbox (opt-in)

The Go Outbox worker is disabled by default. After deploying the Go and API
versions together, set `GO_WORKER_OUTBOX_ENABLED=true` on the Go service and
keep `GO_WORKER_URL` plus `GO_WORKER_TOKEN` configured on the API. Go claims
only the event types implemented and allowlisted in `internal/outboxevents`; if an
unrecognized pending event type appears, the protected status endpoint reports
Go as not eligible and the Express worker keeps consuming the queue. Both
consumers use the same PostgreSQL `SKIP LOCKED` claim and `lockedBy` lease
fields, so a temporary Go outage falls back without introducing a second
independent queue.

Go owns source-event claiming, the lease heartbeat, retry scheduling,
quarantine, health checks, and pruning of processed Outbox rows. For
`SAVED_SEARCH_MATCH_NOTIFICATION`, `SAVED_SEARCH_MATCH_SCAN`,
and `FOLLOWED_ACTIVITY_NOTIFICATION`, it commits notification rows and durable
push-dispatch intents atomically, then
keeps the event lease and `notificationsPublishedAt` marker pending until the
notification rows have been paged to Express. Express runs the shared
unread-cache/SSE lifecycle and acknowledges the marker only after the callback
has completed. A second recovery poller in each service can reclaim stale
fan-out leases, so a worker restart or a lost callback response does not leave
those events permanently stranded. Express's compatibility path uses the same marker protocol when it
processes saved-search scans or marketplace-order notifications. Push delivery remains on the durable push-dispatch worker.
Express retains the process-aware Redis/SSE publisher and unread-count cache
invalidation through the bounded internal callback. The Express worker
continues to process source Outbox events whenever Go is unavailable or
explicitly disabled. Its durable push-dispatch consumer is separately
controlled by `GO_WORKER_PUSH_DISPATCH_PRIMARY_ENABLED`; see the Go-owned
Notification Push Dispatch section below. The callback payloads are split by
serialized byte size (40KB maximum per request) to remain below Express's 50KB
JSON parser limit.

The Go service requires `GO_WORKER_API_URL`, `GO_WORKER_TOKEN`, and the same
cache Redis connection used by Express for `CACHE_GENERATION_BUMP`. If these
are missing, Go refuses to start with Outbox enabled rather than claim events
whose post-commit notification fan-out it cannot complete. Apply Prisma migration
`20261129190000_outbox_notification_fanout_retries` before enabling this worker;
Go readiness checks for the `notificationsPublishedAt` column and its supporting
index. The existing Outbox and idempotency-ledger tables are otherwise reused.

## Go-owned analytics ingestion and summary reads

The public `POST /analytics/events` contract stays in Express: it applies the
existing unauthenticated rate limit and Zod validation, and resolves an
optional verified user ID. Express then sends the bounded batch to Go at
`POST /internal/analytics/events`. Go revalidates the event allowlist, session
IDs, metadata object size, paths/referrers, and batch size, then appends the
events to the shared Redis `analytics_buffer:pending` list. It does not write
analytics rows synchronously on the public request path. The API asks Go to
flush this queue every 10 seconds through
`POST /internal/jobs/analytics-buffer-flush`; each run processes at most five
500-event batches, after replaying up to five staged inflight batches.

Each client event has a stable `eventId`. Express generates one for older
clients that do not send it. The write path uses a dedicated
`requestJsonWithGoIdempotentFallback` helper (separate from the read-only Go
fallback helper) and a batch idempotency key derived from the sorted event IDs.
That value is used as the existing `analytics_events.id` primary key. The
queue's `analytics_buffer:inflight` hash is staged before the pending list is
trimmed. A worker inserts each batch with `ON CONFLICT DO NOTHING`, then
acknowledges the Redis entry only after the database write succeeds. Replaying
a batch after an ambiguous commit is therefore safe. Malformed events are
preserved in `analytics_buffer:dead_letter` for inspection; repeated event IDs
are treated as duplicates, not as corrupt events. The pending queue is capped
at 5,000 events; when Redis is unavailable or the queue is full, Express
falls back to `createMany(skipDuplicates: true)` using the same IDs. The
PostgreSQL primary key remains the durable idempotency boundary. The Go request
timeout is 1.5 seconds so a sleeping/unavailable worker does not stall the
analytics beacon for the long timeout used by read-only admin summaries. No
additional analytics-table migration is required for this buffer. The browser
beacon remains best-effort and retains its existing HTTP 202 contract.

The admin-only `GET /admin/analytics/summary` route remains authenticated by
Express. After its existing date-range validation, Express requests
`POST /internal/analytics/summary` from Go. Go computes event totals, trend
buckets, top categories (including category display names), and distinct
session funnels. Date boundaries are normalized to UTC to match Prisma Date
handling, and the two funnel response objects retain the exact three-field
Express contract (including zero values). A bounded 6-second database context
protects the worker; if Go is unavailable, times out, or returns an invalid
payload, Express runs the existing Prisma/SQL summary implementation. Funnel
calculations continue to use distinct session IDs over the whole requested
range and are not approximated by daily sums.

These routes use the existing `GO_WORKER_URL` and `GO_WORKER_TOKEN` API
settings. The daily aggregation phase adds the migration
`20261102100000_add_analytics_daily_rollups`; apply it with
`npx prisma migrate deploy` before the new scheduled job runs. The first
backfill can only aggregate raw rows that still exist at rollout time; it
cannot reconstruct analytics events already deleted by older retention runs.
Go rebuilds up
to 14 missing UTC days per invocation from the configured raw-retention window,
refreshes the latest three completed days, and keeps compact rollups for at
least 400 days. The completion ledger also records zero-event days, so a
summary never mistakes an unprocessed date for an empty date. The raw
`analytics_events` table remains authoritative. Retention removes rows after
the configured `ANALYTICS_RETENTION_DAYS` cutoff only when their UTC date has
completed rollup coverage; uncovered days are temporarily retained during
backfill rather than discarded.

The Go summary uses rollups for fully covered UTC days and reads partial edge
days or days without a completion marker from raw events. Weekly views are
formed by summing daily rollups using PostgreSQL's `date_trunc('week', ...)`;
category totals use the same complete-day/raw-edge combination. Funnels remain
exact `COUNT(DISTINCT sessionId)` queries over raw events because daily distinct
counts cannot be safely summed when a session spans multiple dates. Therefore
historical funnel values older than raw-event retention remain subject to the
same raw-retention limit; the rollups preserve totals, trends, and category
counts, not arbitrary-range distinct-session sets.

`report:analytics-rollup` runs before `report:cleanup-analytics` in both the Go
and Express scheduler definitions. Retention also has a hard safety gate: it
can delete an old raw event inside the active rollup window only when its UTC
date exists in `analytics_rollup_days`. Dates already older than that configured
window remain subject to the raw-retention policy. During the first bounded
backfill (14 missing days per run), deletion is deferred for uncovered dates,
preventing loss of raw events that should be represented by rollups even if
rollup fails or retention runs independently.
When Go is unavailable, the compiled Express adapter uses the same
transaction-scoped PostgreSQL advisory lock and the same backfill/refresh
policy. The same coverage gate is implemented in both retention paths. The
rollup migration is reported as `analyticsRollups` in
`GET /internal/diagnostics`.

## Go-owned saved-search matching

Normal ad creation, ad republication, product creation, and service-listing
creation write a `SAVED_SEARCH_MATCH_SCAN` event inside the same Prisma
transaction as the entity. The payload contains only the entity fields needed
for matching plus a database-generated `snapshotAt`; no request waits for a
global saved-search scan. Go loads at most 500 saved searches per page using
`createdAt <= snapshotAt` and an ID cursor, evaluates the `AD`, `PRODUCT`, or
`SERVICE_LISTING` filters, and commits the cursor with idempotent notification
and durable push-dispatch rows. A worker restart resumes from the last committed
page. Owner accounts are excluded and legacy searches without a `type` still
default to `ads`.

The Go matcher mirrors the API's Arabic normalization, synonym expansion,
optional modifiers, typo tolerance, morphology, stop words, and price/category/
city/condition filters. Its test corpus contains 72 reference cases captured
from the original TypeScript query matcher. Express retains a bounded keyset
fallback for the same event; Go remains opt-in until both services are deployed
together. Enable the Go worker with `GO_WORKER_OUTBOX_ENABLED=true`, then enable
API primary mode with `GO_WORKER_OUTBOX_PRIMARY_ENABLED=true` only after the
protected Go status endpoint reports the worker eligible. Keep `GO_WORKER_URL`
and `GO_WORKER_TOKEN` configured on the API, and apply migration
`20261129190000_outbox_notification_fanout_retries` before enabling primary
mode. Express owns the post-commit SSE/unread-cache lifecycle; Go stores durable
notification and push-dispatch intents. The separate push-dispatch worker and
provider-specific Web Push handling retain their existing rollout controls.

## Express fallback integration

Set `GO_WORKER_URL` and `GO_WORKER_TOKEN` in the API environment. Prefer the private Render service URL for calls originating inside Render. The scheduled workflow in `.github/workflows/cron.yml` runs on a GitHub-hosted runner, so its `GO_WORKER_URL` GitHub Actions secret must instead be a public HTTPS worker URL reachable from GitHub (the Bearer token remains required). These may be different URL values in Render and GitHub settings. Leave the workflow secret unset to use the Express fallback from GitHub Actions. The daily Go scheduler executes analytics rollup, analytics retention, failed-task retention, and story cleanup natively when their validated configuration is present. The individual `report:cleanup-analytics`, `report:cleanup-tokens`, `report:cleanup-notifications`, `report:cleanup-failed-tasks`, and `report:notification-digest` scripts still use the shared Express coordinator as a direct-invocation/compatibility path: they try Go first, then use the bounded Prisma fallback when Go is unavailable. A `409` means another Go worker already owns that job; Express skips the duplicate run. The existing admin-only `GET /export/users.csv` and `GET /export/reports.csv` routes remain authenticated by Express, then proxy to `/internal/exports/users.csv` or `/internal/exports/reports.csv` on Go. Go streams at most 5,000 rows into a temporary file and starts the HTTP body only after the query completes; on a pre-stream Go failure, Express uses the existing Prisma CSV exporter. If streaming has already begun, Express never attempts a second response. The authenticated seller route `GET /sales/smart-insights` is also kept in Express; after `requireUser`, it sends only that verified `userId` to `/internal/reports/sales-insights`. Go combines the current/previous-period, customer, overdue, low-stock, and top-product aggregations into one PostgreSQL statement, returning the same insights payload. If Go fails or times out (2.5 seconds), the existing `salesInsightsService.get()` runs in Express. Analytics retention uses advisory lock ID `731904281`; token cleanup uses `731904282`. Notification retention uses lock ID `731904283`; failed-background-task retention uses `731904284`; and notification digest uses `731904285`. Each lock ID is shared by the corresponding Go and Express implementation.

If `GO_WORKER_URL` is unset, the existing Express implementations remain active: bounded Prisma fallbacks for maintenance, the current sales-insights service, and the current Prisma CSV exports. The worker is optional and does not become the primary HTTP API.

## Auth-token retention request

The API calls this endpoint with an empty JSON object; the retention cutoff is calculated by Go at execution time.

```sh
curl -i -X POST \
  "$GO_WORKER_URL/internal/jobs/auth-token-retention" \
  -H "Authorization: Bearer $GO_WORKER_TOKEN" \
  -H "Content-Type: application/json" \
  --data '{}'
```

A successful response includes aggregate `deleted`, `batches`, `passwordResetDeleted`, and `emailVerificationDeleted` counts. The endpoint never returns token values or row IDs.


## Notification-retention request

The API sends the configured 90-day policy to this endpoint. Only read notifications older than the cutoff are eligible. A notification is retained whenever it has a push dispatch with `processedAt IS NULL`; this includes pending, retryable, leased, and dead-lettered dispatches. This prevents the notification foreign-key cascade from removing push recovery data.

```sh
curl -i -X POST \
  "$GO_WORKER_URL/internal/jobs/notification-retention" \
  -H "Authorization: Bearer $GO_WORKER_TOKEN" \
  -H "Content-Type: application/json" \
  --data '{"retentionDays":90}'
```

The result contains aggregate `deleted`, `batches`, `cutoff`, and `retentionDays` fields. The bounded batch size is 500. The Express fallback takes the same advisory lock for each transaction-sized batch; a lock conflict skips the fallback rather than racing an active Go run.


## Failed-background-task retention request

The API sends `env.reports.failedTaskRetentionDays` (default 30). Only rows with `resolved = TRUE`, a non-NULL `resolvedAt`, and `resolvedAt` older than the cutoff are eligible. The unresolved backlog remains in PostgreSQL and is summarized by task type after the retention pass.

```sh
curl -i -X POST \
  "$GO_WORKER_URL/internal/jobs/failed-task-retention" \
  -H "Authorization: Bearer $GO_WORKER_TOKEN" \
  -H "Content-Type: application/json" \
  --data '{"retentionDays":30}'
```

The response contains only aggregate `deleted`, `batches`, `cutoff`, and `retentionDays` fields. The Express fallback uses the same advisory lock, retention predicate, and 500-row batches. The supporting partial index is created by migration `20261030100000_failed_background_task_retention_index`; it is created concurrently and is not represented in `schema.prisma` because this Prisma 5 schema does not model partial indexes.

## Daily notification-digest request

The endpoint accepts only an empty JSON object. Go performs the grouping and writes each digest plus its source-row `readAt` updates atomically in PostgreSQL. It processes 100 users per keyset batch; the Express fallback uses the same SQL and advisory lock. The supporting partial index is created by migration `20261030110000_notification_digest_candidates_index`.

```sh
curl -i -X POST \
  "$GO_WORKER_URL/internal/jobs/notification-digest" \
  -H "Authorization: Bearer $GO_WORKER_TOKEN" \
  -H "Content-Type: application/json" \
  --data '{}'
```

The result contains only `digestsCreated`, `rowsMarkedRead`, and `batches`.


### Sales smart-insights report endpoint

- `POST /internal/reports/sales-insights` with `{"userId":"<authenticated-user-id>"}` returns the seller's sales KPIs, 30-day forecast, top products, and Arabic insights.
- The public `/sales/smart-insights` route remains in Express behind its existing authentication middleware. Express never accepts the seller ID from the public request; it forwards `requireUser(req).userId` using the worker Bearer token.
- Go performs the aggregates in one SQL statement and returns at most 10 top products. The request is read-only and uses a 2-second Go query deadline; Express falls back after its 2.5-second worker-call timeout.
- No migration is required; the existing `sale_records(sellerId, soldAt)`, `sale_items(saleId)`, customer, store, product, and seller-profile indexes are used.

Example internal request (do not expose this route to browsers):

```sh
curl -i -X POST \
  "$GO_WORKER_URL/internal/reports/sales-insights" \
  -H "Authorization: Bearer $GO_WORKER_TOKEN" \
  -H "Content-Type: application/json" \
  --data '{"userId":"seller-cuid"}'
```


## Go-owned daily scheduler (phase 1)

The daily scheduled-job coordinator is now owned by Go through
`POST /internal/scheduler/run-due`. It calculates due business dates in
`Asia/Gaza`, preserves the existing weekday one-day catch-up behaviour, and
claims/completes/fails rows in the existing `scheduled_job_runs` ledger. The
job list and ordering match `apps/api/src/scripts/runScheduledJobs.ts`.

Go executes `report:analytics-rollup`, `report:cleanup-analytics`,
`report:cleanup-failed-tasks`, and `report:cleanup-stories` natively when the
validated shared retention settings and (for stories) Cloudinary credentials
are present. The remaining claimed jobs are delegated to the API's private
`POST /internal/go-worker/run-scheduled-job` adapter, which accepts only its
allowlisted names and launches the matching compiled `dist/scripts/*.js`
entrypoint directly. The Express scheduler fallback also has a compiled
`rollupAnalytics.js` adapter. This preserves the bounded Express fallback and
post-commit effects for delegated jobs. Go does not accept arbitrary commands
or script paths.

Configuration:

- On the **Go Worker** service, set `GO_WORKER_API_URL` to the Express API's
  HTTPS origin reachable from Go (for example,
  `https://marketplat-nz19.onrender.com`), without a path.
- Configure the same `GO_WORKER_TOKEN` on both the Go Worker and API services.
- In GitHub Actions, set `GO_WORKER_URL` to the public HTTPS Go Worker origin
  and `GO_WORKER_TOKEN` to that same secret. The GitHub runner invokes Go first;
  if Go fails, the Express fallback runs and the workflow succeeds only if that
  fallback also succeeds. The Go request is bounded to 45 minutes so the
  workflow retains time to install Node dependencies and run the fallback;
  each delegated job has a 40-minute upper bound.
- The API production build must include `dist/scripts/*.js` (the normal
  `npm run build` output). The adapter returns an error when a mapped script
  is absent; Go records the failure and the workflow can use the Express
  scheduler fallback.

If Go is unreachable, not configured, or reports one or more failed jobs,
`.github/workflows/cron.yml` runs the existing `npm run cron:scheduled` Express
scheduler. Both schedulers use the same PostgreSQL ledger and the existing
75-minute stale-RUNNING reclaim rule, so completed jobs are not repeated and
an actively running job is not claimed twice. No database migration is
required; this uses the existing `scheduled_job_runs` table.

The Express scheduler remains as an operational fallback. Its presence is
intentional, not a second always-on scheduler. Do not add an independent cron
trigger to the API service while GitHub Actions is the configured daily trigger.

## Run locally

```sh
cd apps/go-worker
go mod tidy
go test ./...
DATABASE_URL='postgresql://...' GO_WORKER_TOKEN='replace-with-a-long-random-secret' go run ./cmd/server
```

In another terminal, run the API with `GO_WORKER_URL=http://localhost:8081` and the same token, and run the Go worker with `GO_WORKER_API_URL=http://localhost:4000` (or the API's local origin). To exercise the old Express fallback, leave `GO_WORKER_URL` unset in the API/GitHub runner.

## Go integration tests

The integration build tag exercises real PostgreSQL/Redis recovery and the
search/recommendation materialized-view migrations. Run them against disposable
services (the tests create and drop isolated PostgreSQL schemas; Activity
buffer integration uses Redis database 15):

```bash
cd apps/go-worker
MARKETPLAT_TEST_DATABASE_URL='postgresql://postgres:postgres@localhost:5432/marketplat_go_test?sslmode=disable' \
MARKETPLAT_TEST_REDIS_ADDR='127.0.0.1:6379' \
go test -tags=integration -race ./internal/activitybuffer ./internal/outboxworker ./internal/searchindex ./internal/recommendationindex
```

GitHub Actions runs the same package set in `go-worker-integration` with
PostgreSQL and Redis service containers. This suite is separate from ordinary
unit tests so local development does not require those services.

## Operational caveat

This moves selected batch execution, digest aggregation, admin CSV generation, and sales-insights aggregation out of the Express process, reducing Node-side memory and event-loop work. The sales-insights fast path reads at most the same deterministic 5,000 sale-item sample as the Express fallback; both implementations use ascending `createdAt,id` order for that sample. PostgreSQL remains shared with Express on Aiven, so SQL CPU, I/O, locks, and WAL are not offloaded to a separate database. Measure job duration, database CPU, lock waits, and WAL volume before expanding this worker; keep this as a staged rollout rather than moving every scheduled or request-path task at once.

Maintenance jobs run on the same pinned database connection that owns their advisory lock. This also works when `DB_MAX_OPEN_CONNS=1`, avoiding a pool-starvation deadlock while the lock connection is checked out. CSV and sales-insights read requests use the regular bounded connection pool and do not acquire a maintenance-job lock. When the only pool connection is occupied by a job, `/healthz` returns HTTP 200 with `status: busy` instead of causing the hosting platform to restart a healthy long-running worker; it probes PostgreSQL again when a spare connection is available.

### Admin CSV export endpoints

- `GET /internal/exports/users.csv` — streams `users.csv`, capped at 5,000 users.
- `GET /internal/exports/reports.csv` — streams `reports.csv`, capped at 5,000 reports.

Go writes each CSV to a temporary file first. If the DB query or file generation fails before HTTP streaming begins, Express can still return the existing Prisma export. No fallback is attempted after streaming starts, because sending a second CSV body would corrupt the download.

These endpoints are not public API routes. Keep them behind the worker Bearer token; the public admin routes must continue to enforce `requireMinRole(ROLES.ADMIN)` in Express. The worker applies the same column order, deterministic descending `soldAt`/ID ordering, seller scope, CSV escaping, and formula-injection prefix as the Express fallback. Sales CSV exports are complete rather than capped at one 5,000-row page: Go fetches bounded 5,000-row keyset batches, while Express fallback pages through the full filtered result set in 500-row batches. CSV output is not cached. The sales export worker deadline is 60 seconds and the API-to-worker request timeout is 9 minutes; other admin CSV exports retain their shorter default deadline.


## Phase 6 — workload offload and fallback

Phase 6 extends the worker beyond retention and reports. The following routes are protected by the same Bearer token and use the same PostgreSQL advisory-lock IDs in Go and Express:

| Workload | Go endpoint | Frequency / behaviour |
|---|---|---|
| Seller sales CSV export | `POST /internal/exports/sales.csv` | Express authenticates and validates seller filters, then streams the complete matching report through 5,000-row keyset pages; Express Prisma fallback remains available |
| Weekly ad/store/service view reports | `/internal/jobs/weekly-ad-views`, `/weekly-store-views`, `/weekly-service-views` | scheduled; creates notification + durable push-dispatch and advances exact view snapshots in one transaction |
| Seller response metrics | `/internal/jobs/seller-response-metrics` | scheduled; set-based CTE/UPDATE over the rolling 90-day window |
| Daily sales reminder, overdue debt, overdue installments, weekly sales report | `/internal/jobs/sales-daily-reminder`, `/sales-debt-reminder`, `/sales-overdue-installments`, `/weekly-sales-report` | scheduled; idempotent notification + push-dispatch writes in one transaction |
| User activity buffer flush | `/internal/jobs/activity-buffer-flush` | Express continues appending to Redis every request; Go drains up to 500 entries into PostgreSQL per run |
| Ad views buffer flush | `/internal/jobs/views-buffer-flush` | Express continues INCR/dedup in Redis; Go drains counters in bounded SCAN batches and applies set-based SQL updates |
| Selected transactional outbox events | `/internal/outbox/execute-event` | Go handles `USER_ACTIVITY_RECORD`, `SAVED_SEARCH_MATCH_NOTIFICATION`, `SAVED_SEARCH_MATCH_SCAN`, `FOLLOWED_ACTIVITY_NOTIFICATION`, `MARKETPLACE_ORDER_NOTIFICATION`, and `CACHE_GENERATION_BUMP`; saved-search scans for ads/products/services are keyset-paged in Go with a cursor checkpoint committed atomically with notification and push-dispatch rows; the matcher mirrors the API's Arabic normalization, synonyms, typo tolerance, morphology, optional modifiers, and entity-specific filters; Express remains the automatic compatibility fallback; notification-producing events retain a lease after the database commit and are not considered fully published until their durable notification rows have been paged through the notification lifecycle; push delivery remains on the durable push-dispatch worker; Go handles cache-generation invalidation |
The durable notification-fan-out handoff requires Prisma migration `20261129190000_outbox_notification_fanout_retries` before enabling Go Outbox primary mode. The migration adds `outbox_events.notificationsPublishedAt`; Go readiness deliberately refuses to start its Outbox worker until this column exists. Keep completed-event retention conditional on this marker being non-NULL so an event with committed notification rows cannot be pruned before its post-commit fan-out is acknowledged.

Both Redis buffer routes use the shared buffer service (`GO_WORKER_BUFFER_REDIS_URL` / `REDIS_BUFFER_URL`, or the legacy `GO_WORKER_REDIS_URL` / `REDIS_URL`) and keep request-path Redis writes in Express. Activity batches are moved atomically from `activity_buffer:pending` into `activity_buffer:inflight` before the source list is trimmed. Go and Express both replay the staged payload into PostgreSQL with stable activity idempotency keys, then remove the inflight hash entry only after the database write succeeds. An ambiguous insert or lost HDEL reply is safe to replay because `skipDuplicates` / `ON CONFLICT DO NOTHING` uses the same idempotency key. The inflight hash has no TTL and must be protected from eviction; verify the Redis provider's persistence/restart behaviour. View counters are likewise moved atomically into `views_buffer:inflight` before the source counters are deleted. Go and Express then apply each staged batch in a PostgreSQL transaction that inserts a unique `view_buffer_flush_batches` receipt alongside the ad increments. The Redis inflight entry is acknowledged only after the DB transaction commits. Both inflight hashes must be protected from eviction, and provider persistence/restart behaviour must be verified. Receipt rows are retained as replay tombstones; do not delete them without a cleanup process that also verifies the corresponding Redis inflight entry is absent. Express and Go use the same advisory lock for each buffer route, so they cannot flush the same buffer concurrently during an API timeout or worker handoff.

The sales notification workflow `.github/workflows/sales-notifications.yml` now triggers hourly; the API script selects jobs using `Asia/Gaza` local time. Configure `GO_WORKER_URL` and `GO_WORKER_TOKEN` in GitHub Actions secrets, using a public HTTPS Go URL reachable from the runner. The Render Express service should use its private service URL when supported.

Go creates database-side notification handoffs and, behind explicit feature flags, owns durable push dispatch, FCM, and native Web Push (VAPID/RFC 8291). The authenticated Express provider adapter remains available as a staged fallback when a Go provider is not configured. Email can also be delivered through the encrypted Go email outbox described below. Public HTTP validation, authentication, authorization, payment decisions, and response contracts remain in Express; the goal is to move expensive post-commit/background execution, not to duplicate the API.


## Phase 7 — listing and request lifecycle sweeps

Phase 7 offloads two additional scheduled jobs that are database-only or whose
non-database side effects can safely remain owned by Express:

| Workload | Go endpoint | Behaviour |
|---|---|---|
| Expire open marketplace requests | `/internal/jobs/expire-open-requests` | Changes only `OPEN` requests with a non-NULL `expiresAt <= now` to `EXPIRED`, in batches of 1,000. Requests with no expiry and requests already accepted/cancelled are preserved. |
| Demote stale ad boosts | `/internal/jobs/demote-stale-boosts` | Clears `isFeatured` and `isPinned` only for `ACTIVE` ads whose `updatedAt` is older than the API-supplied `staleBoostDays` (default 60), in batches of 1,000. The ad status and other fields are unchanged. Supports the API's `DRY_RUN` setting. |

Both jobs use the Go process-local gate plus session-level PostgreSQL advisory
locks `731904296` (open request expiry) and `731904297` (stale boost demotion).
The Express fallbacks use the same IDs with transaction-scoped advisory locks and
bounded SQL batches. The partial indexes in migration `20261030120000_go_worker_phase7_lifecycle_indexes` support both candidate scans. They are created concurrently and intentionally are not represented in `schema.prisma` because Prisma 5.22 does not model partial indexes.

For stale boost demotion, Express remains responsible for the ads Redis
cache-generation bump and Cloudflare edge purge. The Go-success hook runs only
after a validated successful response; failure of that best-effort hook never
causes Express to repeat the already-committed database job. The Express
fallback performs the same cache refresh after its database batches commit.

The promotion lifecycle and expired-story cleanup are handled by the Go-first
jobs added in Phases 10–11 below. Express retains equivalent SQL/Cloudinary
fallbacks using the same advisory locks. Story cleanup additionally requires
the Go service to receive `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, and
`CLOUDINARY_API_SECRET`; if they are absent, the Go endpoint returns `503` and
Express performs the fallback when its own Cloudinary environment is configured.
The daily GitHub Actions workflow receives the matching Cloudinary secrets for
that fallback path.

## Phase 8 — stale service-request expiry

`POST /internal/jobs/expire-service-requests` moves only service requests with
`status = PENDING` and `createdAt` older than the existing seven-day TTL to
`EXPIRED`. It preserves the `respondedAt IS NULL` system-expiry marker and
rechecks the status/age in the write statement so a concurrently answered
request is not overwritten. Work is bounded to 200 rows per SQL statement and
at most 50 batches per run, matching the former Express ceiling of 10,000 rows.

For customers whose `serviceQuotes` preference allows notifications (missing
preference keys still default to enabled), the same SQL statement also inserts
the `SERVICE_REQUEST_UPDATE` in-app notification and its durable push-dispatch
row. This closes the old crash gap between changing the request status and
creating the notification. Push delivery remains in the existing Express push
worker/provider path. Express performs unread-count invalidation, SSE delivery,
and the existing email-fallback scheduling only after the committed write. If
Go is unavailable, Express runs an equivalent parameterized SQL fallback under
the same advisory lock.

The Go handler and Express fallback share advisory lock `731904298`. The
existing `service_requests(status, createdAt)` index supports the ordered due
scan; no schema migration or new Render environment variable is required. The
scheduled-job entry remains `report:expire-service-requests`.


## Phase 9 — ad expiry warnings and terminal expiry

`POST /internal/jobs/expire-ads` handles the same daily 60-day ad lifecycle as
the former Express script. It first warns eligible `ACTIVE` ads with
`flaggedForReview = FALSE`, a non-null `expiresAt` within the next seven days,
and `expirationNotifiedAt IS NULL`. It then transitions all due `ACTIVE` ads
with `expiresAt <= now` to `EXPIRED` (including flagged ads, matching the old
script). Both paths use ordered, `SKIP LOCKED` batches of 500, with a maximum
of 20 batches per path in one run.

Each warning marker or terminal status change and its matching in-app
notification plus durable push-dispatch row commit atomically. Notification
keys are stable per ad/event to prevent duplicate in-app rows. Express still
performs unread-cache invalidation, SSE and email-fallback scheduling after
commit. After one or more ads become `EXPIRED`, Express also runs the existing
ads/home cache-generation bump followed by the Cloudflare edge purge. A failure
in these post-commit operations is logged and never causes the DB lifecycle
job to be repeated.

The Go handler and Express SQL fallback share advisory lock `731904299`.
There are no new migrations or environment variables. The existing
`report:expire-ads` scheduled entry continues to invoke the same script.


## Phase 10 — promotion lifecycle

`POST /internal/jobs/promotion-lifecycle` now handles all three promotion
transitions: `SCHEDULED -> ACTIVE`, the one-time 24-hour expiry warning, and
`ACTIVE -> EXPIRED`. It preserves the original notification audiences and copy:
owner lifecycle notifications are sent only when the owner's
`notificationPreferences.myPromotions` value is explicitly `true`; missing or
false values do not receive those owner notifications, matching the original
script's raw-SQL check. On the start transition, all store followers receive the same in-app and
durable-push notification, regardless of `storeUpdates`. This deliberately
retains the legacy `myPromotionsExpiring.ts` behavior: its `notifyFollowers`
path did not filter followers by notification preferences.

Each transition and its notifications / durable push-dispatch rows are written
in a single PostgreSQL statement per batch. Stable idempotency keys prevent
re-runs from duplicating owner or follower notifications. The started event
is independent of the owner's preference: store followers still receive it
when the owner has opted out. Batch size is 100, up to 50 batches per
lifecycle phase per run. If the ceiling is reached, the next 15-minute run
continues the backlog.

The Go and Express implementations share advisory lock `731904301`. The
Express script `report:promotion-lifecycle` remains the coordinator and SQL
fallback. `.github/workflows/promotion-lifecycle.yml` runs it every 15 minutes;
configure GitHub Actions secrets `GO_WORKER_URL` and `GO_WORKER_TOKEN` so the
GitHub-hosted runner can reach the public HTTPS Go Worker URL. Keep the Render
Express service's own `GO_WORKER_URL` set to its preferred private worker URL.
The workflow still needs `DATABASE_URL` and `REDIS_URL` for its Express fallback
and post-commit unread-cache / SSE publication. The promotion workflow no longer
needs VAPID or Firebase credentials because provider delivery is handed to the
existing durable notification-push worker.

Migration `20261030130000_go_worker_phase10_lifecycle_indexes` adds three
partial indexes for scheduled starts, active expiry, and active-unwarned
expiry. They use `CREATE INDEX CONCURRENTLY` to avoid blocking writes, so the
migration runner must not wrap this migration in an explicit transaction. Apply
it through the existing Prisma migration deployment before activating this
version. No new secret is introduced for this phase.

## Phase 11 — expired-story media cleanup

`POST /internal/jobs/cleanup-expired-stories` selects expired stories in
`(expiresAt, id)` order and deletes their Cloudinary image before deleting the
story row. A Cloudinary failure leaves the row intact; a database failure after
a successful Cloudinary delete also leaves the row for retry. Cloudinary's
`not found` response is treated as success so the second case is idempotent.
The worker uses the signed Upload API `/image/destroy` request with SHA-1
signature, bounded HTTP timeout, bounded parallel deletion, and a per-run cap
of 300 candidate rows. Story media uploads use the image resource type, so the
cleanup matches the existing `deleteMedia(publicId)` default.

The Go and Express implementations share advisory lock `731904300`. The
Go scheduler executes `report:cleanup-stories` directly when Go has Cloudinary
credentials; otherwise it delegates to the API adapter, which uses the existing
Cloudinary SDK and same retry rule. The separate HTTP endpoint remains available
for the Express-first fallback path. Configure `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, and
`CLOUDINARY_API_SECRET` as secret environment variables on the Go Worker Render
service. Also add those three GitHub Actions secrets for the daily workflow's
Express fallback; `.github/workflows/cron.yml` passes them only to the scheduled
job process. Use the same account values as the Express Render service. The
daily runner also requires `GO_WORKER_URL` (public HTTPS URL reachable from
GitHub Actions) and `GO_WORKER_TOKEN`. These secrets are never sent to the
browser or written to job logs.

## Production verification still required

Unit tests and static checks do not prove that the SQL runs against the actual
Aiven schema, that the Cloudinary credentials are accepted by the production
account, or that Render has both deployed versions. After applying migration
`20261030130000_go_worker_phase10_lifecycle_indexes`, deploy the Go Worker and
Express API from the same revision, set the three Cloudinary variables on the
Go service, and inspect the job logs. A successful Go response reports
`promotion lifecycle job completed` or `cleanup expired stories job completed`;
Cloudinary failures should increment `mediaDeleteFailed` while keeping the
corresponding story rows for a later retry.

## Opt-in FCM delivery pilot (durable outbox and BullMQ targets)

The Go service can send one FCM delivery target through Firebase HTTP v1 while Express continues to own the durable dispatch and per-device delivery ledger. This is deliberately opt-in and disabled by default.

Configure the Go service with the same Firebase service-account variables already used by the API:

- `FIREBASE_PROJECT_ID`
- `FIREBASE_CLIENT_EMAIL`
- `FIREBASE_PRIVATE_KEY` (PEM; literal `\n` sequences are accepted)

Keep the Firebase service-account variables configured in Express while the inline fallback remains active, and install the same three variables on the Go service. Deploy the Go service first, verify its internal route with a real test device, and only then set `GO_WORKER_FCM_PUSH_ENABLED=true` in the Express API environment. The flag defaults to false; leave it false to keep all per-device FCM sends on the existing Firebase Admin SDK path in Express.

When enabled, both FCM targets claimed by the durable `notification_push_dispatches` worker and per-device `fcm` jobs handled by the BullMQ notification worker use `POST /internal/push/fcm/send`. BullMQ still owns its retry schedule. The inline fire-and-forget `notifyUser` fallback (used when the queue is disabled/unavailable) remains Express-owned in this phase. Express sends only `userId`, the opaque `targetId`, and the notification payload. Go loads the current token from `fcm_device_tokens` with both `id` and `userId`; the raw device token and service-account key never cross the Express-to-Go request or appear in logs. The endpoint requires the existing `Authorization: Bearer <GO_WORKER_TOKEN>` internal credential.

Go obtains and caches a short-lived OAuth access token, sends the FCM HTTP v1 message, and returns one of `sent`, `gone`, `transient`, `failed`, `unconfigured`, or `missing`. Only an explicit FCM `UNREGISTERED` response is treated as a dead token. The stale-token cleanup uses a compare-and-delete predicate on the exact token read, so a concurrent token rotation is not deleted. Other permanent provider errors are not mislabeled as invalid tokens.

Express retains dispatch/target leases, retries, backoff, delivery outcomes, and dead-letter handling. A Go transport error or ambiguous timeout is returned to the existing durable retry path; it is **not** followed by an immediate Express send, because Go may already have submitted the message to FCM. FCM delivery therefore remains at-least-once under ambiguous network failures, not exactly-once. Keep the feature flag disabled until Go credentials and a real test device have been verified.


## Go-owned Notification Push Dispatch (opt-in)

The Go worker can own the durable `notification_push_dispatches` queue and its
per-device delivery ledger. This is separate from the source transactional
Outbox: source Outbox events create the notification rows and push-dispatch
intent atomically; the push-dispatch worker then snapshots device row IDs,
claims each target with a lease, delivers one provider target at a time,
persists each outcome, retries transient errors with bounded exponential
backoff, quarantines exhausted parent dispatches, and prunes completed dispatch
rows after 30 days. It reuses the existing `notification_push_dispatches` and
`notification_push_delivery_targets` tables, including the target lease columns
from migration `20261011170000_notification_push_target_leases`; no new database
migration is introduced by this feature.

Configure the Go service with:

- `GO_WORKER_PUSH_DISPATCH_ENABLED=true` to start the Go dispatch loop. It is
  disabled by default.
- `GO_WORKER_API_URL` and `GO_WORKER_TOKEN` so the worker can verify and use the
  authenticated Express provider adapter for Web Push. The worker will keep
  retrying readiness while Express is unavailable, and the API continues to
  consume the queue until Go reports active.
- `DB_MAX_OPEN_CONNS=4` when both `GO_WORKER_OUTBOX_ENABLED` and
  `GO_WORKER_PUSH_DISPATCH_ENABLED` are enabled. This reserves enough pool
  capacity for independent Outbox/dispatch operations and lease heartbeats.
- `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, and `FIREBASE_PRIVATE_KEY` are
  optional on Go. If the Go service-account key is valid, FCM is sent directly
  from Go. If it is missing or invalid, Go calls the authenticated Express
  adapter, which uses the existing Firebase Admin service and credentials.

On the **API service**, configure `GO_WORKER_URL` and the same
`GO_WORKER_TOKEN`. After deploying both revisions and verifying the Go status
route, set `GO_WORKER_PUSH_DISPATCH_PRIMARY_ENABLED=true`. Express pauses its
own push-dispatch polling only while the protected Go status route returns
`enabled: true`; when Go is disabled, unhealthy, unreachable, or not ready,
Express resumes its existing durable consumer automatically. Both consumers
still use PostgreSQL `FOR UPDATE SKIP LOCKED` and the same lease columns, so a
rolling handoff does not create parallel ownership of a dispatch or target.

Go owns dispatch/target claims, target snapshotting, lease heartbeats, quiet-hour
deferral, retry scheduling, per-target outcome persistence, dead-letter
quarantine, and completed-dispatch retention. FCM is sent directly through the
Go HTTP v1 client when its credentials are valid. When a valid VAPID keypair is
configured, Go sends Web Push natively using RFC 8291 `aes128gcm` payload
protection and RFC 8292 ES256 VAPID authorization, preserving TTL, urgency,
topic hashing, and endpoint pruning semantics. If a native provider is absent,
the authenticated Express adapter remains the provider fallback. Endpoint
secrets are read by Go directly from the existing subscription table and are
never logged. When Go does not have valid FCM credentials, the same adapter uses
the existing Express Firebase Admin implementation.

The provider adapter routes are protected by the shared Bearer token and use
strict request allowlists and size limits. Go validates that the dispatch and
target lease schema exists and that the Express adapter is reachable before it
reports itself active. The API status probe is opt-in and short-timeout; a
sleeping or unavailable optional Go service does not receive idle polling unless
the API primary flag is enabled.

Delivery is at-least-once under ambiguous provider/network timeouts: a provider
may accept a push even if the worker loses the response before recording
`SENT`. The durable per-target ledger prevents resending targets already marked
sent, but cannot promise exactly-once delivery across an external provider
boundary. Keep Express provider credentials configured as the fallback path.
The Go poller relinquishes primary status after five consecutive dispatch-claim
failures, causing the protected status endpoint to return `enabled: false` so
Express resumes its local consumer. A bounded two-minute per-dispatch context
also prevents a stuck batch from holding leases indefinitely. The Go process is
not automatically restarted by this circuit breaker; Express remains the
fallback until the worker is restarted or redeployed.
The existing BullMQ notification queue remains Express-owned in this phase;
this Go worker owns only the durable Outbox push-dispatch ledger, not all
fire-and-forget or BullMQ notification flows.

## Operational hardening — Redis buffers, scheduler recovery, and shutdown

The Go worker now handles `SIGTERM`/`SIGINT` by calling `http.Server.Shutdown` with a 20-second deadline. Render deploys therefore allow active jobs to finish and release their session-level PostgreSQL advisory locks before the process exits; only after the deadline does the server force-close remaining connections.

`GET /healthz` remains deliberately database-focused. It returns `busy` while the worker's configured pool is fully occupied rather than allowing Render to restart a worker that is executing a valid long-running job. `GET /readyz` additionally returns `503` until every enabled Outbox, Push Dispatch, and webhook consumer has passed its startup readiness checks. Use `/healthz` for Render liveness so a temporarily unavailable optional integration does not cause unnecessary restarts; use `/readyz` when a caller needs to know that enabled background consumers are active. For detailed dependency diagnostics, call `GET /internal/diagnostics` with the worker Bearer token. It reports PostgreSQL, primary Redis, cache Redis, pool usage, Firebase service-account readiness (`missing`, `invalid`, or `ready`), `view_buffer_flush_batches` / `scheduled_job_runs` / analytics rollup migration readiness, and the optional search-suggestion index state (`fresh`, `stale`, or `missing`). A stale/missing optional suggestion index is not a required-dependency failure because Express falls back to live source queries. The overall diagnostic status is `degraded` if a required dependency or ledger migration is missing/unhealthy. No hosts, credentials, or key material are returned. Redis is optional for database-only Go jobs; `not_configured` is reported distinctly from `unhealthy`.

The daily GitHub Actions scheduler uses the `scheduled_job_runs` table (migration `20261101170000_add_scheduled_job_run_ledger`) to claim each `(jobName, scheduledFor)` once, persist failure state, and skip already-completed jobs. A failed child no longer prevents later due jobs from running; the parent still exits non-zero after the loop so GitHub Actions records the overall run as failed. Failed jobs can be retried by a later invocation, and weekday-restricted jobs can catch up once on the following business day. A `RUNNING` claim is only reclaimed after 75 minutes, longer than the daily workflow's 60-minute timeout. Apply the migration before the first scheduler run after deploying this revision.

### Transactional outbox background process

The transactional outbox poller is an Express/Node background process, separate from the API HTTP process and separate from the Go maintenance HTTP service. The repository contains `src/scripts/runOutboxWorker.ts` and the production command `npm run worker:outbox:prod`; this is intentionally not started by `server.ts`. In Render, configure a **Background Worker** service from the `apps/api` root directory using the same revision and API environment required by Prisma, Redis, push dispatch, and cache invalidation. Build command: `npm ci && npx prisma generate && npm run build`. Start command: `npm run worker:outbox:prod`. Do not use the API web-service start command for this process. Keep exactly one intended outbox service unless deliberately scaling workers; database leases and idempotency protect concurrent consumers, but duplicate service instances still consume DB connections.

Verify after deployment by checking that the process logs `Transactional outbox worker started`, that pending outbox/push-dispatch counts decrease, and that `reportOutboxHealth` continues to report. A configured process is not proof of completed delivery: also inspect retry/dead-letter counts and a test notification's delivery record. The service should have `DATABASE_URL` (and `DIRECT_URL` if required by this project's Prisma config), `REDIS_URL`, and the same provider/cache variables used by its delivery paths. Prefer a worker-specific `DATABASE_URL` with a deliberately small Prisma pool (for example `connection_limit=2&pool_timeout=30`) rather than copying the API service's full pool size; budget all API, Go, and background-worker connections against the database's actual limit. Never create a second copy of Firebase credentials unless the selected Go FCM path is explicitly enabled and the Go service itself is configured.

### View receipt table operations

`view_buffer_flush_batches` is an idempotency ledger, not a disposable cache. Each row represents one uniquely staged batch. It is expected to grow with successful flushes; monitor its row count and disk/index size. Any retention/compaction procedure must preserve receipts for every batch that could still exist in `views_buffer:inflight`, otherwise a delayed replay could double-count views. The current implementation deliberately prioritizes idempotent database replay over automatic receipt deletion. The Redis `views_buffer:inflight` hash has no TTL and must be protected from eviction; verify the provider's persistence/restart behaviour and memory policy before relying on this as crash recovery.

## Go-owned autocomplete suggestion index (opt-in)

The Go worker can refresh a rebuildable PostgreSQL materialized view used by
`GET /search/suggestions`. This is intentionally narrower than the main search
engine: unified full-text search continues to use the existing Arabic-normalized
GIN expression indexes on ads, products, stores, and service listings. PostgreSQL
maintains those GIN indexes automatically as source rows change; duplicating
those documents in a second asynchronously updated index would introduce avoidable
staleness and dual-write risk.

The new `search_suggestions_mv` projection contains active product names, active
store names, active product-category names, and active service-category names.
It keeps the existing source priority (products, stores, product categories,
service categories), stores the same database-defined `arabic_normalize()` form
used by the live query, and has a `text_pattern_ops` B-tree index for prefix
matching. Ads remain excluded from suggestions as before.

Apply Prisma migration
`20261102110000_search_suggestion_materialized_index` before enabling the worker.
The migration creates the materialized view `WITH NO DATA`, so migration time
is bounded. Until the first successful Go refresh, the API automatically uses
the original four live source queries. The first refresh populates the view;
subsequent refreshes use `REFRESH MATERIALIZED VIEW CONCURRENTLY`, so readers
continue seeing the previous committed snapshot while PostgreSQL builds the new
one. Refreshes are guarded by PostgreSQL session advisory lock `731904307` and
run every 10 minutes while the opt-in worker is enabled.

Configure the Go service with `GO_WORKER_SEARCH_INDEX_ENABLED=true` to enable
the refresh loop. It is disabled by default. The protected manual operation is
`POST /internal/jobs/search-index-refresh` with body `{}`; check the protected
`GET /internal/search/index-status` or `GET /internal/diagnostics` for freshness,
row count, refresh duration, and last error. The Go service uses the existing
`GO_WORKER_TOKEN`.

The API uses the projection only while its refresh timestamp is within 30
minutes and not in the future. If it is missing, stale, or the query errors,
Express falls back to the original live SQL queries. The existing Redis and
in-process suggestion caches remain in place. Because Render Free instances can
sleep, the Go refresh loop is not a guaranteed scheduler: the API fallback is
intentional and keeps autocomplete functional when Go is asleep or unavailable.

## Co-view recommendation projection

The Go worker can maintain `recommendation_item_affinity_mv`, a rebuildable
item-to-item projection consumed by the existing Express recommendation
service on ad, product, and service-listing detail pages. It uses AD_VIEW,
PRODUCT_VIEW, and SERVICE_VIEW events from the same browser session, with a
30-minute pair window and a 30-day source window. Repeated views of the same
item in one session count once; at most ten distinct items of each type per
session participate; a pair must appear in at least two distinct sessions;
and each source item keeps at most 40 related items.

The view stores aggregate item IDs, distinct-session counts, and the latest
co-view time only. It never stores user IDs or session IDs. Express rechecks
current item status, moderation visibility, seller suspension, store status,
and optional service type before returning any candidate. If the projection is
not available, existing category and trending recommendations remain the
fallback.

Apply Prisma migration
`20261130170000_recommendation_item_affinity_projection` first. Then enable
`GO_WORKER_RECOMMENDATION_INDEX_ENABLED=true`; this runs in the same serial
index-maintenance loop as autocomplete refreshes, avoiding two simultaneous
long-lived index refresh connections. Verify the first successful population
through the protected `GET /internal/recommendations/index-status` endpoint.
Only then set `RECOMMENDATIONS_COVIEW_ENABLED=true` in the API. Co-view results
are capped at roughly 30% of a detail-page rail (with a one-item minimum for
very short rails); the rest remains filled by the existing
category, city, followed-store, and trending signals. When other independent
workers are enabled, `DB_MAX_OPEN_CONNS` validation reserves one additional
connection for the long-running index refresh (for example, outbox + index
requires at least 3; outbox + push + webhook + index requires at least 6).
The protected manual refresh endpoint is
`POST /internal/jobs/recommendation-index-refresh` with body `{}`.

The worker refreshes every ten minutes. The source window is rolling, so
relationships naturally expire from the next rebuilt generation after their
source events age beyond 30 days. This is a ranking signal, not a replacement
for per-user category personalization, city preferences, or trending fallback.

## Optional Smart Gateway multi-service routing

The Go Worker can be used directly as one origin (the existing setup), or routed
through the MarketPlat Cloudflare Smart Gateway. Gateway mode lets the API keep
calling its existing `/internal/...` paths while the gateway selects a logical
Go service and one of its registered HTTPS replicas.

For Gateway mode, set the API's `GO_WORKER_URL` to the **gateway base path**:

```env
GO_WORKER_URL=https://marketplat-api.esamnajjar6.workers.dev/__go
GO_WORKER_TOKEN=<same-random-internal-token>
```

Set `GO_WORKER_TOKEN` as a Cloudflare Worker secret on `marketplat-api`; it
must match the API ingress token. By default, the gateway forwards this token
to each Go origin, which preserves the current deployment contract. For better
service isolation, optionally set the Worker secret `GO_WORKER_TOKENS_JSON`
to a JSON object keyed by `serviceKey`, for example
`{"analytics":"<GENERATE_32+_CHAR_SECRET>","push":"<GENERATE_32+_CHAR_SECRET>"}`. Replace
each placeholder with a different randomly generated secret of at least 32
characters. When this map is configured, every registered service must have a
valid entry; missing or invalid entries fail closed with 503. All replicas of
one logical service share that service token. The current `apps/go-worker`
monolith accepts one `GO_WORKER_TOKEN` for all its routes: when multiple logical
service keys point to that same process, either omit the per-service map (use
the shared ingress token) or assign the same token to those keys. Different
service tokens require separate Go deployments, each configured with the token
for its registered service. Do not place any token in Registry JSON or
browser-visible configuration. The gateway authenticates the API request,
strips caller Authorization/Cookie headers, and injects the configured
service-specific Bearer token to the selected Go origin.

In `/admin?tab=infrastructure`, use the Go Worker pool to add **one target per
running origin**. Each target has an `id`, a `serviceKey`, a gateway `routePrefix`,
an `upstreamPrefix`, origin URL, weight, priority, timeout, provider, and region.
Multiple targets with the same `serviceKey` must share the same route mapping;
they become replicas of one logical service. Different service keys may use
separate, nested route prefixes. The gateway picks the longest matching route
prefix, so a narrower route takes precedence over a broader route.

Example logical services:

| Service key | Gateway route prefix | Example upstream | Purpose |
|---|---|---|---|
| `analytics` | `/internal/analytics` | `/internal/analytics` | Analytics ingest/summary |
| `outbox` | `/internal/outbox` | `/internal/outbox` | Transactional outbox operations |
| `push` | `/internal/push` | `/internal/push` | FCM and durable push dispatch |
| `maintenance` | `/internal/jobs` | `/internal/jobs` | Maintenance/scheduled jobs |
| `exports` | `/internal/exports` | `/internal/exports` | CSV exports |

For example, if `GO_WORKER_URL` ends with `/__go`, an existing API request to
`/internal/analytics/summary` reaches the gateway at
`/__go/internal/analytics/summary` and is forwarded to the selected target's
configured `upstreamPrefix`. No API helper rewrite is required because the
current API-to-Go clients append their internal path to `GO_WORKER_URL`.

A second target with `serviceKey=analytics`, the same route/upstream prefixes,
and a different origin is a replica (load-balanced/failover target), not a new
logical service. A target with `serviceKey=push` and route `/internal/push` is a
different service. The gateway supports up to 32 Go targets across all logical
services. Only GET/HEAD are eligible for gateway-level failover, bounded to at
most three target attempts; POST is never replayed because it may have committed
a job before a transport failure. Existing Express fallback, PostgreSQL advisory
locks, idempotency checks, and Outbox lease/claim logic remain the final safety
mechanisms.

Every registered Go target must expose a public HTTPS origin and a health path
(default `/healthz`). For deeper dependency readiness, set the path to
`/internal/diagnostics`; the gateway injects the same service Bearer token for
that protected probe. Manual health checks are batched at up to eight targets
per Worker invocation. Keep the route secret private. Use `GATEWAY_ALLOWED_HOSTS`
to constrain acceptable origin DNS suffixes when practical. The gateway does
not deploy, split, or build Go binaries: each logical service and replica must
already be deployed and implement the matching internal path contract. The
current Go binary exposes many internal routes in one process; splitting those
routes into separately deployed Go services is an independent deployment/code
change, not something Registry registration does automatically.

Health probing remains manual from Infrastructure Management. There is no
scheduled health scan, Cron, alarm, or warmup added by this integration.


### Gateway load signal

The HTTP server adds `X-MP-Worker-Active-Requests` to authenticated `/internal/*` responses. The count includes requests currently handled by this process and active units of background work (Outbox claims, Push Dispatch claims, and search-index refreshes). The Cloudflare Smart Gateway consumes this process-local concurrency signal (it is removed before the response returns to Express) together with response latency and failure EWMA. The signal is observational only; it does not change job ownership or database lease semantics. Outbox and Push Dispatch replicas naturally share work through PostgreSQL `FOR UPDATE SKIP LOCKED` plus per-item leases/heartbeats; scheduled jobs protected by advisory locks remain single-owner to prevent duplicate execution.

## Search query trends and seller product CSV (opt-in API features)

The search suggestion worker now refreshes two projections under the same
PostgreSQL advisory lock and publishes one freshness timestamp only after both
refreshes complete:

- `search_suggestions_mv`: product/store/category autocomplete entities.
- `search_query_trends_mv`: popular search phrases from the rolling 14-day
  window. A phrase is eligible only after at least five distinct sessions have
  searched it. Email-like values, URLs, phone-only values, and control
  characters are excluded. The API keeps catalog entities ahead of these
  lower-priority phrase suggestions.

Apply Prisma migration
`20261130130000_search_query_trends_projection` in addition to the original
`20261102110000_search_suggestion_materialized_index` migration before enabling
`GO_WORKER_SEARCH_INDEX_ENABLED=true`. Until both views have been refreshed,
`GET /search/suggestions` falls back to live catalog queries. The protected
`GET /internal/search/index-status` response now includes `trendingRows`.

### Seller product catalog export

The authenticated Express route is:

```http
GET /products/export.csv?storeId=<store-id-or-slug>
```

It checks the caller's `manageProducts` store capability before using the Go
worker. Go streams a keyset-paginated catalog export (500 rows per database
batch); if Go is unavailable before streaming begins, Express uses the Prisma
fallback. The CSV is UTF-8 with BOM and protects spreadsheet formula-like
cells.

### Seller inventory CSV import

The authenticated and verified-email route is:

```http
POST /products/import/inventory?storeId=<store-id-or-slug>
Content-Type: text/csv

productId,price,discountPrice,wholesalePrice,wholesaleMinQty,stockQuantity
<existing-product-id>,120,99,80,5,12
```

The file is limited to 1 MiB and 250 product rows. `productId` is required;
editable columns are price, discount price, wholesale price/minimum quantity,
and stock quantity. Empty cells mean “leave unchanged.” The file is fully
parsed and validated before any update. Every ID is preflight-checked against
the selected store before processing starts. Each accepted row is then passed
through the existing Express `productsService.updateProduct` path so normal
store authorization, pricing invariants, stock movements, cache invalidation,
activity logging, fraud scoring, and restock notifications remain in force.
This is not one all-or-nothing transaction across all rows: a product-specific
business-rule failure is reported in the response while later rows continue.
The endpoint only updates existing products; it does not create products or
upload images. Blank values cannot be used to clear an existing optional price.

The Go import endpoint only performs bounded, read-only CSV parsing and
validation; it never writes product rows. Express remains authoritative for
user authorization and all product mutations.

### Recommendation ranking boundary

Go refreshes the privacy-minimized, rebuildable co-view affinity projection
used by discovery. The final per-user candidate eligibility and ranking contract
still runs in Express so existing personalized results, blocks, and business
rules remain unchanged. Moving that final ranking requires a shared, versioned
contract and differential tests against the current engine; duplicating only a
partial scorer in Go would be a behavior regression, not a performance win.



## Go-owned encrypted Email Outbox (opt-in)

Authentication email sends can be staged onto a durable PostgreSQL queue. The
API keeps generating the same verification/reset email and the same links, but
when `EMAIL_OUTBOX_ENABLED=true` it encrypts the provider-neutral envelope with
AES-256-GCM before inserting it into `email_outbox`. The one-time link and
recipient are not stored as readable database columns. The Go worker decrypts
only in memory, validates the message, sends through Gmail OAuth, Resend, or
SMTP, and persists bounded retry/backoff and a Dead Letter outcome. Resend
requests use the deterministic idempotency key; Gmail/SMTP delivery is
at-least-once if a provider accepts a message but the worker loses the response
before the database acknowledgement.

Apply Prisma migration `20261202190000_add_go_email_outbox` before turning on
the flags. Generate one random 32-byte key, encode it as unpadded base64url,
and set the **same** `EMAIL_OUTBOX_ENCRYPTION_KEY` on the API and Go services.
Configure at least one provider on both services (Gmail OAuth, Resend plus
`SMTP_FROM_EMAIL`, or SMTP credentials plus `SMTP_FROM_EMAIL`). Then deploy
both services, set `GO_WORKER_EMAIL_OUTBOX_ENABLED=true` on Go, verify
`emailOutbox: ready` in `/readyz`, and only then set `EMAIL_OUTBOX_ENABLED=true`
on the API. If API queue mode is disabled, the existing direct-send path stays
available. Do not enable API queue mode before the migration, key and provider
are present: API startup intentionally rejects incomplete queue configuration.

On success, the worker erases the encrypted payload immediately. A periodic
maintenance pass removes any residual sent payload after 30 days, and prunes
Dead Letter rows after 90 days. Do not put unrelated sensitive data into this
queue; its purpose is authentication email delivery. Keep SMTP TLS enabled:
when `SMTP_SECURE=false`, Go requires STARTTLS and refuses cleartext
credential delivery.

## Low-resource runtime profile

The worker is intentionally opt-in: Outbox, Push Dispatch, search indexing,
recommendation indexing, and webhook delivery remain disabled unless their
feature flags are enabled. Keep only the worker roles needed by the deployment
active; Express remains the HTTP/business-logic owner and fallback.

Go 1.25+ automatically sizes its default `GOMAXPROCS` from container CPU limits.
Do not hard-code it unless the host does not expose CPU quotas correctly. For a
small single-vCPU container, an operator may explicitly set `GOMAXPROCS=1`.
`GOMEMLIMIT` is also supported by the Go runtime; set it to roughly 70–80% of
the container memory limit (for example `GOMEMLIMIT=160MiB` only on a container
with at least 200MiB available). Do not copy that example blindly to a smaller
container. Keep `GOGC` at its default unless profiling demonstrates a reason to
change the CPU/heap trade-off.

Search and recommendation projections are checked every five minutes but are
rebuilt only after twenty minutes have elapsed since the last successful
refresh. This reduces full projection rebuilds while keeping the shared
30-minute API freshness contract. Status row counts are PostgreSQL planner
estimates after `ANALYZE`, not exact counts; they are diagnostics only.

Push target concurrency scales to twice the container-aware `GOMAXPROCS`,
with a floor of two and a ceiling of ten. Webhook polling backs off to ten
seconds while idle and immediately resumes draining when work is found.
Prometheus's example scrape interval is 30 seconds to reduce repeated database
and Redis diagnostics traffic.


## Resource-efficient deployment

See [`PERFORMANCE-OPTIMIZATION-AR.md`](./PERFORMANCE-OPTIMIZATION-AR.md) for the resource profile, DB/Redis pool sizing, worker enablement strategy, and verification limits. Optional background consumers remain disabled by default.


## Comprehensive PostgreSQL-backed platform jobs

Migration `20261202200000_go_comprehensive_background_jobs` adds a bounded
PostgreSQL notification queue, replay metadata, admin snapshots, reconciliation
runs, reversible conversation archive markers, and Marketplace order-expiry
leases. These jobs use the existing database pool and advisory-lock namespace;
no new Redis/BullMQ service is introduced.

- Set `GO_WORKER_NOTIFICATION_QUEUE_ENABLED=true` on **both** Go and API only
after applying that migration, deploying the callback route, and verifying Go
readiness. Set `DB_MAX_OPEN_CONNS` to at least `4` for this worker: three
bounded target deliveries can persist outcomes concurrently while a fourth
connection remains available for job/target lease heartbeats. When Outbox,
Push Dispatch, email, webhooks, or index refreshes are also enabled, satisfy
the higher combined minimum enforced by `loadConfig` rather than assuming four
is sufficient. The Go queue owns new per-user push fan-out scheduling (Web Push and
FCM targets) and email-fallback timing. BullMQ remains a compatibility/failure
fallback and must be drained/observed before its API worker is disabled. Email
fallback eligibility can remain on the Express adapter by default; the optional
`GO_WORKER_NATIVE_EMAIL_FALLBACK_ENABLED` mode moves its policy checks, presence
lookup, digest composition and durable enqueue into Go while preserving the API
callback as a readiness fallback.
- `CONVERSATION_RETENTION_DAYS` defaults to 365 (allowed 30..3650). Go archives
stale conversations for both participants via the reversible per-user archive
marker. It does not delete messages, attachments, or conversation rows.
- `MARKETPLACE_ORDER_PENDING_TTL_HOURS` defaults to `0` (disabled, 1..720 when
enabled). Auto-cancellation is deliberately not activated without an approved
business timeout. Go discovers/leases eligible unpaid non-COD orders and calls
the authenticated API domain adapter, which keeps stock restoration, audit, and
transactional notifications identical to normal cancellation.
- Admin summary/trend snapshots refresh in Go; Express reads fresh snapshots and
keeps the old live query as a compatibility fallback. Counter reconciliation
requeues only derived aggregates with an authoritative source (seller ratings,
ad counts, provider completion metrics, and store sales cache). It does not
invent values for lifetime views, favorite/follower counts, or seller `totalSales`
which is a transaction-linked event counter rather than a simple current-state
count.
- `GET /api/v1/users/me/export` streams a consistent repeatable-read JSON export
from Go. Password hashes, OAuth identifiers, reset/verification tokens and
push secrets are excluded. Conversation content and user-linked domain records
are included; delivery is `no-store` and temporary files are removed after use.
- Failed task replay is allowlisted to two notification fan-outs with a stable
idempotency key. All other types move to `NEEDS_REVIEW`; they are not replayed
blindly until their individual side-effect contracts are defined.
- `.github/workflows/db-backup.yml` runs a daily dump and restores it into a
throwaway PostgreSQL container before publishing the artifact. The verifier
checks the complete relation list (Prisma models plus migration-created tables
and materialized views). It requires Docker on the runner and must pass in CI;
a local script syntax check is not proof of a real restore.

The recommendation engine's final per-user category weighting/Home Feed still
runs in Express. Go currently owns its rebuildable co-view affinity projection;
we deliberately do not replace the existing personalized ranking with a partial
Go implementation because that would change eligibility, exclusions, weights,
and city/follow signals. The bounded trending candidate sort is small (at most
two pools of 60) and is not itself a meaningful CPU offload target.

## Notification queue metrics

The worker exposes Prometheus-compatible metrics on its token-protected internal metrics endpoint. Queue gauges include pending/dead-letter counts, oldest pending age, expired leases, and pending retry attempts for the durable notification queues. The Go-owned notification queue also exports processed/failed job counters and per-channel target delivery/latency counters:

- `marketplat_notification_queue_jobs_processed_total`
- `marketplat_notification_queue_jobs_failed_total`
- `marketplat_notification_queue_job_duration_seconds_sum` / `_count`
- `marketplat_notification_queue_targets_sent_total{channel="web_push|fcm"}`
- `marketplat_notification_queue_targets_failed_total{channel="web_push|fcm"}`
- `marketplat_notification_queue_target_duration_seconds_sum` / `_count`
