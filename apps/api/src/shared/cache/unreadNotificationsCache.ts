import { cacheRedis as redis } from '../../config/redis';
import { logger } from '../observability/logger';
import type Redis from 'ioredis';
import { ttlWithJitter } from './ttlJitter';
import { cachePolicy } from './cachePolicy';
import { cacheMetrics } from './cacheMetrics';

const UNREAD_COUNT_CACHE_PREFIX = 'unread_notifications_count:';
const UNREAD_COUNT_POLICY = cachePolicy('messages').server;
const BASE_TTL = UNREAD_COUNT_POLICY.unreadCountTtlSec;
const JITTER = UNREAD_COUNT_POLICY.unreadCountTtlJitterSec;
const L1_TTL_MS = UNREAD_COUNT_POLICY.unreadCountL1TtlMs;
const L1_MAX_ENTRIES = UNREAD_COUNT_POLICY.unreadCountL1MaxEntries;
const INVALIDATION_CHANNEL = 'unread_notifications_count:invalidate';
const GENERATION_TTL_SECONDS = Math.max(86_400, BASE_TTL * 2);

const L1 = new Map<string, { count: number; exp: number; epoch: number }>();
const localEpochs = new Map<string, number>();

const getCacheKey = (userId: string): string => `${UNREAD_COUNT_CACHE_PREFIX}${userId}`;
const getGenerationKey = (userId: string): string =>
  `${UNREAD_COUNT_CACHE_PREFIX}generation:${userId}`;
export const getUnreadNotificationsCacheKey = getCacheKey;

const READ_CACHE_SCRIPT = `
local generation = redis.call('GET', KEYS[2]) or '0'
local cached = redis.call('GET', KEYS[1])
if not cached then return {generation, false} end
local separator = string.find(cached, ':', 1, true)
if not separator then return {generation, false} end
local cachedGeneration = string.sub(cached, 1, separator - 1)
if cachedGeneration ~= generation then return {generation, false} end
return {generation, string.sub(cached, separator + 1)}
`;

const WRITE_IF_GENERATION_SCRIPT = `
local generation = redis.call('GET', KEYS[2]) or '0'
if generation ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[1], ARGV[3], 'EX', ARGV[2])
return 1
`;

const INVALIDATE_SCRIPT = `
local generation = redis.call('INCR', KEYS[2])
redis.call('EXPIRE', KEYS[2], ARGV[1])
redis.call('DEL', KEYS[1])
return generation
`;

function localEpoch(userId: string): number {
  return localEpochs.get(userId) ?? 0;
}

function bumpLocalEpoch(userId: string): number {
  const next = localEpoch(userId) + 1;
  localEpochs.set(userId, next);
  return next;
}

function l1Get(userId: string): number | null {
  const hit = L1.get(userId);
  if (!hit) return null;
  if (Date.now() > hit.exp || hit.epoch !== localEpoch(userId)) {
    L1.delete(userId);
    return null;
  }
  L1.delete(userId);
  L1.set(userId, hit);
  return hit.count;
}

function l1Set(userId: string, count: number, expectedEpoch: number): void {
  if (expectedEpoch !== localEpoch(userId)) return;
  L1.set(userId, { count, exp: Date.now() + L1_TTL_MS, epoch: expectedEpoch });
  if (L1.size > L1_MAX_ENTRIES) {
    const first = L1.keys().next().value;
    if (first) L1.delete(first);
  }
}

function l1Del(userId: string): void {
  L1.delete(userId);
}

let subscriber: Redis | null = null;
let subscriberReady: Promise<void> | null = null;

export function initUnreadNotificationsCacheInvalidationSubscriber(): void {
  if (subscriberReady) return;
  subscriberReady = (async () => {
    try {
      subscriber = redis.duplicate();
      subscriber.on('error', err =>
        logger.warn('unreadNotificationsCache invalidation subscriber error', { err })
      );
      if (subscriber.status === 'wait') await subscriber.connect();
      subscriber.on('message', (channel, message) => {
        if (channel !== INVALIDATION_CHANNEL || !message) return;
        try {
          const parsed = JSON.parse(message) as { userId?: string };
          if (parsed.userId) {
            bumpLocalEpoch(parsed.userId);
            l1Del(parsed.userId);
            return;
          }
        } catch {
          // Backward compatibility with a raw userId published by older instances.
        }
        bumpLocalEpoch(message);
        l1Del(message);
      });
      await subscriber.subscribe(INVALIDATION_CHANNEL);
      logger.info('unreadNotificationsCache invalidation subscriber ready');
    } catch (err) {
      logger.warn(
        'unreadNotificationsCache invalidation subscriber unavailable — L1 entries remain locally scoped',
        { err }
      );
      subscriber = null;
      subscriberReady = null;
    }
  })();
}

