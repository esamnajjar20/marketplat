import { sessionRedis as redis } from '../../config/redis';
import { prisma } from '../../config/prisma';
import { logger } from '../observability/logger';
import { invalidateCachedUserProfile } from './userProfileCache';
import type Redis from 'ioredis';
import { ttlWithJitter } from './ttlJitter';
import { cachePolicy } from './cachePolicy';
import { cacheMetrics } from './cacheMetrics';
import { withTimeout } from '../utils/withTimeout';

/**
 * Prisma has no per-query timeout on an established-but-dead pooled
 * connection, so a wedged connection can park this read forever (that read
 * sits on the credentialed path of every authenticated request). Bound it
 * so the request fails fast (getOrFetch catches and degrades to null)
 * instead of hanging.
 */
const DB_USER_FETCH_TIMEOUT_MS = 5_000;

const USER_CACHE_PREFIX = 'user_cache:';
const USER_SNAPSHOT_POLICY = cachePolicy('personal').server;
const BASE_TTL = USER_SNAPSHOT_POLICY.userSnapshotTtlSec;
const JITTER = USER_SNAPSHOT_POLICY.userSnapshotTtlJitterSec;
const L1_TTL_MS = USER_SNAPSHOT_POLICY.userSnapshotL1TtlMs;
const L1_MAX_ENTRIES = USER_SNAPSHOT_POLICY.userSnapshotL1MaxEntries;
// Cross-worker invalidation channel — see the "Cross-worker L1
// invalidation" block below for why this exists and why init is eager.
const INVALIDATION_CHANNEL = 'user_cache:invalidate';
const L1 = new Map<string, { user: CachedUser; exp: number }>();

export const getUserCacheKey = (userId: string): string => `${USER_CACHE_PREFIX}${userId}`;

const inflightMap = new Map<string, Promise<CachedUser | null>>();

// FIX USERCACHE-RACE-01: invalidate() used to be able to run while a
// getOrFetch() DB read was in flight; that read then wrote its (pre-change)
// snapshot into Redis/L1 AFTER the invalidation — re-caching a stale
// isActive/role for up to BASE_TTL (5 min). For a ban that is an auth
// bypass window. Each invalidation now stamps a per-user generation; a
// fetch that started before the stamp changed never writes its result.
// Monotonic global counter + bounded map: eviction only ever makes a
// comparison differ (=> harmless extra refetch), never falsely match.
let genCounter = 0;
const GEN = new Map<string, number>();
const GEN_MAX = 10_000;

function currentGen(userId: string): number {
  return GEN.get(userId) ?? 0;
}

function bumpGen(userId: string): void {
  GEN.delete(userId);
  GEN.set(userId, ++genCounter);
  if (GEN.size > GEN_MAX) {
    const first = GEN.keys().next().value;
    if (first) GEN.delete(first);
  }
}

export interface CachedUser {
  id: string;
  role: string;
  isActive: boolean;
  // FIX FEAT-EMAIL-VERIFY: optional so cache entries written
  // before this field existed read as undefined instead of
  // crashing the reader; the gating middleware treats that as
  // "stale, refetch once" so a deploy does not lock everyone out.
  emailVerified?: boolean;
  /** Required for server-side onboarding enforcement; optional only for
   * compatibility with cache entries written before this projection existed. */
  needsProfileCompletion?: boolean;
}

function l1Get(userId: string): CachedUser | null {
  const hit = L1.get(userId);
  if (!hit) return null;
  if (Date.now() > hit.exp) {
    L1.delete(userId);
    return null;
  }
  // LRU touch: Map preserves insertion order, so re-inserting on read
  // makes the FIFO eviction in l1Set below actually evict the
  // least-recently-USED entry instead of the oldest-INSERTED one. A
  // "hot" user (checked on every request) that happened to be added
  // early previously got evicted before a cold user added after it.
  L1.delete(userId);
  L1.set(userId, hit);
  return hit.user;
}

