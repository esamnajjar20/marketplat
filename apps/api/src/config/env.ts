import dotenv from 'dotenv';
import { z } from 'zod';

// TEST-DB SAFETY: without this, `npm test` reads the exact same
// DATABASE_URL as `npm run dev`/`npm start` — but tests/setup.ts runs a
// destructive `deleteMany()` on User/Ad/Category/etc. after EVERY test.
// If DATABASE_URL ever points at a real dev/shared database when tests
// run, this wipes it. Loading `.env.test` first when NODE_ENV=test
// (falling back to `.env` if `.env.test` doesn't exist) ensures tests
// only ever run against a database explicitly designated for testing —
// see `.env.test.termux.example` for the Termux/proot dotenv
// never overrides a process.env value that's already set, so the
// second dotenv.config() call below only fills in anything `.env.test`
// didn't define — it can't silently override what `.env.test` set.
if (process.env.NODE_ENV === 'test') {
  dotenv.config({ path: '.env.test' });
}
dotenv.config();

// Dedicated logical Redis services use the Redis TCP protocol. Do not put
// HTTP/REST URLs (for example an Upstash REST token endpoint) here: ioredis
// opens a Redis socket and cannot speak a provider's REST API.
const redisEndpointSchema = z
  .string()
  .trim()
  .url()
  .refine(value => {
    try {
      const protocol = new URL(value).protocol;
      return protocol === 'redis:' || protocol === 'rediss:';
    } catch {
      return false;
    }
  }, 'Redis endpoint must use redis:// or rediss://');
const optionalRedisEndpointSchema = z.preprocess(
  value => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  redisEndpointSchema.optional()
);