async function ensureInvalidationSubscriber(): Promise<boolean> {
  if (!subscriber || !subscriberReady) initUnreadNotificationsCacheInvalidationSubscriber();
  const ready = subscriberReady;
  if (!ready) return false;
  await ready;
  return Boolean(subscriber && subscriber.status === 'ready');
}

export function stopUnreadNotificationsCacheInvalidationSubscriber(): void {
  const current = subscriber;
  subscriber = null;
  subscriberReady = null;
  if (current) {
    try {
      void current.quit();
    } catch {
      /* ignore */
    }
  }
}

export const unreadNotificationsCache = {
  /** Returns the shared fencing generation, or null when Redis is unavailable. */
  getGeneration: async (userId: string): Promise<string | null> => {
    try {
      return (await redis.get(getGenerationKey(userId))) ?? '0';
    } catch (err) {
      cacheMetrics.record('notifications:unread', 'bypass');
      logger.warn('unreadNotificationsCache.getGeneration failed', { userId, err });
      return null;
    }
  },

  /** Local fallback generation for single-flight requests while Redis is down. */
  getLocalGeneration: (userId: string): number => localEpoch(userId),

  get: async (userId: string): Promise<number | null> => {
    const local = l1Get(userId);
    if (local !== null) {
      cacheMetrics.record('notifications:unread', 'hit');
      return local;
    }
    const epochAtRead = localEpoch(userId);
    try {
      const result = (await redis.eval(
        READ_CACHE_SCRIPT,
        2,
        getCacheKey(userId),
        getGenerationKey(userId)
      )) as [string, string | null | false];
      // An invalidation can arrive while the Redis script is in flight.
      // Never return (or seed L1 with) a value from the pre-invalidation epoch.
      if (epochAtRead !== localEpoch(userId)) {
        cacheMetrics.record('notifications:unread', 'miss');
        return null;
      }
      const value = result?.[1];
      if (value === null || value === false || value === undefined) {
        cacheMetrics.record('notifications:unread', 'miss');
        return null;
      }
      const parsed = Number(value);
      if (!Number.isFinite(parsed) || parsed < 0) {
        cacheMetrics.record('notifications:unread', 'miss');
        return null;
      }
      l1Set(userId, parsed, epochAtRead);
      cacheMetrics.record('notifications:unread', 'hit');
      return parsed;
    } catch (err) {
      cacheMetrics.record('notifications:unread', 'bypass');
      logger.warn('unreadNotificationsCache.get failed', { userId, err });
      return null;
    }
  },

  /** Write only while the DB count still belongs to the generation it read. */
  set: async (
    userId: string,
    count: number,
    expectedGeneration?: string | null,
    expectedLocalGeneration?: number
  ): Promise<boolean> => {
    const generation =
      expectedGeneration === undefined
        ? await unreadNotificationsCache.getGeneration(userId)
        : expectedGeneration;
    if (generation === null || !Number.isFinite(count) || count < 0) return false;
    // Preserve the epoch captured before the database COUNT. Capturing a new
    // epoch here would let a delayed pre-invalidation COUNT seed L1 after the
    // invalidation already bumped the local generation.
    const epochAtWrite = expectedLocalGeneration ?? localEpoch(userId);
    if (epochAtWrite !== localEpoch(userId)) return false;
    try {
      const result = await redis.eval(
        WRITE_IF_GENERATION_SCRIPT,
        2,
        getCacheKey(userId),
        getGenerationKey(userId),
        generation,
        ttlWithJitter(BASE_TTL, JITTER),
        `${generation}:${Math.trunc(count)}`
      );
      const stored = Number(result) === 1;
      if (stored) l1Set(userId, Math.trunc(count), epochAtWrite);
      return stored;
    } catch (err) {
      logger.warn('unreadNotificationsCache.set failed', { userId, err });
      return false;
    }
  },

  invalidate: async (userId: string, options: { strict?: boolean } = {}): Promise<void> => {
    bumpLocalEpoch(userId);
    l1Del(userId);
    let failure: unknown;
    try {
      if (options.strict && !(await ensureInvalidationSubscriber())) {
        throw new Error('unread notification cache invalidation has no active Redis subscriber');
      }
      await redis.eval(
        INVALIDATE_SCRIPT,
        2,
        getCacheKey(userId),
        getGenerationKey(userId),
        GENERATION_TTL_SECONDS
      );
    } catch (err) {
      failure = err;
    }
    try {
      const subscribers = await redis.publish(INVALIDATION_CHANNEL, JSON.stringify({ userId }));
      if (options.strict && subscribers < 1) {
        failure ??= new Error(
          'unread notification cache invalidation reached no Redis subscribers'
        );
      }
    } catch (err) {
      failure ??= err;
    }
    if (failure) {
      logger.warn('unreadNotificationsCache.invalidate failed', { userId, err: failure });
      if (options.strict) throw failure;
    }
  },
};

/** Test-only: clear in-process L1 and fencing state between cases. */
export function clearUnreadNotificationsCacheL1ForTests(): void {
  L1.clear();
  localEpochs.clear();
}