function l1Set(user: CachedUser): void {
  L1.set(user.id, { user, exp: Date.now() + L1_TTL_MS });
  if (L1.size > L1_MAX_ENTRIES) {
    const first = L1.keys().next().value;
    if (first) L1.delete(first);
  }
}

function l1Del(userId: string): void {
  L1.delete(userId);
}

// Cross-worker L1 invalidation
//
// Under PM2 cluster mode (ecosystem.config.js: exec_mode='cluster',
// instances=2), each worker has its OWN in-process L1 Map. A plain
// userCache.invalidate(userId) on the worker that handled the request
// clears that worker's L1 only — every OTHER worker keeps serving the
// stale user (including a still-true isActive) until L1_TTL_MS elapses.
// For an isActive change (admin ban / self-deactivate) that 30-second
// window is a real auth bypass: auth.middleware.ts trusts
// userCache.peek() before it ever re-reads the DB.
//
// Redis pub/sub closes it: invalidate() publishes the userId, every
// worker's subscriber receives it and drops just that one L1 entry.
// Same redis.duplicate() pattern as notificationStream.ts.
//
// Why EAGER init from server.ts (not lazy-on-first-use like
// notificationStream): a worker that has not yet handled any request
// that touches userCache has not yet put anything in L1 — but a
// worker that HAS, and is not yet subscribed, would miss an
// invalidation published while the admin's request went to another
// worker. Subscribing at boot on every worker closes that window
// unconditionally.

let subscriber: Redis | null = null;
let subscriberReady: Promise<void> | null = null;

/**
 * Eagerly subscribes this worker to the cross-worker invalidation
 * channel. Must be called at boot on every worker BEFORE the first
 * request is served (server.ts bootstrap). Idempotent: a second call
 * is a no-op. Never throws — a Redis failure here must not prevent
 * the server from starting; the 30s L1 TTL bounds eventual staleness.
 */
export function initUserCacheInvalidationSubscriber(): void {
  if (subscriberReady) return;
  subscriberReady = (async () => {
    try {
      subscriber = redis.duplicate();
      subscriber.on('error', err => {
        logger.warn('userCache invalidation subscriber error', { err });
      });
      if (subscriber.status === 'wait') {
        await subscriber.connect();
      }
      await subscriber.subscribe(INVALIDATION_CHANNEL);
      subscriber.on('message', (channel, message) => {
        if (channel !== INVALIDATION_CHANNEL) return;
        if (message) {
          l1Del(message);
          // Invalidation may have been issued by ANOTHER worker: any fetch
          // in flight on this worker started before it and is now stale.
          bumpGen(message);
          inflightMap.delete(message);
        }
      });
      logger.info('userCache invalidation subscriber ready');
    } catch (err) {
      logger.warn(
        'userCache invalidation subscriber unavailable — L1 will only be cleared on the worker handling the invalidation',
        { err }
      );
      subscriber = null;
    }
  })();
}

/** Called from server.ts's graceful-shutdown / uncaughtException cleanup. */
export function stopUserCacheInvalidationSubscriber(): void {
  const s = subscriber;
  subscriber = null;
  subscriberReady = null;
  if (s) {
    try {
      void s.quit();
    } catch {
      /* ignore */
    }
  }
}

