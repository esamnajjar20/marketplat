import {
  ensureHomepageFresh,
  HOME_KEEPWARM_MAX_AGE_MS,
} from '../modules/discovery/home/home.cache';
import { HOME_CITIES } from '../modules/discovery/home/home.validation';
import { selectWarmupCities } from './cacheWarmupConfig';
import { categoriesService } from '../modules/classifieds/categories/categories.service';
import { productCategoriesService } from '../modules/commerce/product-categories/product-categories.service';
import { serviceCategoriesService } from '../modules/services/service-categories/service-categories.service';
import { adsService } from '../modules/classifieds/ads/ads.service';
import { guardedCache } from '../shared/resilience/cacheGuard';
import { cacheMetrics } from '../shared/cache/cacheMetrics';
import { cacheClient } from '../shared/cache/swrCache';
import { logger } from '../shared/observability/logger';
import {
  WARMED_ADS_DEFAULT_QUERY,
  WARMED_ADS_FEATURED_QUERY,
  WARMED_PRODUCTS_DEFAULT_QUERY,
  WARMED_PRODUCTS_HOME_QUERY,
  WARMED_SERVICE_LISTINGS_DEFAULT_QUERY,
  WARMED_SERVICE_PROVIDERS_DEFAULT_QUERY,
  WARMED_STORES_DEFAULT_QUERY,
  WARMED_STORES_HOME_QUERY,
} from '../shared/cache/warmedListQueries';
import {
  cacheWarmupTasksTotal,
  cacheWarmupTaskDurationSeconds,
} from '../shared/observability/metrics';
import { productsService } from '../modules/commerce/products/products.service';
import { storesService } from '../modules/commerce/stores/stores.service';
import { serviceListingsService } from '../modules/services/service-listings/service-listings.service';
import { serviceProvidersService } from '../modules/services/service-providers/service-providers.service';
import { sleep } from '../shared/utils/sleep';
import { CACHE_POLICY } from '../shared/cache/cachePolicy';

/**
 * / CACHE-KEEPWARM-01: keep the public, viewer-independent
 * Redis caches warm — at boot AND continuously.
 *
 * Why boot warmup alone was not enough: the homepage entry lives 10 minutes
 * (hard TTL) and after that the first visitor of every key pays the whole
 * 11+ query assembly again. The boot warmup ran once and only covered the
 * "general" key, so the 10 city variants were always cold and everything went
 * cold again after ~10 minutes without traffic.
 *
 * Now:
 *  - the general home key, operator-selected allow-listed city variants and
 *    the three category trees are covered;
 *  - a keep-warm loop re-checks them every KEEP_WARM_INTERVAL_MS (well under
 *    the 10-minute hard TTL) and rebuilds only what is missing, invalidated or
 *    older than HOME_KEEPWARM_MAX_AGE_MS (so it never falls off the hard TTL,
 *    and never re-runs an assembly real traffic just refreshed) — a healthy
 *    cache costs 11 cheap Redis reads per cycle;
 *  - the loop is leader-elected through a Redis lock, so PM2 cluster workers
 *    (or several Railway replicas) don't all rebuild the same keys;
 *  - rebuilds go through the same lock/singleflight/generation logic real
 *    requests use, so warming can never write a shape or a stale generation
 *    the readers don't expect;
 *  - sequential with a short pause: a cold start never fans out a burst of
 *    queries;
 *  - failures are logged and swallowed: warming is an optimisation, never a
 *    startup dependency. If Redis is unreachable the cycle is skipped.
 *
 * Only keys identical for every viewer (no per-user data) are warmed.
 */
export const KEEP_WARM_INTERVAL_MS = CACHE_POLICY.server.warmup.keepWarmIntervalMs;

/**
 * BANDWIDTH-01: with no public traffic there is nobody to keep the cache warm
 * for, yet every cycle rewrites ~20 Redis keys (outbound bytes on Render). After
 * KEEP_WARM_IDLE_PAUSE_MS (default 20 min) without a public API request the loop
 * pauses; the first request after a pause simply rebuilds on demand (the hard
 * TTL is 10 min, so those keys would have expired by then anyway).
 * Set KEEP_WARM_IDLE_PAUSE_MS=0 to keep the previous always-on behaviour.
 */
let lastPublicTrafficAt = Date.now(); // boot counts as activity: the first cycle still runs
export function markPublicTraffic(): void {
  lastPublicTrafficAt = Date.now();
}
function idlePauseMs(): number {
  const raw = process.env.KEEP_WARM_IDLE_PAUSE_MS;
  if (raw === undefined || raw.trim() === '') return 20 * 60_000;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : 20 * 60_000;
}
export function isKeepWarmIdle(now = Date.now()): boolean {
  const pause = idlePauseMs();
  return pause > 0 && now - lastPublicTrafficAt > pause;
}
export const KEEP_WARM_LEADER_KEY = 'cache:keepwarm:leader';
export const WARMUP_PAUSE_MS = CACHE_POLICY.server.warmup.pauseMs;
/**
 * Operators may reduce background DB/cache work to the cities with the most
 * real traffic. Values are intersected with HOME_CITIES; unknown values never
 * create new public cache keys. Unset preserves all supported cities.
 */
