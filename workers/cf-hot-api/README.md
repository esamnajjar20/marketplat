# cf-hot-api (additive, off by default)

Cloudflare Worker that serves a small set of anonymous public GET endpoints straight from Aiven Postgres through Cloudflare Hyperdrive, and forwards everything else to the existing API (`UPSTREAM_ORIGIN`).

Status: batch 1. Routes: `GET /api/v1/categories`, `GET /api/v1/categories/slug/:slug`. Nothing here is deployed or wired into the frontend or gateway.

## Behaviour
- `HOT_API_ENABLED != "true"` makes it a pure pass-through (kill switch).
- Only anonymous requests (no Authorization header, no auth cookies) without a query string are served from the DB. Everything else is forwarded unchanged.
- Any DB error, including Hyperdrive free-tier daily-query exhaustion (100k/day), falls back to Express for that request. Unknown slugs are forwarded so Express returns the canonical 404.
- One short-lived `pg` client per request; pooling is Hyperdrive's job. Create the Hyperdrive config with `--origin-connection-limit=5` (the minimum) because Aiven free allows 20 connections in total shared with Express and Go.
- The Go worker uses session-level advisory locks, which Hyperdrive does not support, so Go must stay on a direct connection.

## Limits to remember
Free plan: 100,000 Hyperdrive queries per day (cached or not), ~20 origin connections max per config.

## Not proven yet
Unit tests use a mocked client. Not tested against real Aiven/Hyperdrive, and response parity with Express is checked by shape only.
