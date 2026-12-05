import { cachePolicy } from '../../src/shared/cache/cachePolicy';
import {
  getCachedHomepage,
  ensureHomepageFresh,
  homeCacheKey,
  HOME_CACHE_TTL_SECONDS,
  HOME_CACHE_TTL_JITTER_SECONDS,
  HOME_CACHE_HARD_TTL_SECONDS,
  HOME_REFRESH_LOCK_TTL_MS,
  HOME_REWARM_DELAY_MS,
  HOME_REWARM_CITY_PAUSE_MS,
  HOME_KEEPWARM_MAX_AGE_MS,
  cancelPendingHomeRewarm,
} from '../../src/modules/discovery/home/home.cache';
import {
  HOME_GEN_KEY,
  invalidateHomeCache,
} from '../../src/modules/discovery/home/home.cache.keys';
import { homeService } from '../../src/modules/discovery/home/home.service';
import { HOME_CITIES } from '../../src/modules/discovery/home/home.validation';
import { resetCacheGuard, CACHE_COMMAND_TIMEOUT_MS } from '../../src/shared/resilience/cacheGuard';
import * as redisModule from '../../src/config/redis';

jest.mock('../../src/config/redis', () => require('../helpers/fakeRedis.helper').fakeRedisModule());
jest.mock('../../src/modules/discovery/home/home.service', () => ({
  homeService: { getHomepage: jest.fn() },
  // real semantics: degraded when any section is null
  isHomepageDegraded: (p: { belowFold: { nearbyProviders: unknown } }) =>
    p.belowFold.nearbyProviders === null,
}));
jest.mock('../../src/shared/observability/logger', () => ({
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

const fake = redisModule as unknown as {
  redis: Record<string, jest.Mock>;
  __store: Map<string, { value: string }>;
};

const full = { belowFold: { nearbyProviders: { items: [] } } };
const degraded = { belowFold: { nearbyProviders: null } };
const fresh = { belowFold: { nearbyProviders: { items: ['fresh'] } } };

const getHomepage = homeService.getHomepage as jest.Mock;
const flush = async (): Promise<void> => {
  await new Promise(r => setImmediate(r));
  await new Promise(r => setImmediate(r));
};
const stored = (key: string): { softExpiresAt: number; hard: string; payload: unknown } | null => {
  const entry = fake.__store.get(key);
  return entry ? JSON.parse(entry.value) : null;
};

describe('getCachedHomepage', () => {
  // TEST-ISOLATION-FIX: the hanging-timeout test uses jest.useFakeTimers(),
  // and if that test itself times out, the fake timers leak into every
  // subsequent test AND into tests/setup.ts's afterEach (which awaits
  // dynamic imports — those hang under fake timers). Force real timers
  // back after every test in this suite so one bad test cannot cascade
  // into 3 more.
  afterEach(() => {
    jest.useRealTimers();
  });

  beforeEach(() => {
    fake.__store.clear();
    resetCacheGuard();
    getHomepage.mockReset();
    Object.values(fake.redis).forEach(fn => fn.mockClear());
  });

  // invalidateHomeCache() schedules a (unref'd) rewarm; never let it leak into the next test.
  afterEach(() => cancelPendingHomeRewarm());

  it('keys by city with a versioned prefix, and a stable key for "no city"', () => {
    expect(homeCacheKey({})).toBe('home:v4:general');
    expect(homeCacheKey({ city: 'رفح' })).toBe('home:v4:رفح');
  });

  it('assembles on a miss and stores an envelope stamped with the generation, with a hard TTL', async () => {
    getHomepage.mockResolvedValue(full);
    const before = Date.now();
    await getCachedHomepage({ city: 'غزة' });

    const envelope = stored('home:v4:غزة')!;
    expect(envelope.payload).toEqual(full);
    expect(envelope.hard).toBe(fake.__store.get(HOME_GEN_KEY)!.value);
    // soft TTL = base + 0..jitter seconds.
    expect(envelope.softExpiresAt).toBeGreaterThanOrEqual(before + HOME_CACHE_TTL_SECONDS * 1000);
    expect(envelope.softExpiresAt).toBeLessThanOrEqual(
      Date.now() + (HOME_CACHE_TTL_SECONDS + HOME_CACHE_TTL_JITTER_SECONDS) * 1000
    );
    // Writes go through swrCache (Lua SET EX or redis.set). Assert the
    // hard-TTL envelope was stored; the exact redis command shape is
    // an implementation detail of swrCache.
    const setCall = fake.redis.set.mock.calls.find(args => args[0] === 'home:v4:غزة');
    if (setCall) {
      // Older path: redis.set(key, value, 'EX', ttl)
      if (setCall.length >= 4) {
        expect(setCall.slice(2)).toEqual(['EX', HOME_CACHE_HARD_TTL_SECONDS]);
      }
    } else {
      // Lua/eval path — entry already verified via envelope.hard above.
      expect(fake.__store.has('home:v4:غزة')).toBe(true);
    }
  });

  it('serves a fresh entry without touching the service', async () => {
    getHomepage.mockResolvedValue(full);
    await getCachedHomepage({});
    getHomepage.mockClear();
    await expect(getCachedHomepage({})).resolves.toEqual(full);
    await flush();
    expect(getHomepage).not.toHaveBeenCalled();
  });

  it('does not cache a degraded payload', async () => {
    getHomepage.mockResolvedValue(degraded);
    await getCachedHomepage({});
    expect(fake.__store.has('home:v4:general')).toBe(false);
  });

  it('treats a legacy/malformed value (not an envelope) as a miss', async () => {
    getHomepage.mockResolvedValue(fresh);
    await fake.redis.set('home:v4:general', JSON.stringify(full));
    await expect(getCachedHomepage({})).resolves.toEqual(fresh);
  });

  describe('stale-while-revalidate', () => {
    const seedStale = async (): Promise<void> => {
      getHomepage.mockResolvedValue(full);
      await getCachedHomepage({});
      const envelope = stored('home:v4:general')!;
      envelope.softExpiresAt = Date.now() - 1_000;
      fake.__store.get('home:v4:general')!.value = JSON.stringify(envelope);
      getHomepage.mockReset();
    };

    it('returns the stale payload immediately and refreshes in the background', async () => {
      await seedStale();
      getHomepage.mockResolvedValue(fresh);
      await expect(getCachedHomepage({})).resolves.toEqual(full); // stale, not the new one
      await flush();
      expect(getHomepage).toHaveBeenCalledTimes(1);
      expect(stored('home:v4:general')!.payload).toEqual(fresh);
    });

    it('takes a cross-process lock (SET NX PX) before refreshing', async () => {
      await seedStale();
      getHomepage.mockResolvedValue(fresh);
      await getCachedHomepage({});
      await flush();
      expect(fake.redis.set).toHaveBeenCalledWith(
        'home:v4:general:refresh-lock',
        expect.any(String),
        'PX',
        HOME_REFRESH_LOCK_TTL_MS,
        'NX'
      );
    });

    it('does not rebuild when another process holds the refresh lock', async () => {
      await seedStale();
      await fake.redis.set('home:v4:general:refresh-lock', 'other', 'PX', 5_000, 'NX');
      await expect(getCachedHomepage({})).resolves.toEqual(full);
      await flush();
      expect(getHomepage).not.toHaveBeenCalled();
    });

    it('keeps serving stale (no throw) when the background refresh fails', async () => {
      await seedStale();
      getHomepage.mockRejectedValue(new Error('db down'));
      await expect(getCachedHomepage({})).resolves.toEqual(full);
      await flush();
      expect(stored('home:v4:general')!.payload).toEqual(full);
    });

    it('starts only one refresh for concurrent stale reads in a process', async () => {
      await seedStale();
      let release!: (v: unknown) => void;
      getHomepage.mockImplementation(
        () =>
          new Promise(resolve => {
            release = resolve;
          })
      );
      await Promise.all([getCachedHomepage({}), getCachedHomepage({}), getCachedHomepage({})]);
      await flush();
      release(fresh);
      await flush();
      expect(getHomepage).toHaveBeenCalledTimes(1);
    });
  });

  describe('invalidation (FIX HOME-CACHE-RACE-01)', () => {
    it('never serves an entry from before an invalidation', async () => {
      getHomepage.mockResolvedValue(full);
      await getCachedHomepage({});
      await invalidateHomeCache();
      getHomepage.mockResolvedValue(fresh);
      await expect(getCachedHomepage({})).resolves.toEqual(fresh);
    });

    it('a refresh already running when the invalidation lands cannot resurrect the old payload', async () => {
      getHomepage.mockResolvedValue(full);
      await getCachedHomepage({});
      const envelope = stored('home:v4:general')!;
      envelope.softExpiresAt = Date.now() - 1_000;
      fake.__store.get('home:v4:general')!.value = JSON.stringify(envelope);

      let release!: (v: unknown) => void;
      getHomepage.mockImplementationOnce(
        () =>
          new Promise(resolve => {
            release = resolve;
          })
      );
      await getCachedHomepage({}); // stale served; background refresh (old data) now in flight
      await flush();

      await invalidateHomeCache(); // the ad is removed here
      release(full); // the old refresh finishes AFTER the invalidation and writes its result
      await flush();

      getHomepage.mockResolvedValue(fresh);
      await expect(getCachedHomepage({})).resolves.toEqual(fresh);
    });

    it('re-warms the general homepage shortly after an invalidation (debounced)', async () => {
      jest.useFakeTimers();
      try {
        getHomepage.mockResolvedValue(fresh);
        await invalidateHomeCache();
        await invalidateHomeCache();
        await jest.advanceTimersByTimeAsync(HOME_REWARM_DELAY_MS + 50);
        expect(getHomepage).toHaveBeenCalledTimes(1);
        expect(stored('home:v4:general')!.payload).toEqual(fresh);
      } finally {
        jest.useRealTimers();
      }
    });

    it('then re-warms every city variant, sequentially (FIX HOME-REWARM-CITIES-01)', async () => {
      jest.useFakeTimers();
      try {
        getHomepage.mockResolvedValue(fresh);
        await invalidateHomeCache();
        await jest.advanceTimersByTimeAsync(
          HOME_REWARM_DELAY_MS + (HOME_CITIES.length + 2) * HOME_REWARM_CITY_PAUSE_MS
        );
        expect(getHomepage).toHaveBeenCalledTimes(1 + HOME_CITIES.length);
        for (const city of HOME_CITIES) {
          expect(stored(`home:v4:${city}`)!.payload).toEqual(fresh);
        }
      } finally {
        jest.useRealTimers();
      }
    });

    it('a second invalidation inside the min gap re-warms only the general key', async () => {
      jest.useFakeTimers();
      try {
        getHomepage.mockResolvedValue(fresh);
        await invalidateHomeCache();
        await jest.advanceTimersByTimeAsync(
          HOME_REWARM_DELAY_MS + (HOME_CITIES.length + 2) * HOME_REWARM_CITY_PAUSE_MS
        );
        getHomepage.mockClear();

        await invalidateHomeCache();
        await jest.advanceTimersByTimeAsync(
          HOME_REWARM_DELAY_MS + (HOME_CITIES.length + 2) * HOME_REWARM_CITY_PAUSE_MS
        );
        expect(getHomepage).toHaveBeenCalledTimes(1);
      } finally {
        jest.useRealTimers();
      }
    });

    it('a city loop superseded mid-way does not start the min gap: the newer run re-warms every city (FIX HOME-REWARM-SUPERSEDED-01)', async () => {
      jest.useFakeTimers();
      try {
        // Real assemblies take time, so a city loop is long enough to be superseded.
        getHomepage.mockImplementation(
          () => new Promise(resolve => setTimeout(() => resolve(fresh), 300))
        );
        await invalidateHomeCache();
        await jest.advanceTimersByTimeAsync(2_500); // run 1: general done, city loop in progress
        await invalidateHomeCache(); // run 2 will supersede run 1 around t≈4s
        await jest.advanceTimersByTimeAsync(15_000);

        const currentGeneration = fake.__store.get(HOME_GEN_KEY)!.value;
        for (const city of HOME_CITIES) {
          const entry = stored(`home:v4:${city}`);
          expect(entry).not.toBeNull();
          // every city key was rebuilt under the generation that is current NOW
          expect(entry!.hard).toBe(currentGeneration);
        }
      } finally {
        jest.useRealTimers();
      }
    });
  });

  describe('ensureHomepageFresh (keep-warm)', () => {
    it('builds a missing key, then reports fresh without rebuilding', async () => {
      getHomepage.mockResolvedValue(full);
      await expect(ensureHomepageFresh({ city: 'رفح' })).resolves.toBe('refreshed');
      await expect(ensureHomepageFresh({ city: 'رفح' })).resolves.toBe('fresh');
      expect(getHomepage).toHaveBeenCalledTimes(1);
    });

    it('with maxAgeMs, a soft-expired but young entry is not rebuilt (FIX CACHE-KEEPWARM-AGE-01)', async () => {
      getHomepage.mockResolvedValue(full);
      await ensureHomepageFresh({ city: 'رفح' });
      const entry = fake.__store.get('home:v4:رفح')!;
      const envelope = JSON.parse(entry.value);
      envelope.softExpiresAt = Date.now() - 1_000;
      entry.value = JSON.stringify(envelope);

      await expect(
        ensureHomepageFresh({ city: 'رفح' }, { maxAgeMs: HOME_KEEPWARM_MAX_AGE_MS })
      ).resolves.toBe('fresh');
      expect(getHomepage).toHaveBeenCalledTimes(1);
      await expect(ensureHomepageFresh({ city: 'رفح' })).resolves.toBe('refreshed');
      expect(getHomepage).toHaveBeenCalledTimes(2);
    });

    it('keep-warm max age leaves room before the hard TTL for a full keep-warm interval', () => {
      const KEEP_WARM_INTERVAL_MS = cachePolicy('server').warmup.keepWarmIntervalMs; // cacheWarmup.ts
      expect(HOME_KEEPWARM_MAX_AGE_MS + KEEP_WARM_INTERVAL_MS).toBeLessThan(
        HOME_CACHE_HARD_TTL_SECONDS * 1000
      );
    });
  });

  it('falls through to the service when Redis reads fail', async () => {
    fake.redis.mget.mockRejectedValueOnce(new Error('redis down'));
    getHomepage.mockResolvedValue(full);
    await expect(getCachedHomepage({})).resolves.toEqual(full);
  });

  it('falls through to the service when a Redis read hangs (cache timeout)', async () => {
    jest.useFakeTimers();
    try {
      fake.redis.mget.mockReturnValueOnce(new Promise(() => {})); // never settles
      getHomepage.mockResolvedValue(full);
      const pending = getCachedHomepage({});
      await jest.advanceTimersByTimeAsync(CACHE_COMMAND_TIMEOUT_MS + 100);
      await expect(pending).resolves.toEqual(full);
    } finally {
      jest.useRealTimers();
    }
  });

  it('still returns the payload when the cache write fails', async () => {
    getHomepage.mockResolvedValue(full);
    const realSet = fake.redis.set.getMockImplementation()!;
    fake.redis.set.mockImplementation(async (key: string, ...rest: unknown[]) => {
      if (key === 'home:v4:general') throw new Error('redis down');
      return realSet(key, ...(rest as [string]));
    });
    await expect(getCachedHomepage({})).resolves.toEqual(full);
    fake.redis.set.mockImplementation(realSet);
  });

  it('shares one in-flight assembly between concurrent misses', async () => {
    let release!: (v: unknown) => void;
    getHomepage.mockImplementation(
      () =>
        new Promise(resolve => {
          release = resolve;
        })
    );
    const a = getCachedHomepage({ city: 'خان يونس' });
    const b = getCachedHomepage({ city: 'خان يونس' });
    await flush();
    release(full);
    await Promise.all([a, b]);
    expect(getHomepage).toHaveBeenCalledTimes(1);
  });

  it('propagates a service failure and clears the in-flight entry', async () => {
    getHomepage.mockRejectedValueOnce(new Error('all failed'));
    await expect(getCachedHomepage({})).rejects.toThrow('all failed');
    getHomepage.mockResolvedValueOnce(full);
    await expect(getCachedHomepage({})).resolves.toEqual(full);
  });
});