export const ACTIVE_WARMUP_CITIES = selectWarmupCities(
  process.env.CACHE_WARMUP_CITIES,
  HOME_CITIES
);
const CACHE_PRESSURE_RATIO = CACHE_POLICY.server.warmup.cachePressureRatio;
const MIN_WARMUP_PRIORITY_UNDER_PRESSURE = 85;

/**
 * Under memory pressure, do not re-create low-priority cache entries.
 * The dedicated cache Redis should use allkeys-lru/allkeys-lfu to evict
 * cold disposable payloads automatically; this prevents the warmup loop
 * from immediately filling the space again with city variants and strips.
 */
async function isCacheUnderPressure(): Promise<boolean> {
  try {
    const client = cacheClient();
    if (typeof client.info !== 'function') return false; // minimal test doubles may omit INFO
    const info = await client.info('memory');
    const usedMatch = info.match(/^used_memory:(\d+)\s*$/m);
    const maxMatch = info.match(/^maxmemory:(\d+)\s*$/m);
    if (!usedMatch || !maxMatch) return false;
    const used = Number(usedMatch[1]);
    const max = Number(maxMatch[1]);
    if (!Number.isSafeInteger(used) || !Number.isSafeInteger(max) || used < 0 || max <= 0) {
      return false;
    }
    return used / max >= CACHE_PRESSURE_RATIO;
  } catch (error) {
    logger.warn('[cache-warmup] unable to inspect cache memory; preserving normal warmup', error);
    return false;
  }
}

export interface WarmupTask {
  name: string;
  /** Higher priority tasks run first. */
  priority?: number;
  /** Viewer-independent cache workload. */
  run: () => Promise<unknown>;
}

const homeTask = (city: string | undefined): WarmupTask => ({
  name: `home:${city ?? 'general'}`,
  priority: city ? 60 : 100,
  // Age-gated: a key that real traffic (or the post-invalidation rewarm) rebuilt
  // recently is skipped, so an idle-but-healthy cache costs 11 cheap reads per
  // cycle instead of 11 full assemblies.
  run: () => ensureHomepageFresh({ city }, { maxAgeMs: HOME_KEEPWARM_MAX_AGE_MS }),
});

// Order matters: general first (most traffic), then the category trees (every
// city homepage embeds them, so they are already cached when cities rebuild),
// then default first-page public lists (hard TTL 600s
// so the 240s keep-warm interval can hold them), then the ten city variants.
export const WARMUP_TASKS: ReadonlyArray<WarmupTask> = [
  homeTask(undefined),
  { name: 'categories', priority: 95, run: () => categoriesService.getCategories() },
  {
    name: 'product-categories',
    priority: 94,
    run: () => productCategoriesService.getProductCategories(),
  },
  {
    name: 'service-categories',
    priority: 93,
    run: () => serviceCategoriesService.getServiceCategories(),
  },
  // Default first pages only (no filters/search) — the exact shapes live in
  // shared/cache/warmedListQueries.ts, which is also what gives these keys the
  // 600s hard TTL that lets a 240s cycle actually hold them (FIX WARM-LIST-HARD-TTL-01).
  // Shapes match the frontend warming contract (lib/warmingQueryContract.ts).
  {
    name: 'ads:list:default',
    priority: 92,
    run: () => adsService.getAds(WARMED_ADS_DEFAULT_QUERY),
  },
  {
    name: 'ads:list:featured',
    priority: 91,
    run: () => adsService.getAds(WARMED_ADS_FEATURED_QUERY),
  },
  {
    name: 'products:list:default',
    priority: 88,
    run: () => productsService.getProducts(WARMED_PRODUCTS_DEFAULT_QUERY),
  },
  {
    name: 'stores:list:default',
    priority: 87,
    run: () => storesService.getStores(WARMED_STORES_DEFAULT_QUERY),
  },
  {
    name: 'service-listings:list:default',
    priority: 86,
    run: () => serviceListingsService.getServiceListings(WARMED_SERVICE_LISTINGS_DEFAULT_QUERY),
  },
  {
    name: 'service-providers:list:default',
    priority: 85,
    run: () => serviceProvidersService.getServiceProviders(WARMED_SERVICE_PROVIDERS_DEFAULT_QUERY),
  },
  // Home-page strips (frontend queries /products?limit=8… and /stores?limit=6…).
  // They were never warmed server-side, so the first home visitor after every
  // expiry paid two DB list queries (FIX WARM-HOME-STRIPS-01).
  {
    name: 'products:list:home',
    priority: 84,
    run: () => productsService.getProducts(WARMED_PRODUCTS_HOME_QUERY),
  },
  {
    name: 'stores:list:home',
    priority: 83,
    run: () => storesService.getStores(WARMED_STORES_HOME_QUERY),
  },
  ...ACTIVE_WARMUP_CITIES.map(city => homeTask(city)),
];