const envSchema = z.object({
  PORT: z.string().regex(/^\d+$/).default('5000'),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  FRONTEND_URL: z.string().url().default('http://localhost:3000'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  // Bound each Prisma process explicitly; a PM2 worker owns its own pool.
  DB_CONNECTION_LIMIT: z.string().regex(/^\d+$/).transform(Number).refine(v => v >= 1 && v <= 100).prefault('1'),
  DB_POOL_TIMEOUT_SECONDS: z.string().regex(/^\d+$/).transform(Number).refine(v => v >= 1 && v <= 300).prefault('15'),
  // PostgreSQL connection label used to attribute this service in pg_stat_activity.
  DB_APPLICATION_NAME: z.string().trim().regex(/^[A-Za-z0-9_.-]{1,63}$/).default('marketplat-api'),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  JWT_REFRESH_SECRET: z.string().min(32, 'JWT_REFRESH_SECRET must be at least 32 characters'),
  JWT_EXPIRES_IN: z.string().default('15m'),
  // Refresh token TTL. Was hardcoded as '7d' directly in jwt.ts's
  // signRefreshToken call, with authCookies.ts separately hardcoding
  // the equivalent 7-day figure in milliseconds for the cookie's
  // maxAge and only a comment ("matches signRefreshToken's expiresIn")
  // keeping the two in sync. Centralizing here means both derive from
  // one value — same pattern already used for JWT_EXPIRES_IN below.
  JWT_REFRESH_EXPIRES_IN: z.string().default('7d'),
  // TERMUX/PROOT SUPPORT: '127.0.0.1' rather than 'localhost' as the
  // default — proot-distro Ubuntu's /etc/hosts and localhost resolution
  // order can behave inconsistently inside the sandbox, and the literal
  // loopback address sidesteps that entirely. Real deployments should
  // still set REDIS_HOST explicitly; this only changes what happens if
  // it's left unset.
  REDIS_HOST: z.string().default('127.0.0.1'),
  REDIS_PORT: z.string().regex(/^\d+$/).default('6379'),
  // L-2 (audit fix): previously optional at every NODE_ENV, with the
  // requirement only enforced at the docker-compose level
  // (${REDIS_PASSWORD:?...} in docker-compose.full.yml). That meant any
  // process started outside docker-compose — e.g. PM2 directly via
  // ecosystem.config.js, a supported path per its own comment — could
  // connect to Redis with no password and no warning. Still optional in
  // dev/test (local Redis without auth is a normal setup there); the
  // superRefine below is what actually enforces it for production,
  // matching JWT_SECRET/DATABASE_URL's "required, fail fast at startup"
  // treatment rather than silently degrading security.
  REDIS_PASSWORD: z.string().optional(),
  // Aiven Valkey (and some managed Redis providers) require an ACL
  // username in addition to a password. Optional so local/self-hosted
  // Redis (which has no ACL user) still works — when unset, ioredis
  // falls back to the default `AUTH <password>` flow.
  REDIS_USERNAME: z.string().optional(),
  // previously `tls: {}` was hardcoded unconditionally
  // in config/redis.ts, correct only for managed providers that require
  // TLS on every plan (Upstash, etc. — see that file's own comment on
  // why TLS is needed there). A local/self-hosted Redis (docker-compose,
  // or a native install under Termux/proot-distro per REDIS_HOST's own
  // "TERMUX/PROOT SUPPORT" comment above) speaks plain TCP, not TLS —
  // ioredis attempting a TLS handshake against a plaintext server hangs
  // until connectTimeout fires, surfacing as an opaque `connect
  // ETIMEDOUT` with nothing in the error pointing at TLS as the cause.
  // Defaults to false (plain TCP) so local/self-hosted Redis works
  // out of the box; set REDIS_TLS=true explicitly for deployments that
  // actually require it.
  REDIS_TLS: z
    .string()
    .default('false')
    .transform(v => v === 'true'),
  // Optional isolated Redis endpoints. When omitted, each logical service
  // reuses the existing primary Redis connection (zero migration required).
  // These are service endpoints, not a round-robin list: stateful services
  // must have one authoritative write endpoint or provider-managed HA.
  REDIS_SESSION_URL: optionalRedisEndpointSchema,
  REDIS_RATE_LIMIT_URL: optionalRedisEndpointSchema,
  REDIS_PUBSUB_URL: optionalRedisEndpointSchema,
  REDIS_QUEUE_URL: optionalRedisEndpointSchema,
  REDIS_PRESENCE_URL: optionalRedisEndpointSchema,
  REDIS_BUFFER_URL: optionalRedisEndpointSchema,
  REDIS_CACHE_URL: optionalRedisEndpointSchema,
  // optional Redis used only for reconstructible cache-aside data (SWR
  // envelopes, taxonomy/search caches, unread counts and replay streams). Use
  // an evicting policy on a physically separate Redis server; the primary
  // retains noeviction for sessions, rate limits, queues and write buffers.
  REDIS_CACHE_HOST: z.string().optional(),
  REDIS_CACHE_PORT: z.string().regex(/^\d+$/).optional(),
  // Falls back to REDIS_PASSWORD / REDIS_TLS / REDIS_USERNAME when unset.
  REDIS_CACHE_PASSWORD: z.string().optional(),
  REDIS_CACHE_USERNAME: z.string().optional(),
  REDIS_CACHE_TLS: z
    .string()
    .optional()
    .transform(v => (v === undefined || v === '' ? undefined : v === 'true')),
  // TRUST_PROXY must be a number (1 = trust one proxy hop, e.g. nginx/Cloudflare).
  // String "1" is NOT equivalent to number 1 in Express trust proxy logic.
  //
  // previously the regex accepted any non-
  // negative integer — including values that make req.ip *less* safe
  // than the default:
  //   - 0 in production collapses every user behind Render's internal
  //     LB address into a single req.ip, which turns the per-IP login
  //     rate limit into a shared global bucket (one attacker exhausts
  //     it for everyone, and legit users start seeing 429s).
  //   - A number larger than the actual number of proxies in front of
  //     the app makes Express trust client-supplied XFF entries, so a
  //     caller can set X-Forwarded-For: 1.2.3.4 and be seen as that IP
  //     — defeating both the per-IP rate limit and every audit/forensic
  //     use of req.ip.
  // The range 0-5 covers every realistic topology (Render = 1,
  // Cloudflare+Render = 2, self-hosted nginx chain = up to 3-4) while
  // refusing anything the operator almost certainly typed by mistake.
  // A separate runtime warning in server.ts flags 0 in production,
  // since that value is never correct there.
  TRUST_PROXY: z
    .string()
    .regex(/^\d+$/, 'TRUST_PROXY must be a number')
    .refine(v => {
      const n = parseInt(v, 10);
      return Number.isFinite(n) && n >= 0 && n <= 5;
    }, 'TRUST_PROXY must be an integer between 0 and 5 (0 = no proxy, 1 = Render/nginx, 2 = Cloudflare+Render, etc.)')
    .default('1'),
  BLACKLIST_STRICT: z
    .string()
    .transform(v => v === 'true')
    .prefault('true'),
  CLOUDINARY_CLOUD_NAME: z.string().optional(),
  CLOUDINARY_API_KEY: z.string().optional(),
  CLOUDINARY_API_SECRET: z.string().optional(),
  // Google OAuth credentials — optional, same
  // "opt-in, app works identically without it" pattern as
  // CLOUDINARY_*/SMTP_*/SENTRY_DSN below. google.strategy.ts only
  // registers the Passport GoogleStrategy when all three are present
  // (env.googleOAuth.isConfigured); GET /auth/google and
  // /auth/google/callback return a clear 503 instead of crashing at
  // startup when they're missing, so a deployment without Google
  // OAuth configured keeps working normally with local auth only.
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  GOOGLE_CALLBACK_URL: z.string().url().optional(),
  // SMTP config for the new email service. All optional,
  // same pattern as Cloudinary above — the app must still start cleanly
  // in dev/test/CI without real credentials. emailService.ts checks
  // whether these are present and falls back to logging (the previous
  // behavior) if not, rather than throwing at startup or at send time.
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.string().regex(/^\d+$/).optional(),
  SMTP_SECURE: z
    .string()
    .transform(v => v === 'true')
    .optional(),
  SMTP_USER: z.string().optional(),
  SMTP_PASSWORD: z.string().optional(),
  SMTP_FROM_EMAIL: z.string().email().optional(),
  SMTP_FROM_NAME: z.string().optional(),

  // Render's Free tier blocks outbound
  // connections on the standard SMTP ports (25/465/587), which makes
  // nodemailer time out with ETIMEDOUT regardless of how the SMTP
  // credentials are set. Resend is an HTTPS (port 443) email API --
  // always allowed -- and its free tier (3000/month, 100/day) is
  // more than enough. When RESEND_API_KEY is present the email service
  // uses Resend over HTTPS; otherwise it falls through to the legacy
  // SMTP path (which still works on Render's paid tiers and in dev).
  RESEND_API_KEY: z.string().optional(),
  EMAIL_OUTBOX_ENABLED: z.string().transform(v => v === 'true').prefault('false'),
  // When false, Express does not start the views/activity/analytics buffer
  // flush timers; the Go worker's internal flush loop
  // (GO_WORKER_INTERNAL_FLUSH_ENABLED) owns those flushes under the same
  // shared advisory locks, so exactly one flusher runs per buffer. Default
  // true keeps standalone and pre-cutover deployments unchanged.
  EXPRESS_BUFFER_FLUSH_ENABLED: z.string().transform(v => v === 'true').prefault('true'),
  EMAIL_OUTBOX_ENCRYPTION_KEY: z.string().optional(),
  // Gmail REST API over HTTPS (port 443).
  // No domain required, accepts any recipient. Refresh token is
  // generated once via OAuth Playground / a local script, then stored
  // here as an env var.
  GMAIL_USER: z.string().email().optional(),
  GOOGLE_REFRESH_TOKEN: z.string().optional(),

  // rate limit max for /auth/forgot-password.
  // Default 5/hour per IP -- up from the previous hardcoded 3, which was
  // too strict for two real cases: (a) a single user who mistypes their
  // email, re-reads it, retries, and then submits the correct address
  // burns through 3 requests without ever getting a reset email; and
  // (b) Gaza mobile carriers run carrier-grade NAT, so an entire tower's
  // worth of users share one public IP and the 3/hour was global-per-
  // tower, not per-user. 5 is a middle ground that leaves the anti-abuse
  // property intact (an attacker can still only send 5 emails per hour
  // per IP) without making password recovery fragile for legitimate use.
  // Configurable so testing can raise it (e.g. FORGOT_PASSWORD_RATE_LIMIT_MAX=20)
  // without a code change.
  FORGOT_PASSWORD_RATE_LIMIT_MAX: z.preprocess(
    v => (v == null ? undefined : String(v).trim()),
    z.string().regex(/^\d+$/, 'FORGOT_PASSWORD_RATE_LIMIT_MAX must be digits only').optional()
  ),
  // Web Push (VAPID) keys — same optional,
  // opt-in-only pattern as SMTP_*/CLOUDINARY_*/GOOGLE_CLIENT_* above.
  // Generated once per deployment via `npx web-push generate-vapid-
  // keys` (see pushService.ts's doc comment); the public half is also
  // set as NEXT_PUBLIC_VAPID_PUBLIC_KEY on the frontend and MUST match
  // this VAPID_PUBLIC_KEY exactly — a mismatched pair fails silently
  // at subscribe time (the browser accepts any well-formed key, the
  // push service only rejects it once a send is attempted with the
  // mismatched private key). VAPID_SUBJECT is a mailto: or https: URL
  // push services use to contact the sender if a deployment is
  // misbehaving (spec requirement, not this app's own contact info).
  // ── Notifications pipeline () ─────────────────────────────────
  // NOTIFICATION_QUEUE_ENABLED: push delivery, quiet-hours deferral and the
  // email fallback run through a BullMQ queue (retry with backoff, delayed
  // jobs). Default false = the previous inline fire-and-forget delivery, so
  // deploying this code changes nothing until it is switched on. Requires
  // `bullmq` installed and a Redis with maxmemory-policy noeviction.
  NOTIFICATION_QUEUE_ENABLED: z
    .string()
    .default('false')
    .transform(v => v === 'true'),
  // Run the queue consumer inside this process. Set false on web-only
  // instances if the worker is moved to its own process later.
  NOTIFICATION_WORKER_ENABLED: z
    .string()
    .default('true')
    .transform(v => v === 'true'),
  NOTIFICATION_QUEUE_CONCURRENCY: z.string().regex(/^\d+$/).default('10'),
  // Email fallback (opt-in per user via notificationPreferences.emailFallback):
  // wait this long after an eligible notification before checking whether it
  // is still unread, and send at most one fallback email per user per gap.
  NOTIFICATION_EMAIL_FALLBACK_DELAY_MINUTES: z.string().regex(/^\d+$/).default('30'),
  NOTIFICATION_EMAIL_FALLBACK_GAP_MINUTES: z.string().regex(/^\d+$/).default('60'),
  // RECOMMENDATIONS_COVIEW_ENABLED opts detail-page recommendations into
  // the Go-maintained co-view projection. Keep disabled until the Go index
  // has completed its first refresh after the matching Prisma migration.
  RECOMMENDATIONS_COVIEW_ENABLED: z
    .enum(['true', 'false'])
    .optional()
    .default('false')
    .transform(v => v === 'true'),
  // SSE replay buffer (Redis Stream per connected user). MAX_EVENTS=0 turns
  // replay off; clients then fall back to a full refetch on reconnect.
  SSE_REPLAY_MAX_EVENTS: z.string().regex(/^\d+$/).default('100'),
  SSE_REPLAY_TTL_SECONDS: z.string().regex(/^\d+$/).default('3600'),
  VAPID_PUBLIC_KEY: z.string().optional(),
  VAPID_PRIVATE_KEY: z.string().optional(),
  VAPID_SUBJECT: z.string().optional(),
  // NEW — Firebase Admin SDK credentials for native (Capacitor) push,
  // separate from the VAPID keys above (those are Web Push only). Get
  // these three from Firebase Console → Project Settings → Service
  // Accounts → Generate new private key. FIREBASE_PRIVATE_KEY's
  // newlines must be escaped as \n in the .env file (standard for this
  // key format); fcmPushService.ts un-escapes them before use.
  FIREBASE_PROJECT_ID: z.string().optional(),
  FIREBASE_CLIENT_EMAIL: z.string().optional(),
  FIREBASE_PRIVATE_KEY: z.string().optional(),
  // separate, optional webhook for security alerts
  // (account lockouts, refresh-token reuse detection). Distinct from the
  // generic ERROR_REPORTER_WEBHOOK_URL in logger.ts — that one is for
  // application errors; this one is specifically for security events and
  // is intentionally kept separate so a team can route them to different
  // channels (e.g. ops alerting vs. a dedicated security channel).
  SECURITY_ALERT_WEBHOOK_URL: z.string().url().optional(),
  // ── Edge cache purge (Cloudflare) ─────────────────────────────────────
  // Optional, opt-in. Content mutations can purge the Worker-native cache through
  // EDGE_WORKER_PURGE_URL/TOKEN and optionally a custom-domain zone cache through
  // CF_PURGE_ZONE_ID/API_TOKEN. Ads use long edge TTLs only with Worker purge enabled.
  CF_PURGE_ZONE_ID: z.string().optional(),
  CF_PURGE_API_TOKEN: z.string().optional(),
  // Explicit kill switch: credentials alone must never activate long edge TTLs.
  CF_CACHE_TAG_PURGE_ENABLED: z.enum(['true', 'false']).optional().default('false'),
  // Flush of the Worker's KV reference tier (POST <url> + x-purge-token header).
  // e.g. https://api.example.com/__purge__ — must match the Worker's PURGE_TOKEN.
  EDGE_WORKER_PURGE_URL: z.string().url().optional(),
  EDGE_WORKER_PURGE_TOKEN: z.string().optional(),
  // Next.js Data Cache invalidation webhook. The backend signs `{ tags }`
  // with HMAC-SHA256; the matching secret is stored only in the frontend
  // Cloudflare Worker and this API service. Blank values disable this target.
  NEXT_CACHE_REVALIDATION_URL: z.preprocess(
    value => (typeof value === 'string' ? value.trim() || undefined : value),
    z
      .string()
      .url()
      .refine(
        value => new URL(value).protocol === 'https:',
        'NEXT_CACHE_REVALIDATION_URL must use HTTPS'
      )
      .optional()
  ),
  NEXT_CACHE_REVALIDATION_SECRET: z.preprocess(
    value => (typeof value === 'string' ? value.trim() || undefined : value),
    z.string().min(32).optional()
  ),
  // previously there was no cap on how many active ads
  // a single user could have simultaneously. Combined with no per-user
  // listing quota, a single account (even unverified) could create an
  // unbounded number of ads, which is both a spam vector and a resource-
  // exhaustion risk (DB rows, Cloudinary storage, search index size).
  // Configurable via env so it can be tuned per deployment without a
  // code change; defaults to a generous but finite value.
  // optional — Sentry is only initialized (in instrument.ts)
  // if this is set, same "opt-in, app works identically without it"
  // pattern as CLOUDINARY_*/SMTP_* above. Read independently by
  // instrument.ts via its own process.env access (not by importing this
  // env module), since Sentry.init() must run before ANY other module
  // is imported for its auto-instrumentation to work correctly — that
  // includes this module. Duplicated here in the schema purely so
  // `.env.example` and this file's validation stay the single source of
  // truth for "what env vars does this app recognize," and so other
  // modules (e.g. logger.ts, to decide whether to mention Sentry status
  // in a health-check payload) can read env.observability.sentryDsn
  // without reaching into process.env directly themselves.
  // Dedicated Node/Playwright runner. The browser engine is deployed separately
  // from the Cloudflare Worker; only this API backend can reach it with the
  // service token. Both values remain optional so deployments without the
  // simulator continue to boot normally.
  USER_SIMULATOR_RUNNER_URL: z.preprocess(
    value => (typeof value === 'string' ? value.trim() || undefined : value),
    z.string().url().optional()
  ),
  USER_SIMULATOR_RUNNER_TOKEN: z.preprocess(
    value => (typeof value === 'string' ? value.trim() || undefined : value),
    z.string().min(32).optional()
  ),
  SENTRY_DSN: z.string().url().optional(),
  SENTRY_TRACES_SAMPLE_RATE: z
    .string()
    .regex(/^(0(\.\d+)?|1(\.0+)?)$/, 'SENTRY_TRACES_SAMPLE_RATE must be a number between 0 and 1')
    .default('0.1'),
  MAX_ADS_PER_USER: z.string().regex(/^\d+$/).default('50'),
  // previously a hardcoded `30` inside adLock.ts. Made
  // configurable, same "opt-in tuning, sane default" pattern as
  // MAX_ADS_PER_USER above — deployments with slower Cloudinary
  // round-trips (more images per ad, slower network) can raise this
  // without a code change; default matches the prior hardcoded value
  // so existing behavior is unchanged unless the var is explicitly set.
  IMAGE_LOCK_TTL_SECONDS: z.string().regex(/^\d+$/).default('30'),
  // sellerLock/storeLock/serviceProviderLock previously used
  // a hardcoded 15s TTL each, unlike IMAGE_LOCK_TTL_SECONDS above which
  // was already made configurable. If the locked operation (which can
  // include a Cloudinary upload for a profile photo/logo) takes longer
  // than the TTL, the lock self-releases while the original request is
  // still running, letting a concurrent request acquire a fresh lock
  // and potentially create a duplicate row that violates a DB
  // uniqueness constraint. Raised default to 30s (matching
  // IMAGE_LOCK_TTL_SECONDS's own default) and made configurable so
  // deployments with slower upload round-trips can raise it further
  // without a code change.
  SELLER_LOCK_TTL_SECONDS: z.string().regex(/^\d+$/).default('30'),
  STORE_LOCK_TTL_SECONDS: z.string().regex(/^\d+$/).default('30'),
  SERVICE_PROVIDER_LOCK_TTL_SECONDS: z.string().regex(/^\d+$/).default('30'),
  // healthCache's CACHE_DURATION was a hardcoded 30_000ms
  // (30s), meaning /ready could keep reporting "healthy" from cache for
  // up to 30s after DB/Redis actually became unreachable — a
  // meaningful delay in a load balancer noticing an unhealthy instance
  // and pulling it out of rotation. Lowered default to 8s (within the
  // 5-10s range the audit recommends) and made configurable so
  // deployments can tune the accuracy/DB-load tradeoff without a code
  // change.
  HEALTH_CACHE_DURATION_MS: z.string().regex(/^\d+$/).default('8000'),
  // Fraud-detection (item 12) tuning knobs — all optional with sane
  // defaults, same "opt-in tuning" pattern as MAX_ADS_PER_USER/
  // IMAGE_LOCK_TTL_SECONDS above, so existing deployments see no
  // behavior change unless a var is explicitly set.
  //
  // RAPID_POSTING: more than FRAUD_RAPID_POSTING_MAX_POSTS ad creations
  // by the same user within FRAUD_RAPID_POSTING_WINDOW_SECONDS.
  FRAUD_RAPID_POSTING_WINDOW_SECONDS: z.string().regex(/^\d+$/).default('60'),
  FRAUD_RAPID_POSTING_MAX_POSTS: z.string().regex(/^\d+$/).default('5'),
  // An account younger than this is treated as "new" for
  // NEW_ACCOUNT_HIGH_ACTIVITY weighting purposes.
  FRAUD_NEW_ACCOUNT_WINDOW_HOURS: z.string().regex(/^\d+$/).default('24'),
  // Ad riskScore (0-100) at or above this auto-sets flaggedForReview.
  FRAUD_AUTO_FLAG_THRESHOLD: z.string().regex(/^\d+$/).default('60'),
  // Report-driven moderation: unique user reports needed to
  // hide an ACTIVE ad. Kept configurable so a small marketplace can use 3
  // while a larger one can raise the threshold without a code change.
  AD_REPORT_AUTO_HIDE_THRESHOLD: z.string().regex(/^\d+$/).default('3'),
  // analytics.repository.ts's trendByEvent/topCategories
  // run raw, unindexed-aggregate-friendly but potentially expensive
  // GROUP BY queries (date_trunc bucketing, JSON metadata extraction)
  // over an admin-selectable date range with no upper bound enforced
  // elsewhere — a large enough range could tie up a Postgres connection
  // indefinitely with no application-level timeout anywhere in this
  // codebase. Milliseconds (not seconds) to match Postgres's own
  // statement_timeout unit directly — no conversion needed at the call
  // site. Default (10s) is generous for a dashboard read, not a hard
  // architectural limit — tune per deployment if real query patterns
  // need more.
  ANALYTICS_QUERY_TIMEOUT_MS: z.string().regex(/^\d+$/).default('10000'),
  ANALYTICS_RETENTION_DAYS: z.string().regex(/^\d+$/).default('90'),
  // /metrics was previously unauthenticated at the
  // application level with only a code comment recommending a
  // reverse-proxy allowlist — no such reverse-proxy config exists
  // anywhere in this repo, so a deployment that doesn't add its own
  // network-level restriction exposes internal route structure (every
  // req.route label value ever observed) to anyone who requests the
  // URL. Optional, like CLOUDINARY_*/SMTP_*/SENTRY_DSN — if unset,
  // /metrics keeps its previous unauthenticated behavior (matches
  // /health, /ready — meant to be reachable by an infra scraper with
  // no credentials). If set, GET /metrics requires this exact value
  // in an `Authorization: Bearer <token>` header. This does not
  // replace a real network-level restriction (a reverse-proxy
  // allowlist is still the more robust fix) — it's a zero-infra
  // baseline for deployments that haven't set one up yet.
  METRICS_TOKEN: z.string().optional(),
  // CENTRALIZE-04: previously read directly via process.env in
  // rateLimit.middleware.ts with no schema entry — worked, but meant
  // it had no validation/docs and wasn't visible alongside every other
  // config flag in .env.example generation. Same opt-in pattern as
  // BLACKLIST_STRICT above; dev/CI convenience switch, never intended
  // for production.
  DISABLE_RATE_LIMIT: z
    .string()
    .default('false')
    .transform(v => v === 'true'),
  // T590 — was read directly via process.env in
  // requireVerifiedEmail.middleware.ts, with no schema entry. Same
  // CENTRALIZE-04 pattern as DISABLE_RATE_LIMIT above: surfacing it
  // here means a typo'd value is caught at boot, .env.example can
  // list it, and other modules read env.email.verificationGating
  // rather than reaching into process.env. Default false matches the
  // state documented in that middleware (Google OAuth
  // consent still in Testing mode).
  EMAIL_VERIFICATION_GATING: z
    .string()
    .default('false')
    .transform(v => v === 'true'),
  // T530-app — comma-separated list of additional origins allowed by
  // the CORS policy, beyond FRONTEND_URL. Lets a deployment add a
  // preview/staging origin without editing code. Blank by default, so
  // existing behavior is unchanged unless explicitly set.
  CORS_EXTRA_ORIGINS: z.string().optional(),
  // COOKIE-POLICY-01: optional shared parent domain for auth cookies
  // (e.g. ".example.com"). When set, cookies are scoped to this domain
  // so frontend + backend subdomains share them. Leave empty on
  // Public-Suffix hosts (*.up.railway.app) where Domain= is invalid.
  COOKIE_DOMAIN: z.string().optional(),
  // COOKIE-POLICY-01: 'none' | 'lax' | 'strict'. Default 'none' for
  // cross-site Railway deploys. Use 'lax' once both services share a
  // real registrable domain (safer against CSRF).
  COOKIE_SAMESITE: z.enum(['none', 'lax', 'strict']).default('none'),
  // CENTRALIZE-04: previously read directly via process.env in
  // capacityCheck.ts with no schema entry. Validated/documented here
  // for .env.example generation purposes, but NOT re-exported on the
  // `env` object below — capacityCheck.ts deliberately keeps reading
  // process.env.PM2_INSTANCES directly at call time (see that file's
  // own comment) because tests/unit/capacityCheck.test.ts mutates it
  // between test cases without jest.resetModules() and expects a live
  // read, which a value frozen at this module's first import can't
  // provide. Not constrained to \d+ here since PM2 also accepts
  // non-numeric values like 'max' for this var; capacityCheck.ts's own
  // regex test is what decides whether a given value is usable as a
  // number.
  PM2_INSTANCES: z.string().optional(),
  // CENTRALIZE-04: previously read directly via process.env in
  // logger.ts with no schema entry, unlike SENTRY_DSN right above
  // (which already had one specifically so other modules could read
  // env.observability.sentryDsn instead of reaching into process.env).
  // Same reasoning applies here.
  ERROR_REPORTER_WEBHOOK_URL: z.string().url().optional(),
  // CENTRALIZE-04: previously read directly via process.env in the
  // report:cleanup-failed-tasks / report:demote-stale-boosts scripts,
  // with no schema entry. These two scripts run inside the same full
  // app environment as the server (same .env, same required secrets),
  // unlike seedE2E.ts/smokeTest.ts which are deliberately invoked
  // standalone with only 1-2 vars set — those two remain on direct
  // process.env access; see their own files for why.
  FAILED_TASK_RETENTION_DAYS: z.string().regex(/^\d+$/).default('30'),
  STALE_BOOST_DAYS: z.string().regex(/^\d+$/).default('60'),
  DRY_RUN: z
    .string()
    .default('false')
    .transform(v => v === '1' || v === 'true'),
});

// L-2 (audit fix): superRefine (not a required-by-default field on the
// schema itself) because the requirement is conditional on NODE_ENV —
// dev/test still allow an unauthenticated local Redis. This is the
// application-level enforcement that was previously missing; it fires
// at startup (same place JWT_SECRET/DATABASE_URL failures surface),
// not silently at connection time.
const envSchemaWithRedisCheck = envSchema.superRefine((data, ctx) => {
  if (Boolean(data.USER_SIMULATOR_RUNNER_URL) !== Boolean(data.USER_SIMULATOR_RUNNER_TOKEN)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['USER_SIMULATOR_RUNNER_URL'],
      message:
        'USER_SIMULATOR_RUNNER_URL and USER_SIMULATOR_RUNNER_TOKEN must be configured together',
    });
  }
  if (data.NODE_ENV === 'production' && data.USER_SIMULATOR_RUNNER_URL) {
    try {
      if (new URL(data.USER_SIMULATOR_RUNNER_URL).protocol !== 'https:') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['USER_SIMULATOR_RUNNER_URL'],
          message: 'USER_SIMULATOR_RUNNER_URL must use HTTPS in production',
        });
      }
    } catch {
      // The URL schema above already reports malformed values.
    }
  }
  // Validate the normalized value that config/redis.ts will actually use.
  // A whitespace-only value is truthy before trim(), but becomes undefined
  // in env.redis.password below and silently disables Redis AUTH.
  if (data.NODE_ENV === 'production' && !data.REDIS_PASSWORD?.trim()) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['REDIS_PASSWORD'],
      message: 'REDIS_PASSWORD is required when NODE_ENV=production',
    });
  }

  // A disposable cache endpoint may run with allkeys-lru/allkeys-lfu.
  // Redis eviction policy is server-wide (not isolated by logical database),
  // so sharing the same host:port with sessions, auth/rate-limit state, jobs,
  // or the recoverable view/activity buffer could silently evict critical keys.
  const redisServerIdentityFromUrl = (raw: string): string => {
    const parsed = new URL(raw);
    return `${parsed.hostname.toLowerCase()}:${parsed.port || '6379'}`;
  };
  const cacheServerIdentity = data.REDIS_CACHE_URL
    ? redisServerIdentityFromUrl(data.REDIS_CACHE_URL)
    : data.REDIS_CACHE_HOST?.trim()
      ? `${data.REDIS_CACHE_HOST.trim().toLowerCase()}:${data.REDIS_CACHE_PORT || data.REDIS_PORT}`
      : null;
  if (cacheServerIdentity) {
    const statefulRedisServers = [
      `${data.REDIS_HOST.trim().toLowerCase()}:${data.REDIS_PORT}`,
      ...[
        data.REDIS_SESSION_URL,
        data.REDIS_RATE_LIMIT_URL,
        data.REDIS_QUEUE_URL,
        data.REDIS_BUFFER_URL,
      ]
        .filter((value): value is string => Boolean(value))
        .map(redisServerIdentityFromUrl),
    ];
    if (statefulRedisServers.includes(cacheServerIdentity)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [data.REDIS_CACHE_URL ? 'REDIS_CACHE_URL' : 'REDIS_CACHE_HOST'],
        message:
          'Cache Redis must use a different Redis server host/port from the primary, sessions, rate limits, queues and buffers; eviction policy is server-wide.',
      });
    }
  }

  // CLOUDINARY_* was optional at every NODE_ENV, same
  // as SMTP_*/GOOGLE_CLIENT_* — correct for those (fully optional
  // features), but wrong here: .env.example's own comment on this block
  // says "Cloudinary (required for image uploads)" while nothing
  // actually enforced that in production. Combined with the disabled
  // zero-image check in ads.controller.ts (see TRACK-IMG-HOSTING), a
  // production deploy with these unset previously started cleanly and
  // silently accepted image-less ads/products/service-listings with no
  // working upload path at all. Dev/test still allow all three unset
  // (placeholder-image / no-upload local workflows), matching
  // REDIS_PASSWORD's dev-vs-prod split above. All three are required
  // together — a partially-configured Cloudinary account is a
  // misconfiguration, not a valid opt-out.
  if (
    data.NODE_ENV === 'production' &&
    (!data.CLOUDINARY_CLOUD_NAME?.trim() ||
      !data.CLOUDINARY_API_KEY?.trim() ||
      !data.CLOUDINARY_API_SECRET?.trim())
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['CLOUDINARY_CLOUD_NAME'],
      message:
        'CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET are all required when NODE_ENV=production',
    });
  }

  // DISABLE_RATE_LIMIT is a dev/CI
  // convenience switch that bypasses globalRateLimit entirely
  // (rateLimit.middleware.ts's `bypassRateLimit` short-circuits every
  // /api request). If it were ever set to true in production — by a
  // mis-paste from a .env.example copy, a leftover CI env block, or
  // an operator reaching for the wrong kill switch during an incident
  // — the API would run with no per-route or global backstop. Fail
  // fast at startup instead of silently booting into an unprotected
  // state. Prod deployments that genuinely need to disable a specific
  // limiter have env.rateLimit.disabled only affecting globalRateLimit
  // (per-route limiters still apply); a blanket opt-out is never the
  // right answer.
  if (data.NODE_ENV === 'production' && data.DISABLE_RATE_LIMIT) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['DISABLE_RATE_LIMIT'],
      message: 'DISABLE_RATE_LIMIT must not be true when NODE_ENV=production',
    });
  }

  // The example JWT values in .env.example satisfy the generic 32-character
  // length rule. If copied unchanged into production, they are publicly
  // known signing keys. Also reject whitespace-only effective secrets and
  // a shared access/refresh secret, which defeats key separation.
  if (data.NODE_ENV === 'production') {
    const accessSecret = data.JWT_SECRET.trim();
    const refreshSecret = data.JWT_REFRESH_SECRET.trim();
    const exampleSecrets = new Set([
      'your-super-secret-jwt-key-min-32-characters',
      'your-super-secret-refresh-key-min-32-characters',
    ]);

    if (accessSecret.length < 32 || exampleSecrets.has(accessSecret)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['JWT_SECRET'],
        message:
          'JWT_SECRET must be a non-placeholder secret of at least 32 non-whitespace characters in production',
      });
    }

    if (refreshSecret.length < 32 || exampleSecrets.has(refreshSecret)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['JWT_REFRESH_SECRET'],
        message:
          'JWT_REFRESH_SECRET must be a non-placeholder secret of at least 32 non-whitespace characters in production',
      });
    }

    if (accessSecret === refreshSecret) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['JWT_REFRESH_SECRET'],
        message: 'JWT_SECRET and JWT_REFRESH_SECRET must be different in production',
      });
    }
  }
});

