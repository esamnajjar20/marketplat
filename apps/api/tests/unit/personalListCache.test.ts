import {
  createPersonalListCache,
  conversationsListCache,
  notificationsListCache,
  myAdStatsCache,
} from '../../src/shared/cache/personalListCache';
import { cacheRedis as redis } from '../../src/config/redis';

/**
 * PERSONAL-LIST-CACHE-01: covers the failure paths and the generation
 * semantics the module's own try/catch blocks exist for — if get()/set()/
 * invalidate() silently stopped catching Redis errors, or invalidate()
 * stopped making prior writes unreadable, nothing else would have failed.
 *
 * NOTE: jest.restoreAllMocks does not reliably restore in this repo's
 * setup (mocks leak across tests), so spies are created once and cleared
 * with mockReset in beforeEach instead.
 */
describe('personalListCache', () => {
  const cache = createPersonalListCache({ namespace: 'test-ns', baseTtlSec: 10, jitterSec: 5 });
  const userId = 'user-1';
  const query = { page: 1, limit: 20 };

  let getSpy: jest.SpyInstance;
  let setexSpy: jest.SpyInstance;
  let pipelineSpy: jest.SpyInstance;
  let pipeline: { incr: jest.Mock; expire: jest.Mock; exec: jest.Mock };

  beforeEach(() => {
    getSpy = jest.spyOn(redis, 'get');
    setexSpy = jest.spyOn(redis, 'setex');
    pipelineSpy = jest.spyOn(redis, 'pipeline');
    getSpy.mockReset();
    setexSpy.mockReset();
    pipelineSpy.mockReset();
    pipeline = {
      incr: jest.fn().mockReturnThis(),
      expire: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue([]),
    };
    pipelineSpy.mockReturnValue(pipeline as never);
  });

  describe('get', () => {
    it('returns null when nothing is cached', async () => {
      getSpy.mockResolvedValue(null);

      await expect(cache.get(userId, query)).resolves.toBeNull();
    });

    it('returns the parsed payload on a hit', async () => {
      getSpy
        .mockResolvedValueOnce('0') // generation
        .mockResolvedValueOnce(JSON.stringify({ items: [1, 2], total: 2 }));

      await expect(cache.get(userId, query)).resolves.toEqual({ items: [1, 2], total: 2 });
    });

    it('returns null instead of throwing when Redis fails', async () => {
      getSpy.mockRejectedValue(new Error('ECONNREFUSED'));

      await expect(cache.get(userId, query)).resolves.toBeNull();
    });
  });

  describe('set', () => {
    it('writes the payload under the current generation with a TTL', async () => {
      getSpy.mockResolvedValue('7');
      setexSpy.mockResolvedValue('OK');

      await cache.set(userId, query, { items: [] });

      expect(setexSpy).toHaveBeenCalledTimes(1);
      const [key, ttl, body] = setexSpy.mock.calls[0] as [string, number, string];
      expect(key).toContain('"g":"7"');
      expect(ttl).toBeGreaterThanOrEqual(10);
      expect(ttl).toBeLessThan(15);
      expect(JSON.parse(body)).toEqual({ items: [] });
    });

    it('swallows Redis errors', async () => {
      getSpy.mockResolvedValue('0');
      setexSpy.mockRejectedValue(new Error('boom'));

      await expect(cache.set(userId, query, {})).resolves.toBeUndefined();
    });
  });

  describe('invalidate', () => {
    it('bumps the generation so prior writes become unreadable', async () => {
      await cache.invalidate(userId);

      expect(pipeline.incr).toHaveBeenCalledTimes(1);
      expect(pipeline.exec).toHaveBeenCalledTimes(1);
    });

    it('a get after invalidation uses the new generation key and misses', async () => {
      // Simulate: generation was 0 with a cached page, invalidate bumped it
      // to 1, and no key exists under generation 1.
      getSpy
        .mockResolvedValueOnce('1') // generation after bump
        .mockResolvedValueOnce(null); // data key under generation 1

      await expect(cache.get(userId, query)).resolves.toBeNull();
      // Second redis.get call must be the data key under generation 1.
      expect(getSpy.mock.calls[1]?.[0]).toContain('"g":"1"');
    });

    it('swallows Redis errors', async () => {
      pipelineSpy.mockImplementation(() => {
        throw new Error('boom');
      });

      await expect(cache.invalidate(userId)).resolves.toBeUndefined();
    });
  });

  describe('invalidateMany', () => {
    it('invalidates each unique user once', async () => {
      await cache.invalidateMany(['u1', 'u2', 'u1']);

      expect(pipeline.incr).toHaveBeenCalledTimes(2);
    });

    it('is a no-op for an empty list', async () => {
      await cache.invalidateMany([]);

      expect(pipelineSpy).not.toHaveBeenCalled();
    });
  });

  describe('prebuilt instances', () => {
    it('exposes the three endpoint caches', () => {
      expect(conversationsListCache).toBeDefined();
      expect(notificationsListCache).toBeDefined();
      expect(myAdStatsCache).toBeDefined();
    });
  });
});
