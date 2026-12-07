import {
  startCacheKeepWarm,
  warmPublicCaches,
  isKeepWarmIdle,
  markPublicTraffic,
} from '../../src/bootstrap/cacheWarmup';
import * as redisModule from '../../src/config/redis';

jest.mock('../../src/config/redis', () => require('../helpers/fakeRedis.helper').fakeRedisModule());
jest.mock('../../src/modules/discovery/home/home.cache', () => ({
  ensureHomepageFresh: jest.fn().mockResolvedValue('fresh'),
  HOME_KEEPWARM_MAX_AGE_MS: 300_000,
}));
jest.mock('../../src/modules/classifieds/categories/categories.service', () => ({
  categoriesService: { getCategories: jest.fn().mockResolvedValue([]) },
}));
jest.mock('../../src/modules/commerce/product-categories/product-categories.service', () => ({
  productCategoriesService: { getProductCategories: jest.fn().mockResolvedValue([]) },
}));
jest.mock('../../src/modules/services/service-categories/service-categories.service', () => ({
  serviceCategoriesService: { getServiceCategories: jest.fn().mockResolvedValue([]) },
}));
jest.mock('../../src/modules/classifieds/ads/ads.service', () => ({
  adsService: { getAds: jest.fn().mockResolvedValue({ items: [], meta: {} }) },
}));
jest.mock('../../src/modules/commerce/products/products.service', () => ({
  productsService: { getProducts: jest.fn().mockResolvedValue({ items: [], meta: {} }) },
}));
jest.mock('../../src/modules/commerce/stores/stores.service', () => ({
  storesService: { getStores: jest.fn().mockResolvedValue({ stores: [], meta: {} }) },
}));
jest.mock('../../src/modules/services/service-listings/service-listings.service', () => ({
  serviceListingsService: { getServiceListings: jest.fn().mockResolvedValue({ items: [], meta: {} }) },
}));
jest.mock('../../src/modules/services/service-providers/service-providers.service', () => ({
  serviceProvidersService: { getServiceProviders: jest.fn().mockResolvedValue({ providers: [], meta: {} }) },
}));
jest.mock('../../src/shared/observability/logger', () => ({
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

const fake = redisModule as unknown as { redis: Record<string, any> };
const ENV = { ...process.env };
afterEach(() => { process.env = { ...ENV }; jest.useRealTimers(); });

describe('keep-warm idle pause (BANDWIDTH-01)', () => {
  const HOUR = 3_600_000;
  it('default pause is 20 minutes when unset or blank', () => {
    delete process.env.KEEP_WARM_IDLE_PAUSE_MS;
    markPublicTraffic();
    const now = Date.now();
    expect(isKeepWarmIdle(now + 19 * 60_000)).toBe(false);
    expect(isKeepWarmIdle(now + 21 * 60_000)).toBe(true);
    process.env.KEEP_WARM_IDLE_PAUSE_MS = '   ';
    expect(isKeepWarmIdle(now + 21 * 60_000)).toBe(true);
  });
  it('0 keeps the loop always on', () => {
    process.env.KEEP_WARM_IDLE_PAUSE_MS = '0';
    markPublicTraffic();
    expect(isKeepWarmIdle(Date.now() + 100 * HOUR)).toBe(false);
  });
  it('custom value is honoured; invalid or negative falls back to 20 minutes', () => {
    markPublicTraffic();
    const now = Date.now();
    process.env.KEEP_WARM_IDLE_PAUSE_MS = '60000';
    expect(isKeepWarmIdle(now + 61_000)).toBe(true);
    expect(isKeepWarmIdle(now + 59_000)).toBe(false);
    for (const bad of ['abc', '-5', 'Infinity']) {
      process.env.KEEP_WARM_IDLE_PAUSE_MS = bad;
      expect(isKeepWarmIdle(now + 19 * 60_000)).toBe(false);
      expect(isKeepWarmIdle(now + 21 * 60_000)).toBe(true);
    }
  });
  it('markPublicTraffic resets the idle clock', () => {
    process.env.KEEP_WARM_IDLE_PAUSE_MS = '1000';
    markPublicTraffic();
    expect(isKeepWarmIdle(Date.now() + 5000)).toBe(true);
    markPublicTraffic();
    expect(isKeepWarmIdle()).toBe(false);
  });
});

describe('startCacheKeepWarm', () => {
  it('KEEP_WARM_ENABLED=false is a no-op that returns a callable stop', () => {
    process.env.KEEP_WARM_ENABLED = 'false';
    const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    jest.useFakeTimers();
    const stop = startCacheKeepWarm({ initialDelayMs: 1, intervalMs: 10 });
    expect(typeof stop).toBe('function');
    expect(() => stop()).not.toThrow();
    jest.advanceTimersByTime(1000);
    expect(jest.getTimerCount()).toBe(0);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('disabled'));
    log.mockRestore();
  });
  it('an idle process skips the cycle entirely (no leader election)', async () => {
    delete process.env.KEEP_WARM_ENABLED;
    process.env.KEEP_WARM_IDLE_PAUSE_MS = '1';
    markPublicTraffic();
    fake.redis.set = jest.fn().mockResolvedValue('OK');
    jest.useFakeTimers();
    const stop = startCacheKeepWarm({ initialDelayMs: 5_000, intervalMs: 60_000 });
    jest.setSystemTime(Date.now() + 10_000);
    await jest.advanceTimersByTimeAsync(5_000);
    expect(fake.redis.set).not.toHaveBeenCalled();
    stop();
  });
});

describe('cache pressure probe tolerates minimal clients', () => {
  it('a client without INFO is treated as not under pressure (all tasks run)', async () => {
    const saved = fake.redis.info;
    fake.redis.info = undefined;
    const low = jest.fn().mockResolvedValue(undefined);
    await warmPublicCaches([{ name: 'low', priority: 1, run: low }] as any);
    expect(low).toHaveBeenCalled();
    fake.redis.info = saved;
  });
  it('an INFO failure is logged and warmup proceeds normally', async () => {
    const saved = fake.redis.info;
    fake.redis.info = jest.fn().mockRejectedValue(new Error('redis down'));
    const low = jest.fn().mockResolvedValue(undefined);
    await warmPublicCaches([{ name: 'low', priority: 1, run: low }] as any);
    expect(low).toHaveBeenCalled();
    expect(require('../../src/shared/observability/logger').logger.warn).toHaveBeenCalledWith(expect.stringContaining('unable to inspect cache memory'), expect.anything());
    fake.redis.info = saved;
  });
});
