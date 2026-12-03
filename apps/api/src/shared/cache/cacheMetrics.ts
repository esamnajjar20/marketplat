import client from 'prom-client';
import { register } from '../observability/metricsRegistry';

/** Stable cache labels only. Never use user IDs, cache keys, URLs or query values here. */
export type CacheMetricName =
  | 'admin:stats'
  | 'ads:list'
  | 'generation'
  | 'home'
  | 'home:feed'
  | 'list:products'
  | 'list:service-listings'
  | 'list:service-providers'
  | 'list:stores'
  | 'notifications:unread'
  | 'recommendations'
  | 'search:results'
  | 'users:profile'
  | 'users:snapshot';

const CACHE_NAMES: ReadonlySet<string> = new Set([
  'admin:stats',
  'ads:list',
  'generation',
  'home',
  'home:feed',
  'list:products',
  'list:service-listings',
  'list:service-providers',
  'list:stores',
  'notifications:unread',
  'recommendations',
  'search:results',
  'users:profile',
  'users:snapshot',
]);

export type CacheEvent =
  | 'hit'
  | 'stale'
  | 'miss'
  | 'bypass'
  | 'refresh_ok'
  | 'refresh_fail'
  | 'lock_skip'
  | 'generation_bump_ok'
  | 'generation_bump_fail';
const EVENTS: readonly CacheEvent[] = [
  'hit',
  'stale',
  'miss',
  'bypass',
  'refresh_ok',
  'refresh_fail',
  'lock_skip',
  'generation_bump_ok',
  'generation_bump_fail',
];
type Counters = Record<CacheEvent, number>;
const counters = new Map<string, Counters>();
const empty = (): Counters => Object.fromEntries(EVENTS.map(e => [e, 0])) as Counters;

/**
 * Runtime guard as well as a TypeScript union: JavaScript callers, tests, or a
 * future unsafe cast must not be able to create one Prometheus label per user,
 * URL, cache key, or arbitrary query. Unknown labels collapse into one bucket.
 */
function normalizeCacheName(name: string): CacheMetricName | 'unknown' {
  return CACHE_NAMES.has(name) ? (name as CacheMetricName) : 'unknown';
}

const eventsTotal = new client.Counter({
  name: 'app_cache_events_total',
  help: 'Cache events by logical cache name and outcome',
  labelNames: ['cache', 'event'] as const,
  registers: [register],
});
const operationDuration = new client.Histogram({
  name: 'app_cache_operation_duration_seconds',
  help: 'Cache operation duration by logical cache name and outcome',
  labelNames: ['cache', 'event'] as const,
  buckets: [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2, 5],
  registers: [register],
});

const writeBytesTotal = new client.Counter({
  name: 'app_cache_write_bytes_total',
  help: 'Bytes sent to Redis by cache envelope writes (kind=raw: JSON size, kind=sent: after compression)',
  labelNames: ['cache', 'kind'] as const,
  registers: [register],
});
const writeBytesByCache = new Map<string, { raw: number; sent: number; writes: number }>();

export const cacheMetrics = {
  /** Outbound bytes of one cache write: raw JSON size vs what was actually sent to Redis. */
  observeWrite(name: string, rawBytes: number, sentBytes: number): void {
    const safeName = normalizeCacheName(name);
    writeBytesTotal.inc({ cache: safeName, kind: 'raw' }, rawBytes);
    writeBytesTotal.inc({ cache: safeName, kind: 'sent' }, sentBytes);
    const entry = writeBytesByCache.get(safeName) ?? { raw: 0, sent: 0, writes: 0 };
    entry.raw += rawBytes;
    entry.sent += sentBytes;
    entry.writes += 1;
    writeBytesByCache.set(safeName, entry);
  },
  /** Cumulative write volume since boot, for the keep-warm log line. */
  writeBytesSnapshot(): Record<string, { raw: number; sent: number; writes: number }> {
    return Object.fromEntries(writeBytesByCache);
  },
  record(name: string, event: CacheEvent): void {
    const safeName = normalizeCacheName(name);
    let c = counters.get(safeName);
    if (!c) {
      c = empty();
      counters.set(safeName, c);
    }
    c[event] += 1;
    eventsTotal.inc({ cache: safeName, event });
  },
  observeDuration(name: string, event: CacheEvent, seconds: number): void {
    if (!Number.isFinite(seconds) || seconds < 0) return;
    operationDuration.observe({ cache: normalizeCacheName(name), event }, seconds);
  },
  snapshot(): Record<string, Counters & { servedFromCache: number }> {
    const out: Record<string, Counters & { servedFromCache: number }> = {};
    for (const [name, c] of counters) {
      const reads = c.hit + c.stale + c.miss + c.bypass;
      out[name] = {
        ...c,
        servedFromCache: reads === 0 ? 0 : Number(((c.hit + c.stale) / reads).toFixed(3)),
      };
    }
    return out;
  },
  reset(): void {
    counters.clear();
    writeBytesByCache.clear();
    writeBytesTotal.reset();
    eventsTotal.reset();
    operationDuration.reset();
  },
};