const parsed = envSchemaWithRedisCheck.safeParse(process.env);

if (!parsed.success) {
  console.error('❌ Invalid environment variables:');
  console.error(parsed.error.flatten().fieldErrors);
  // Under Jest (and any other test runner that sets JEST_WORKER_ID /
  // VITEST), throw instead of process.exit(1). process.exit kills the
  // entire test process — including every suite that hasn't run yet —
  // which is what used to abort the backend suite mid-run when a unit
  // test set NODE_ENV=production (authCookies, etc.) and
  // re-imported this module without REDIS_PASSWORD. Throwing still
  // fails the offending test, but leaves the rest of the run intact.
  // Real server startups (no JEST_WORKER_ID / VITEST) keep the hard
  // exit so a misconfigured deploy never boots with invalid env.
  const runningUnderTest =
    process.env.JEST_WORKER_ID !== undefined ||
    process.env.VITEST !== undefined ||
    process.env.NODE_ENV === 'test';
  if (runningUnderTest) {
    throw new Error(
      `Invalid environment variables: ${JSON.stringify(parsed.error.flatten().fieldErrors)}`
    );
  }
  process.exit(1);
}

const _env = parsed.data;

// The Go-owned email queue is an explicit staged cutover. Refuse to boot the
// API in queue mode unless both the authenticated-encryption key and at least
// one complete provider are configured; otherwise password-reset requests
// could be durably accepted but never deliverable.
if (_env.EMAIL_OUTBOX_ENABLED) {
  const encryptionKey = (_env.EMAIL_OUTBOX_ENCRYPTION_KEY || '').trim();
  let decodedKey: Buffer;
  try {
    decodedKey = Buffer.from(encryptionKey, 'base64url');
  } catch {
    decodedKey = Buffer.alloc(0);
  }
  const hasValidKey = /^[A-Za-z0-9_-]{43}=?$/.test(encryptionKey) && decodedKey.length === 32;
  const hasGmail = Boolean(
    _env.GMAIL_USER &&
      _env.GOOGLE_REFRESH_TOKEN &&
      _env.GOOGLE_CLIENT_ID &&
      _env.GOOGLE_CLIENT_SECRET
  );
  const hasResend = Boolean(_env.RESEND_API_KEY && _env.SMTP_FROM_EMAIL);
  const hasSmtp = Boolean(
    _env.SMTP_HOST && _env.SMTP_USER && _env.SMTP_PASSWORD && _env.SMTP_FROM_EMAIL
  );
  if (!hasValidKey || !(hasGmail || hasResend || hasSmtp)) {
    const fieldErrors = {
      ...(hasValidKey ? {} : { EMAIL_OUTBOX_ENCRYPTION_KEY: ['Must be a base64url-encoded 32-byte key'] }),
      ...(hasGmail || hasResend || hasSmtp
        ? {}
        : { EMAIL_OUTBOX_ENABLED: ['Requires a complete Gmail OAuth, Resend, or SMTP provider configuration'] }),
    };
    console.error('❌ Invalid email outbox environment:');
    console.error(fieldErrors);
    if (process.env.JEST_WORKER_ID !== undefined || process.env.VITEST !== undefined || process.env.NODE_ENV === 'test') {
      throw new Error(`Invalid email outbox environment: ${JSON.stringify(fieldErrors)}`);
    }
    process.exit(1);
  }
}