export const userCache = {
  peek: (userId: string): CachedUser | null => l1Get(userId),

  get: async (userId: string): Promise<CachedUser | null> => {
    const local = l1Get(userId);
    if (local) {
      cacheMetrics.record('users:snapshot', 'hit');
      return local;
    }
    try {
      const cached = await redis.get(getUserCacheKey(userId));
      if (!cached) {
        cacheMetrics.record('users:snapshot', 'miss');
        return null;
      }
      const user = JSON.parse(cached) as CachedUser;
      l1Set(user);
      cacheMetrics.record('users:snapshot', 'hit');
      return user;
    } catch (err) {
      cacheMetrics.record('users:snapshot', 'bypass');
      // Redis is a cache, not the source of truth — a miss here falls
      // through to getOrFetch's DB read. Logged (not silent) so a
      // persistent Redis outage is visible; on a healthy cache this
      // line never fires.
      logger.warn('userCache.get failed', { userId, err });
      return null;
    }
  },

  set: async (user: CachedUser): Promise<void> => {
    l1Set(user);
    try {
      await redis.setex(
        getUserCacheKey(user.id),
        ttlWithJitter(BASE_TTL, JITTER),
        JSON.stringify(user)
      );
    } catch (err) {
      logger.warn('userCache.set failed', { userId: user.id, err });
    }
  },

  invalidate: async (userId: string): Promise<void> => {
    bumpGen(userId);
    inflightMap.delete(userId); // new callers must not join a stale fetch
    l1Del(userId);
    // Delete the auth projection before publishing. Other workers clear only
    // their L1 entry when they receive this message; publishing first would let
    // a racing worker repopulate its L1 from the not-yet-deleted Redis value.
    const [authDelete, profileGeneration] = await Promise.allSettled([
      redis.del(getUserCacheKey(userId)),
      // The profile response has its own canonical per-user generation. Run it
      // alongside the auth delete so one failure cannot skip the other.
      invalidateCachedUserProfile(userId),
    ]);

    // Publish only after the delete attempt has settled, preserving the
    // original cross-worker ordering. Even if DEL fails, publication still
    // clears remote L1 entries and the error remains visible in logs.
    const publish = await Promise.allSettled([redis.publish(INVALIDATION_CHANNEL, userId)]);

    for (const result of [authDelete, profileGeneration, ...publish]) {
      if (result.status === 'rejected') {
        logger.warn('userCache.invalidate failed', { userId, err: result.reason });
      }
    }
  },

  getOrFetch: async (userId: string): Promise<CachedUser | null> => {
    const cached = await userCache.get(userId);
    if (cached) return cached;

    const existing = inflightMap.get(userId);
    if (existing) return existing;

    let fetchPromise: Promise<CachedUser | null> | undefined;
    // eslint-disable-next-line prefer-const -- referenced inside the IIFE below, assigned once after it starts
    fetchPromise = (async () => {
      // Yield once so `fetchPromise` is assigned and registered in
      // inflightMap before any code path (incl. a synchronous throw)
      // reaches the finally block below.
      await Promise.resolve();
      try {
        // At most one re-read if an invalidation lands mid-flight.
        for (let attempt = 0; attempt < 2; attempt += 1) {
          const genBefore = currentGen(userId);
          const user = await withTimeout(
            prisma.user.findUnique({
              where: { id: userId },
              select: { id: true, role: true, isActive: true, emailVerified: true, needsProfileCompletion: true },
            }),
            DB_USER_FETCH_TIMEOUT_MS,
            'userCache user fetch'
          );
          if (!user) return null;

          const cachedUser: CachedUser = {
            id: user.id,
            role: user.role as string,
            isActive: user.isActive,
            emailVerified: user.emailVerified,
            needsProfileCompletion: user.needsProfileCompletion,
          };

          if (currentGen(userId) === genBefore) {
            await userCache.set(cachedUser);
            return cachedUser;
          }
          // Invalidated while reading: the snapshot may predate the change.
          if (attempt === 1) return cachedUser; // serve, but do NOT cache
        }
        return null;
      } catch (err) {
        logger.error('Failed to fetch user for cache', { userId, err });
        return null;
      } finally {
        // Only remove our own entry — invalidate() may have replaced it.
        if (inflightMap.get(userId) === fetchPromise) inflightMap.delete(userId);
      }
    })();

    inflightMap.set(userId, fetchPromise);
    return fetchPromise;
  },
};

/** Test-only: clear in-process L1 + generation + inflight state so tests don't leak across cases. */
export function clearUserCacheL1ForTests(): void {
  L1.clear();
  GEN.clear();
  inflightMap.clear();
  genCounter = 0;
}
