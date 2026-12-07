import { cacheRedis as redis } from '../../config/redis';
import { logger } from '../observability/logger';
import { ttlWithJitter } from './ttlJitter';
import { canonicalCacheKey } from './cacheKey';

/**
 * PERSONAL-LIST-CACHE-01: generation-stamped Redis cache for hot PER-USER
 * GET endpoints (conversations inbox, notifications inbox, own-ad stats).
 *
 * Why: these endpoints are CACHE.NONE at the HTTP layer and each hit runs
 * a filtered/joined Prisma query on every page open. They are per-user and
 * private, so they can never live in the public edge cache — but a short
 * server-side Redis cache keyed by userId is safe and turns repeat opens
 * within a few seconds into one Redis GET.
 *
 * Correctness model: explicit invalidation on the mutations that change
 * the list (message sent/read, notification created/read/deleted); the
 * short TTL is only the backstop. A per-user GENERATION token is embedded
 * in every data key: invalidate() bumps it, so a write that was in flight
 * during invalidation lands under the old generation and is never read
 * again (no Lua needed — the stale key just expires with its TTL).
 *
 * Everything is soft: a Redis failure never fails the request, it falls
 * through to the uncached repository path.
 */

const GEN_KEY_PREFIX = 'plist:gen:v1:';
const GEN_KEY_TTL_SEC = 86_400;

interface PersonalListCacheOptions {
  /** Short namespace, becomes part of every key. */
  namespace: string;
  baseTtlSec: number;
  jitterSec: number;
}

export interface PersonalListCache {
  get<T>(userId: string, query: unknown): Promise<T | null>;
  set(userId: string, query: unknown, payload: unknown): Promise<void>;
  invalidate(userId: string): Promise<void>;
  invalidateMany(userIds: readonly string[]): Promise<void>;
}

export function createPersonalListCache(options: PersonalListCacheOptions): PersonalListCache {
  const genKey = (userId: string): string => `${GEN_KEY_PREFIX}${options.namespace}:${userId}`;
  const dataKey = (userId: string, generation: string, query: unknown): string =>
    canonicalCacheKey(`plist-${options.namespace}`, 'personal', { u: userId, g: generation, q: query ?? null });

  return {
    get: async <T>(userId: string, query: unknown): Promise<T | null> => {
      try {
        const generation = (await redis.get(genKey(userId))) ?? '0';
        const raw = await redis.get(dataKey(userId, generation, query));
        return raw ? (JSON.parse(raw) as T) : null;
      } catch (err) {
        logger.warn('personalListCache.get failed — falling through to uncached path', {
          namespace: options.namespace,
          userId,
          error: err instanceof Error ? err.message : String(err),
        });
        return null;
      }
    },

    set: async (userId: string, query: unknown, payload: unknown): Promise<void> => {
      try {
        const generation = (await redis.get(genKey(userId))) ?? '0';
        await redis.setex(
          dataKey(userId, generation, query),
          ttlWithJitter(options.baseTtlSec, options.jitterSec),
          JSON.stringify(payload)
        );
      } catch (err) {
        logger.warn('personalListCache.set failed', {
          namespace: options.namespace,
          userId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    },

    invalidate: async (userId: string): Promise<void> => {
      try {
        // Bump the generation instead of SCAN+DEL: old data keys become
        // unreadable immediately and expire on their own TTL.
        const client = redis;
        const pipeline = client.pipeline();
        pipeline.incr(genKey(userId));
        pipeline.expire(genKey(userId), GEN_KEY_TTL_SEC);
        await pipeline.exec();
      } catch (err) {
        logger.warn('personalListCache.invalidate failed', {
          namespace: options.namespace,
          userId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    },

    invalidateMany: async (userIds: readonly string[]): Promise<void> => {
      const unique = Array.from(new Set(userIds));
      if (unique.length === 0) return;
      try {
        const pipeline = redis.pipeline();
        for (const userId of unique) {
          pipeline.incr(genKey(userId));
          pipeline.expire(genKey(userId), GEN_KEY_TTL_SEC);
        }
        await pipeline.exec();
      } catch (err) {
        logger.warn('personalListCache.invalidateMany failed', {
          namespace: options.namespace,
          count: unique.length,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    },
  };
}

/** Conversations inbox list: invalidated on message send/read; 10s backstop. */
export const conversationsListCache = createPersonalListCache({
  namespace: 'conversations',
  baseTtlSec: 10,
  jitterSec: 5,
});

/** Notifications inbox list: invalidated centrally in notificationLifecycle; 10s backstop. */
export const notificationsListCache = createPersonalListCache({
  namespace: 'notifications',
  baseTtlSec: 10,
  jitterSec: 5,
});

/**
 * Own-ad dashboard stats (counts + favorites). Rides the TTL only, matching
 * the documented bootstrap model where ad stats are allowed a short staleness
 * window — ad mutations do not invalidate bootstrap either.
 */
export const myAdStatsCache = createPersonalListCache({
  namespace: 'my-ad-stats',
  baseTtlSec: 60,
  jitterSec: 30,
});