export async function warmPublicCaches(
  tasks: ReadonlyArray<WarmupTask> = WARMUP_TASKS,
  pauseMs = 0
): Promise<{ ok: number; failed: number }> {
  let ok = 0;
  let failed = 0;
  const startedAt = Date.now();

  const orderedTasks = [...tasks].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
  const underPressure = await isCacheUnderPressure();
  const eligibleTasks = underPressure
    ? orderedTasks.filter(task => (task.priority ?? 0) >= MIN_WARMUP_PRIORITY_UNDER_PRESSURE)
    : orderedTasks;
  if (underPressure) {
    logger.warn('[cache-warmup] cache memory >= 85%; skipping low-priority warmup tasks', {
      skipped: orderedTasks
        .filter(task => (task.priority ?? 0) < MIN_WARMUP_PRIORITY_UNDER_PRESSURE)
        .map(task => task.name),
      retained: eligibleTasks.map(task => task.name),
    });
  }
  for (let i = 0; i < eligibleTasks.length; i += 1) {
    const task = eligibleTasks[i];
    const taskStartedAt = process.hrtime.bigint();
    try {
      await task.run();
      ok += 1;
      cacheWarmupTasksTotal.inc({ task: task.name, outcome: 'success' });
    } catch (error) {
      failed += 1;
      cacheWarmupTasksTotal.inc({ task: task.name, outcome: 'failure' });
      logger.warn(`[cache-warmup] ${task.name} failed`, error);
    } finally {
      cacheWarmupTaskDurationSeconds.observe(
        { task: task.name },
        Number(process.hrtime.bigint() - taskStartedAt) / 1e9
      );
    }
    if (pauseMs > 0 && i < eligibleTasks.length - 1) await sleep(pauseMs);
  }

  logger.info('[cache-warmup] done', { ok, failed, ms: Date.now() - startedAt });
  return { ok, failed };
}

/** Only one process per interval runs the cycle. Fails closed: no Redis → nothing to warm. */
async function acquireLeadership(intervalMs: number): Promise<boolean> {
  try {
    const res = await guardedCache(() =>
      cacheClient().set(
        KEEP_WARM_LEADER_KEY,
        String(process.pid),
        'PX',
        Math.max(1_000, intervalMs - 5_000),
        'NX'
      )
    );
    return res === 'OK';
  } catch {
    return false;
  }
}

export async function runKeepWarmCycle(
  intervalMs = KEEP_WARM_INTERVAL_MS
): Promise<{ ok: number; failed: number } | null> {
  if (!(await acquireLeadership(intervalMs))) return null;
  const result = await warmPublicCaches(WARMUP_TASKS, WARMUP_PAUSE_MS);
  // Hit ratio / synchronous-rebuild counts since boot, so "is the cache
  // actually working?" is answerable from the logs.
  logger.info('[cache-metrics]', cacheMetrics.snapshot());
  logger.info('[cache-write-bytes]', cacheMetrics.writeBytesSnapshot());
  return result;
}

/**
 * Entry point for server.ts: first cycle after `initialDelayMs` (lets the
 * process finish its own startup), then every `intervalMs`. Timers are
 * unref()'d so they never delay a graceful shutdown. Returns a stop function.
 */
export function startCacheKeepWarm(
  options: { initialDelayMs?: number; intervalMs?: number } = {}
): () => void {
  // KEEP-WARM-KILL-SWITCH: disabled via env to stop Neon drain.
  if (process.env.KEEP_WARM_ENABLED === 'false') {
    // eslint-disable-next-line no-console
    console.log('[warmup] disabled via KEEP_WARM_ENABLED=false');
    return () => {};
  }
  const { initialDelayMs = 2_000, intervalMs = KEEP_WARM_INTERVAL_MS } = options;
  let running = false;
  let interval: NodeJS.Timeout | undefined;

  const tick = async (): Promise<void> => {
    if (running) return; // a slow cycle must never overlap the next one
    if (isKeepWarmIdle()) return; // BANDWIDTH-01: no traffic, nothing worth warming
    running = true;
    try {
      await runKeepWarmCycle(intervalMs);
    } catch (error) {
      logger.warn('[cache-warmup] unexpected failure', error);
    } finally {
      running = false;
    }
  };

  const first = setTimeout(() => {
    void tick();
    interval = setInterval(() => void tick(), intervalMs);
    interval.unref();
  }, initialDelayMs);
  first.unref();

  return () => {
    clearTimeout(first);
    if (interval) clearInterval(interval);
  };
}
