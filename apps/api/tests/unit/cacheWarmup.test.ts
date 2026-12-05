import {
  warmPublicCaches,
  runKeepWarmCycle,
  startCacheKeepWarm,
  WARMUP_TASKS,
  KEEP_WARM_LEADER_KEY,
} from '../../src/bootstrap/cacheWarmup';
import { HOME_CITIES } from '../../src/modules/discovery/home/home.validation';
import { resetCacheGuard } from '../../src/shared/resilience/cacheGuard';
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
  serviceListingsService: {
    getServiceListings: jest.fn().mockResolvedValue({ items: [], meta: {} }),
  },
}));
jest.mock('../../src/modules/services/service-providers/service-providers.service', () => ({
  serviceProvidersService: {
    getServiceProviders: jest.fn().mockResolvedValue({ providers: [], meta: {} }),
  },
}));
jest.mock('../../src/shared/observability/logger', () => ({
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

const fake = redisModule as unknown as {
  redis: Record<string, jest.Mock>;
  __store: Map<string, unknown>;
};

describe('warmPublicCaches (FIX CACHE-WARMUP-01 / CACHE-KEEPWARM-01)', () => {
  beforeEach(() => {
    fake.__store.clear();
    resetCacheGuard();
  });

  it('skips low-priority warmup tasks when cache memory reaches the pressure threshold', async () => {
    fake.redis.info = jest.fn().mockResolvedValue('used_memory:900\r\nmaxmemory:1000\r\n');
    const high = jest.fn().mockResolvedValue(undefined);
    const low = jest.fn().mockResolvedValue(undefined);

    const result = await warmPublicCaches(
      [
        { name: 'important-home', priority: 100, run: high },
        { name: 'low-priority-city-variant', priority: 60, run: low },
      ],
      0
    );

    expect(high).toHaveBeenCalledTimes(1);
    expect(low).not.toHaveBeenCalled();
    expect(result).toEqual({ ok: 1, failed: 0 });
  });

  it('keeps all warmup tasks when memory pressure cannot be confirmed', async () => {
    fake.redis.info = jest.fn().mockRejectedValue(new Error('INFO unavailable'));
    const high = jest.fn().mockResolvedValue(undefined);
    const low = jest.fn().mockResolvedValue(undefined);

    await warmPublicCaches(
      [
        { name: 'important-home', priority: 100, run: high },
        { name: 'low-priority-city-variant', priority: 60, run: low },
      ],
      0
    );

    expect(high).toHaveBeenCalledTimes(1);
    expect(low).toHaveBeenCalledTimes(1);
  });

  it('covers general home, category trees, default ads lists, and every allow-listed city (FIX ADS-WARM-TTL-01)', () => {
    expect(WARMUP_TASKS.map(t => t.name)).toEqual([
      'home:general',
      'categories',
      'product-categories',
      'service-categories',
      'ads:list:default',
      'ads:list:featured',
      'products:list:default',
      'stores:list:default',
      'service-listings:list:default',
      'service-providers:list:default',
      'products:list:home',
      'stores:list:home',
      ...HOME_CITIES.map(city => `home:${city}`),
    ]);
  });

  it('ads list warmup tasks call getAds with the default first-page queries', async () => {
    const { adsService } = jest.requireMock('../../src/modules/classifieds/ads/ads.service') as {
      adsService: { getAds: jest.Mock };
    };
    adsService.getAds.mockClear();
    const defaultTask = WARMUP_TASKS.find(t => t.name === 'ads:list:default')!;
    const featuredTask = WARMUP_TASKS.find(t => t.name === 'ads:list:featured')!;
    await defaultTask.run();
    await featuredTask.run();
    expect(adsService.getAds).toHaveBeenNthCalledWith(1, {
      page: 1,
      sortBy: 'createdAt',
      sortOrder: 'desc',
    });
    expect(adsService.getAds).toHaveBeenNthCalledWith(2, {
      isFeatured: true,
      limit: 4,
    });
  });

  it('home-strip warmup tasks use the exact shapes the home page requests (FIX WARM-HOME-STRIPS-01)', async () => {
    const { productsService } = jest.requireMock(
      '../../src/modules/commerce/products/products.service'
    ) as {
      productsService: { getProducts: jest.Mock };
    };
    const { storesService } = jest.requireMock(
      '../../src/modules/commerce/stores/stores.service'
    ) as {
      storesService: { getStores: jest.Mock };
    };
    productsService.getProducts.mockClear();
    storesService.getStores.mockClear();
    await WARMUP_TASKS.find(t => t.name === 'products:list:home')!.run();
    await WARMUP_TASKS.find(t => t.name === 'stores:list:home')!.run();
    expect(productsService.getProducts).toHaveBeenCalledWith({
      limit: 8,
      sortBy: 'createdAt',
      sortOrder: 'desc',
    });
    expect(storesService.getStores).toHaveBeenCalledWith({
      limit: 6,
      sortBy: 'createdAt',
      sortOrder: 'desc',
    });
  });

  it('home tasks are age-gated so an idle healthy cache is not rebuilt every cycle (FIX CACHE-KEEPWARM-AGE-01)', async () => {
    const { ensureHomepageFresh } = jest.requireMock(
      '../../src/modules/discovery/home/home.cache'
    ) as {
      ensureHomepageFresh: jest.Mock;
    };
    ensureHomepageFresh.mockClear();
    await WARMUP_TASKS[0].run();
    expect(ensureHomepageFresh).toHaveBeenCalledWith({ city: undefined }, { maxAgeMs: 300_000 });
  });

  it('runs every task, sequentially, and reports counts', async () => {
    const order: string[] = [];
    const tasks = ['a', 'b', 'c'].map(name => ({
      name,
      run: async () => {
        order.push(`${name}:start`);
        await Promise.resolve();
        order.push(`${name}:end`);
      },
    }));
    await expect(warmPublicCaches(tasks)).resolves.toEqual({ ok: 3, failed: 0 });
    expect(order).toEqual(['a:start', 'a:end', 'b:start', 'b:end', 'c:start', 'c:end']);
  });

  it('a failing task never throws and never stops the remaining tasks', async () => {
    const ran: string[] = [];
    const result = await warmPublicCaches([
      {
        name: 'boom',
        run: async () => {
          throw new Error('redis down');
        },
      },
      {
        name: 'after',
        run: async () => {
          ran.push('after');
        },
      },
    ]);
    expect(result).toEqual({ ok: 1, failed: 1 });
    expect(ran).toEqual(['after']);
  });

  describe('keep-warm loop', () => {
    it('only the leader runs a cycle per interval (PM2 workers do not all rebuild)', async () => {
      const first = await runKeepWarmCycle(240_000);
      const second = await runKeepWarmCycle(240_000);
      expect(first).toEqual({ ok: WARMUP_TASKS.length, failed: 0 });
      expect(second).toBeNull();
      expect(fake.__store.has(KEEP_WARM_LEADER_KEY)).toBe(true);
    });

    it('skips the cycle (no throw) when Redis is unreachable', async () => {
      fake.redis.set.mockRejectedValueOnce(new Error('redis down'));
      await expect(runKeepWarmCycle(240_000)).resolves.toBeNull();
    });

    it('starts after the initial delay, repeats on the interval, and stops cleanly', async () => {
      jest.useFakeTimers();
      try {
        const stop = startCacheKeepWarm({ initialDelayMs: 100, intervalMs: 10_000 });
        const { ensureHomepageFresh } = jest.requireMock(
          '../../src/modules/discovery/home/home.cache'
        ) as {
          ensureHomepageFresh: jest.Mock;
        };
        ensureHomepageFresh.mockClear();

        await jest.advanceTimersByTimeAsync(99);
        expect(ensureHomepageFresh).not.toHaveBeenCalled();
        await jest.advanceTimersByTimeAsync(10_000);
        expect(ensureHomepageFresh).toHaveBeenCalled();

        stop();
        ensureHomepageFresh.mockClear();
        fake.__store.clear();
        await jest.advanceTimersByTimeAsync(60_000);
        expect(ensureHomepageFresh).not.toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
    });
  });
});