// parses JWT_EXPIRES_IN ("15m", "1h", "3600", …) into a
// plain integer of seconds. jsonwebtoken accepts this same string
// format via the `ms` package internally, but `ms` is only a
// transitive dependency here (pulled in by jsonwebtoken itself, not
// listed in package.json) — importing it directly would be relying on
// another package's implementation detail that could silently
// disappear on a dependency bump. This covers the same suffixes `ms`
// does for the units actually used in JWT expiry config (s/m/h/d) plus
// a bare integer (already-seconds), which is all env.jwt.expiresIn is
// ever set to in practice.
function parseExpiresInToSeconds(value: string): number {
  const bareNumber = Number(value);
  if (!Number.isNaN(bareNumber) && /^\d+$/.test(value)) return bareNumber;

  const match = /^(\d+)\s*(s|m|h|d)$/.exec(value.trim());
  if (!match) {
    // Falls back to the schema's own default rather than throwing —
    // this only ever feeds a response body field used to size a
    // client-side cookie's maxAge (see auth.service.ts's issueSession/
    // refresh), never the actual token signing (jwt.sign gets the raw
    // env.jwt.expiresIn string directly and does its own validation),
    // so a malformed value here shouldn't be able to crash startup.
    console.error(
      `⚠️  Could not parse JWT_EXPIRES_IN="${value}" — defaulting expiresInSeconds to 900 (15m)`
    );
    return 900;
  }
  const [, amountStr, unit] = match;
  const amount = Number(amountStr);
  const multiplier = { s: 1, m: 60, h: 60 * 60, d: 60 * 60 * 24 }[unit as 's' | 'm' | 'h' | 'd'];
  return amount * multiplier;
}

