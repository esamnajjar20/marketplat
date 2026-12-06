import { cacheRedis as redis } from '../../config/redis';
import { logger } from '../observability/logger';
import { ttlWithJitter } from './ttlJitter';

/**
 * BOOTSTRAP-CACHE-01: short-lived Redis cache for the assembled
 * /users/me/bootstrap payload (and the ?bootstrap=1 variant inlined into
 * /auth/refresh).
 *
 * Why: getBootstrap fans out to ~15-20 uncached Prisma queries and runs
 * on EVERY page load (via the refresh chain), so it dominates the
 * signed-in cold-start cost. A 30s (+jitter) cache turns repeat page
 * loads within the window into one Redis GET.
 *
 * Correctness model: TTL is the backstop; freshness comes from explicit
 * invalidation on the mutations that feed the payload:
 *  - notifications create/read/update/delete → notificationLifecycle's
 *    invalidateRecipients (already the central unread-count hook)
 *  - new message / message read → conversations.service
 *  - favorite added/removed → favorites.service
 * Seller profile, store, ad stats and provider changes ride the TTL —
 * they change rarely and a ≤30s stale badge there is acceptable. If a
 * future mutation must be reflected instantly, invalidate here too.
 *
 * Everything is soft: a Redis failure never fails the request, it just
 * falls through to the uncached path.
 */
const KEY_PREFIX = 'bootstrap:v1:';
const BASE_TTL_SEC = 30;
const JITTER_SEC = 15;

const key = (userId: string): string => `${KEY_PREFIX}${userId}`;

export const bootstrapCache = {
  get: async <T>(userId: string): Promise<T | null> => {
    try {
      const raw = await redis.get(key(userId));
      return raw ? (JSON.parse(raw) as T) : null;
    } catch (err) {
      logger.warn('bootstrapCache.get failed — falling through to uncached path', {
        userId,
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  },

  set: async (userId: string, payload: unknown): Promise<void> => {
    try {
      await redis.setex(key(userId), ttlWithJitter(BASE_TTL_SEC, JITTER_SEC), JSON.stringify(payload));
    } catch (err) {
      logger.warn('bootstrapCache.set failed', {
        userId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },

  invalidate: async (userId: string): Promise<void> => {
    try {
      await redis.del(key(userId));
    } catch (err) {
      logger.warn('bootstrapCache.invalidate failed', {
        userId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },

  invalidateMany: async (userIds: readonly string[]): Promise<void> => {
    const unique = Array.from(new Set(userIds.filter((id) => typeof id === 'string' && id.length > 0)));
    if (unique.length === 0) return;
    try {
      await redis.del(...unique.map((id) => key(id)));
    } catch (err) {
      logger.warn('bootstrapCache.invalidateMany failed', {
        batchSize: unique.length,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },
};
