/**
 * __tests__/unit/lib/offlineWarmingDebug.test.ts
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const readSnapshot = vi.hoisted(() => vi.fn());
vi.mock('@/lib/offlineWarmingState', () => ({ readSnapshot }));

const describePlan = vi.hoisted(() => vi.fn());
vi.mock('@/lib/offlineWarmingPlanner', () => ({ describePlan }));

const describeCoordination = vi.hoisted(() => vi.fn());
vi.mock('@/lib/offlineWarmingCoordinator', () => ({ describeCoordination }));

vi.mock('@/lib/offlineRouteShells', () => ({ CACHE_VERSION_SUFFIX: 'v99' }));

const storage = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('@/lib/browserStorage', () => ({ safeStorageGet: storage.get }));

import {
  buildWarmingReport,
  formatBytes,
  formatAge,
} from '@/lib/offlineWarmingDebug';

const meta = (over: object = {}) => ({
  status: 'complete' as const,
  chunks: ['a.js', 'b.js'],
  attempts: 2,
  lastAttempt: 1,
  warmedAt: 123,
  ...over,
});

const fakeCaches = (store: Record<string, Array<number | null>>) => {
  vi.stubGlobal('caches', {
    open: vi.fn(async (name: string) => {
      const entries = store[name];
      if (!entries) throw new Error('no such cache');
      return {
        keys: async () => entries.map((_, i) => `req-${i}`),
        match: async (req: string) => {
          const len = entries[Number(req.split('-')[1])];
          if (len == null) return null;
          return { headers: new Headers({ 'content-length': String(len) }) };
        },
      };
    }),
  });
};

describe('buildWarmingReport', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    describePlan.mockReturnValue({ routes: [], online: true });
    describeCoordination.mockReturnValue('localstorage');
    storage.get.mockReturnValue(null);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('assembles a full report from snapshot, plan, caches and storage', async () => {
    readSnapshot.mockResolvedValue({
      version: 1,
      cacheVersion: 'v99',
      liveUrls: ['u1', 'u2', 'u3'],
      lastSweepAt: 0,
      updatedAt: 1,
      routes: {
        '/products': meta(),
        '/ads': meta({ status: 'failed', lastError: 'timeout', warmedAt: undefined }),
        'personal:/messages': meta({ status: 'pending', chunks: [] }),
      },
    });
    fakeCaches({ 'market-static-v99': [100, 200] });
    vi.stubGlobal('navigator', {
      onLine: true,
      storage: { estimate: async () => ({ usage: 50, quota: 200 }) },
    });

    const report = await buildWarmingReport();

    expect(report.online).toBe(true);
    expect(report.coordination).toBe('localstorage');
    expect(report.liveUrlsCount).toBe(3);
    expect(report.storage).toEqual({ usage: 50, quota: 200, usagePct: 25 });

    const products = report.publicRoutes.find((r) => r.route === '/products')!;
    expect(products).toMatchObject({ status: 'complete', attempts: 2, chunks: 2, warmedAt: 123 });
    const ads = report.publicRoutes.find((r) => r.route === '/ads')!;
    expect(ads).toMatchObject({ status: 'failed', lastError: 'timeout', warmedAt: null });
    const missing = report.publicRoutes.find((r) => r.route === '/stores')!;
    expect(missing.status).toBe('missing');

    const messages = report.personalRoutes.find((r) => r.route === '/messages')!;
    expect(messages).toMatchObject({ status: 'pending', chunks: 0 });

    const staticCache = report.caches.find((c) => c.name === 'market-static-v99')!;
    expect(staticCache).toMatchObject({ entries: 2, approxBytes: 300 });
    // a cache that failed to open reports zeros rather than breaking the report
    const apiCache = report.caches.find((c) => c.name === 'market-api-v99')!;
    expect(apiCache).toMatchObject({ entries: 0, approxBytes: 0 });
  });

  it('handles a fresh device: null snapshot, no caches API, no storage estimate', async () => {
    readSnapshot.mockResolvedValue(null);
    vi.stubGlobal('caches', undefined);
    vi.stubGlobal('navigator', {});

    const report = await buildWarmingReport();
    expect(report.snapshot).toBeNull();
    expect(report.liveUrlsCount).toBe(0);
    expect(report.caches).toEqual([]);
    expect(report.storage).toBeNull();
    expect(report.online).toBe(false);
    expect(report.publicRoutes.every((r) => r.status === 'missing')).toBe(true);
  });

  it('extrapolates approxBytes from the 30-entry sample', async () => {
    readSnapshot.mockResolvedValue(null);
    fakeCaches({ 'market-static-v99': Array.from({ length: 60 }, () => 10) });
    vi.stubGlobal('navigator', {});
    const report = await buildWarmingReport();
    // 30 sampled * 10 = 300, extrapolated to 60 entries = 600
    expect(report.caches[0]).toMatchObject({ entries: 60, approxBytes: 600 });
  });

  it('reads the versioned throttle keys from localStorage', async () => {
    readSnapshot.mockResolvedValue(null);
    vi.stubGlobal('caches', undefined);
    vi.stubGlobal('navigator', {});
    storage.get.mockImplementation((key: string) =>
      key.endsWith(':v99') && key.startsWith('marketplat:route-shells:') ? '777' : null,
    );
    const report = await buildWarmingReport();
    expect(report.throttle).toEqual({ routeShells: 777, personalShells: 0, coreBundle: 0 });
  });
});

describe('formatBytes', () => {
  it('scales B, KB, MB', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(3 * 1024 * 1024)).toBe('3.00 MB');
  });
});

describe('formatAge', () => {
  it('renders dash for null and scaled units otherwise', () => {
    const now = Date.now();
    expect(formatAge(null)).toBe('—');
    expect(formatAge(now - 5_000)).toBe('5s');
    expect(formatAge(now - 5 * 60_000)).toBe('5m');
    expect(formatAge(now - 5 * 3_600_000)).toBe('5h');
    expect(formatAge(now - 2 * 86_400_000)).toBe('2d');
  });
});