export const env = {
  port: parseInt(_env.PORT, 10),
  nodeEnv: _env.NODE_ENV,
  frontendUrl: _env.FRONTEND_URL,
  // T542 — same trailing-whitespace class; Neon's connection-string
  // copy can carry a trailing newline. Postgres surfaces this as an
  // auth failure with the literal malformed password in the log, so
  // it's self-diagnosing — but the trim is free and removes the
  // diagnostic burden entirely.
  database: {
    url: _env.DATABASE_URL.trim(),
    connectionLimit: _env.DB_CONNECTION_LIMIT,
    poolTimeoutSeconds: _env.DB_POOL_TIMEOUT_SECONDS,
    applicationName: _env.DB_APPLICATION_NAME,
  },
  jwt: {
    secret: _env.JWT_SECRET,
    refreshSecret: _env.JWT_REFRESH_SECRET,
    expiresIn: _env.JWT_EXPIRES_IN,
    // numeric seconds form of expiresIn, returned to the
    // client in login/register/refresh responses so the frontend can
    // derive its access-token cookie's maxAge from the backend's
    // actual configured TTL instead of a hardcoded constant — see
    // frontend/lib/cookies.ts's cookieMaxAgeFromExpiresIn.
    expiresInSeconds: parseExpiresInToSeconds(_env.JWT_EXPIRES_IN),
    // Same treatment as expiresIn/expiresInSeconds above, for the
    // refresh token: jwt.ts's signRefreshToken uses the raw string for
    // jwt.sign, authCookies.ts uses the seconds form (×1000) for the
    // cookie's maxAge — both now read from this single value instead
    // of each hardcoding '7d' independently.
    refreshExpiresIn: _env.JWT_REFRESH_EXPIRES_IN,
    refreshExpiresInSeconds: parseExpiresInToSeconds(_env.JWT_REFRESH_EXPIRES_IN),
  },
  redis: {
    host: (_env.REDIS_HOST || '').trim(),
    port: parseInt(_env.REDIS_PORT, 10),
    // T540 — same trailing-whitespace class as cloudinary.apiKey /
    // googleOAuth.clientId / email.resendApiKey below (their own
    // comments document the production incidents). Aiven's dashboard
    // copy button is the source here; without trim, ioredis sends
    // AUTH <password>\n and Aiven rejects with no hint that whitespace
    // is the cause. .trim() is a no-op on a clean value.
    username: (_env.REDIS_USERNAME || '').trim() || undefined,
    password: (_env.REDIS_PASSWORD || '').trim() || undefined,
    tls: _env.REDIS_TLS,
  },
  // null → cache keys share the primary `redis` client (see config/redis.ts).
  redisCache: (_env.REDIS_CACHE_HOST || '').trim()
    ? {
        host: (_env.REDIS_CACHE_HOST || '').trim(),
        port: parseInt(_env.REDIS_CACHE_PORT ?? _env.REDIS_PORT, 10),
        username: (_env.REDIS_CACHE_USERNAME || _env.REDIS_USERNAME || '').trim() || undefined,
        password: (_env.REDIS_CACHE_PASSWORD || _env.REDIS_PASSWORD || '').trim() || undefined,
        tls: _env.REDIS_CACHE_TLS ?? _env.REDIS_TLS,
      }
    : null,
  redisServices: {
    sessionsUrl: _env.REDIS_SESSION_URL,
    rateLimitUrl: _env.REDIS_RATE_LIMIT_URL,
    pubSubUrl: _env.REDIS_PUBSUB_URL,
    queueUrl: _env.REDIS_QUEUE_URL,
    presenceUrl: _env.REDIS_PRESENCE_URL,
    bufferUrl: _env.REDIS_BUFFER_URL,
    cacheUrl: _env.REDIS_CACHE_URL,
  },
  security: {
    // Parse to number — Express trust proxy requires a number, not a string
    trustProxy: parseInt(_env.TRUST_PROXY, 10),
    blacklistStrict: _env.BLACKLIST_STRICT,
    // T530-app — see schema entry above for the rationale.
    corsExtraOrigins: _env.CORS_EXTRA_ORIGINS ?? '',
    // COOKIE-POLICY-01 — see schema entries above.
    cookieDomain: (_env.COOKIE_DOMAIN || '').trim() || undefined,
    cookieSameSite: _env.COOKIE_SAMESITE as 'none' | 'lax' | 'strict',
  },
  cloudinary: {
    // .trim() defends against the single most common cause of Cloudinary
    // "Invalid Signature" 401s: a trailing newline/space picked up when
    // copy-pasting the secret from the Cloudinary dashboard into Railway's
    // Variables UI. The value still "looks" set (isConfigured stays true),
    // but the signature Cloudinary computes server-side won't match ours.
    cloudName: (_env.CLOUDINARY_CLOUD_NAME || '').trim(),
    apiKey: (_env.CLOUDINARY_API_KEY || '').trim(),
    apiSecret: (_env.CLOUDINARY_API_SECRET || '').trim(),
    // PROD-FIX: all three vars are `.optional()` in the schema above
    // (so a deploy with none set boots fine), but every upload/avatar/
    // logo/cover call unconditionally calls cloudinary.config() with
    // whatever is here. Missing/blank creds don't fail at boot — they
    // fail on the *first* upload request, with Cloudinary's own error
    // swallowed into a generic "Image upload failed" (see cloudinary.ts).
    // This flag lets index.ts fail loudly at startup instead.
    isConfigured: Boolean(
      (_env.CLOUDINARY_CLOUD_NAME || '').trim() &&
      (_env.CLOUDINARY_API_KEY || '').trim() &&
      (_env.CLOUDINARY_API_SECRET || '').trim()
    ),
  },
  // same isConfigured pattern as email.isConfigured
  // above — true only once all three vars are present. Consumed by
  // google.strategy.ts (whether to register the Passport strategy at
  // all) and auth.routes.ts / auth.controller.ts (whether to accept
  // requests to /auth/google at all, vs. returning a clear 503).
  // trim() all three values -- same class of
  // bug cloudinary's own comment above documents (a trailing newline
  // or space picked up when pasting from a dashboard into an env UI).
  // Without this, the app still considers OAuth "configured" (the
  // un-trimmed strings are truthy), Passport builds a Google auth
  // request, and Google responds 401 invalid_client: "The OAuth client
  // was not found" -- because the client_id it received literally has
  // a space on the end. Reproduction seen in production on
  // /auth/google after a Render Dashboard paste.
  googleOAuth: {
    clientId: (_env.GOOGLE_CLIENT_ID || '').trim(),
    clientSecret: (_env.GOOGLE_CLIENT_SECRET || '').trim(),
    callbackUrl: (_env.GOOGLE_CALLBACK_URL || '').trim(),
    isConfigured: Boolean(
      (_env.GOOGLE_CLIENT_ID || '').trim() &&
      (_env.GOOGLE_CLIENT_SECRET || '').trim() &&
      (_env.GOOGLE_CALLBACK_URL || '').trim()
    ),
  },
  // CENTRALIZE-04 +
  rateLimit: {
    disabled: _env.DISABLE_RATE_LIMIT,
    // configurable max for
    // /auth/forgot-password. Default 5 (was hardcoded 3) -- too
    // strict for Gaza's carrier-grade NAT (many subscribers share
    // one public IP) and for the common "mistyped then corrected"
    // pattern. Configurable so testing can raise it without a
    // code change.
    forgotPasswordMax: _env.FORGOT_PASSWORD_RATE_LIMIT_MAX
      ? parseInt(_env.FORGOT_PASSWORD_RATE_LIMIT_MAX, 10)
      : 5,
  },

  email: {
    // same trailing-whitespace/\n class of bug
    // cloudinary.apiKey and googleOAuth.clientId already trim() for
    // (their own comments document the production incident). A key
    // pasted from Resend's dashboard into Render's Variables UI
    // commonly picks up a trailing newline, which makes the string
    // truthy (so the service looks "configured") but produces a 401
    // from Resend on every send, with no clue in the error that the
    // problem is whitespace. .trim() is a no-op on a clean key.
    resendApiKey: (_env.RESEND_API_KEY || '').trim(),
    // Gmail OAuth sender takes priority over
    // Resend when both are set -- it accepts any recipient, whereas
    // Resend's sandbox only delivers to the account owner until a
    // custom domain is verified.
    gmailUser: (_env.GMAIL_USER || '').trim(),
    googleRefreshToken: (_env.GOOGLE_REFRESH_TOKEN || '').trim(),
    // T541 — same trailing-whitespace class: a Mailtrap/SendGrid/
    // provider password pasted with a trailing newline fails auth at
    // send time as an opaque error (the failure that motivated the
    // .trim() on cloudinary.apiKey and googleOAuth.clientId).
    smtpHost: (_env.SMTP_HOST || '').trim(),
    smtpPort: _env.SMTP_PORT ? parseInt(_env.SMTP_PORT, 10) : 587,
    smtpSecure: _env.SMTP_SECURE ?? false,
    smtpUser: (_env.SMTP_USER || '').trim(),
    smtpPassword: (_env.SMTP_PASSWORD || '').trim(),
    // previously hardcoded to a placeholder
    // ('no-reply@example.com') when SMTP_FROM_EMAIL was unset, even
    // when Gmail OAuth or Resend was the active sender. Every message
    // then went out with a From address no provider recognized.
    // Now derives from whichever provider is configured:
    // SMTP_FROM_EMAIL, else GMAIL_USER, else the placeholder — with
    // the same .trim() cloudinary.apiKey and googleOAuth.clientId
    // already apply.
    //
    // T574 — RESEND_API_KEY is deliberately NOT part of this fallback
    // chain. Resend requires the From address to match a domain that
    // has been verified in the Resend dashboard; deriving a value from
    // an API key (which is just an opaque string, not an address) is
    // not possible, and using the placeholder 'no-reply@example.com'
    // against Resend guarantees a 4xx rejection. An operator using
    // Resend MUST set SMTP_FROM_EMAIL explicitly to an address on
    // their verified domain — that's documented in .env.example next
    // to RESEND_API_KEY. What changed in T574: made it explicit in
    // this comment instead of leaving the next reader to wonder why
    // env.email.fromEmail silently ignores a configured Resend key.
    fromEmail: (_env.SMTP_FROM_EMAIL || _env.GMAIL_USER || 'no-reply@example.com').trim(),
    fromName: _env.SMTP_FROM_NAME || 'سوق غزة',
    // Email sending is considered "configured" only once host+user+password
    // are all present — partial config (e.g. just a from-address) isn't
    // enough to attempt a real SMTP connection.
    // "configured" now means any of the
    // three senders is usable: Gmail OAuth, Resend, or
    outboxEnabled: _env.EMAIL_OUTBOX_ENABLED,
    outboxEncryptionKey: (_env.EMAIL_OUTBOX_ENCRYPTION_KEY || '').trim(),
    isConfigured: Boolean(
      (_env.GMAIL_USER &&
        _env.GOOGLE_REFRESH_TOKEN &&
        _env.GOOGLE_CLIENT_ID &&
        _env.GOOGLE_CLIENT_SECRET) ||
      (_env.RESEND_API_KEY && _env.SMTP_FROM_EMAIL) ||
      (_env.SMTP_HOST && _env.SMTP_USER && _env.SMTP_PASSWORD && _env.SMTP_FROM_EMAIL)
    ),
    // T590 — see schema entry above for the full rationale.
    verificationGating: _env.EMAIL_VERIFICATION_GATING,
  },
  // same isConfigured pattern as email above —
  // pushService.ts checks this once at first use and falls back to
  // logging instead of throwing when any piece is missing, so the app
  // keeps starting and running normally without real VAPID keys.
  notificationQueue: {
    enabled: _env.NOTIFICATION_QUEUE_ENABLED,
    workerEnabled: _env.NOTIFICATION_WORKER_ENABLED,
    concurrency: Math.max(1, parseInt(_env.NOTIFICATION_QUEUE_CONCURRENCY, 10)),
    emailFallbackDelayMinutes: Math.max(
      1,
      parseInt(_env.NOTIFICATION_EMAIL_FALLBACK_DELAY_MINUTES, 10)
    ),
    emailFallbackGapMinutes: Math.max(
      1,
      parseInt(_env.NOTIFICATION_EMAIL_FALLBACK_GAP_MINUTES, 10)
    ),
  },
  recommendations: {
    coViewEnabled: _env.RECOMMENDATIONS_COVIEW_ENABLED,
  },
  sseReplay: {
    maxEvents: parseInt(_env.SSE_REPLAY_MAX_EVENTS, 10),
    ttlSeconds: Math.max(60, parseInt(_env.SSE_REPLAY_TTL_SECONDS, 10)),
  },
  webPush: {
    publicKey: _env.VAPID_PUBLIC_KEY || '',
    privateKey: _env.VAPID_PRIVATE_KEY || '',
    subject: _env.VAPID_SUBJECT || 'mailto:admin@example.com',
    isConfigured: Boolean(_env.VAPID_PUBLIC_KEY && _env.VAPID_PRIVATE_KEY),
  },
  // NEW — see FIREBASE_* doc comment above. Same graceful-degradation
  // convention as webPush: fcmPushService.ts logs instead of throwing
  // when unconfigured.
  fcm: {
    projectId: _env.FIREBASE_PROJECT_ID || '',
    clientEmail: _env.FIREBASE_CLIENT_EMAIL || '',
    privateKey: (_env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n'),
    isConfigured: Boolean(
      _env.FIREBASE_PROJECT_ID && _env.FIREBASE_CLIENT_EMAIL && _env.FIREBASE_PRIVATE_KEY
    ),
  },
  securityAlert: {
    webhookUrl: _env.SECURITY_ALERT_WEBHOOK_URL || '',
  },
  edgePurge: {
    zoneId: (_env.CF_PURGE_ZONE_ID ?? '').trim(),
    apiToken: (_env.CF_PURGE_API_TOKEN ?? '').trim(),
    workerPurgeUrl: (_env.EDGE_WORKER_PURGE_URL ?? '').trim(),
    workerPurgeToken: (_env.EDGE_WORKER_PURGE_TOKEN ?? '').trim(),
    nextRevalidationUrl: (_env.NEXT_CACHE_REVALIDATION_URL ?? '').trim(),
    nextRevalidationSecret: (_env.NEXT_CACHE_REVALIDATION_SECRET ?? '').trim(),
    // Never fire real cache calls from the test suite. The explicit kill
    // switch is required, and at least one complete purge destination must exist.
    enabled:
      _env.NODE_ENV !== 'test' &&
      _env.CF_CACHE_TAG_PURGE_ENABLED === 'true' &&
      (Boolean(
        (_env.EDGE_WORKER_PURGE_URL ?? '').trim() &&
        (_env.EDGE_WORKER_PURGE_TOKEN ?? '').trim().length >= 32
      ) ||
        Boolean((_env.CF_PURGE_ZONE_ID ?? '').trim() && (_env.CF_PURGE_API_TOKEN ?? '').trim()) ||
        Boolean(
          (_env.NEXT_CACHE_REVALIDATION_URL ?? '').trim() &&
          (_env.NEXT_CACHE_REVALIDATION_SECRET ?? '').trim()
        )),
  },
  ads: {
    maxPerUser: parseInt(_env.MAX_ADS_PER_USER, 10),
    imageLockTtlSeconds: parseInt(_env.IMAGE_LOCK_TTL_SECONDS, 10),
  },
  locks: {
    sellerLockTtlSeconds: parseInt(_env.SELLER_LOCK_TTL_SECONDS, 10),
    storeLockTtlSeconds: parseInt(_env.STORE_LOCK_TTL_SECONDS, 10),
    serviceProviderLockTtlSeconds: parseInt(_env.SERVICE_PROVIDER_LOCK_TTL_SECONDS, 10),
  },
  health: {
    cacheDurationMs: parseInt(_env.HEALTH_CACHE_DURATION_MS, 10),
  },
  fraud: {
    rapidPostingWindowSeconds: parseInt(_env.FRAUD_RAPID_POSTING_WINDOW_SECONDS, 10),
    rapidPostingMaxPosts: parseInt(_env.FRAUD_RAPID_POSTING_MAX_POSTS, 10),
    newAccountWindowHours: parseInt(_env.FRAUD_NEW_ACCOUNT_WINDOW_HOURS, 10),
    autoFlagThreshold: parseInt(_env.FRAUD_AUTO_FLAG_THRESHOLD, 10),
    reportAutoHideThreshold: parseInt(_env.AD_REPORT_AUTO_HIDE_THRESHOLD, 10),
  },
  analytics: {
    queryTimeoutMs: parseInt(_env.ANALYTICS_QUERY_TIMEOUT_MS, 10),
    retentionDays: parseInt(_env.ANALYTICS_RETENTION_DAYS, 10),
  },
  buffers: {
    flushTimersEnabled: _env.EXPRESS_BUFFER_FLUSH_ENABLED,
  },
  userSimulator: {
    runnerUrl: (_env.USER_SIMULATOR_RUNNER_URL || '').trim().replace(/\/$/, ''),
    runnerToken: (_env.USER_SIMULATOR_RUNNER_TOKEN || '').trim(),
    isConfigured: Boolean(_env.USER_SIMULATOR_RUNNER_URL && _env.USER_SIMULATOR_RUNNER_TOKEN),
  },
  observability: {
    sentryDsn: _env.SENTRY_DSN || '',
    sentryTracesSampleRate: parseFloat(_env.SENTRY_TRACES_SAMPLE_RATE),
    metricsToken: (_env.METRICS_TOKEN || '').trim(),
    errorReporterWebhookUrl: _env.ERROR_REPORTER_WEBHOOK_URL || '',
  },
  // CENTRALIZE-04
  reports: {
    failedTaskRetentionDays: parseInt(_env.FAILED_TASK_RETENTION_DAYS, 10),
    staleBoostDays: parseInt(_env.STALE_BOOST_DAYS, 10),
    dryRun: _env.DRY_RUN,
  },
} as const;
