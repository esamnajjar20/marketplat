import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  clearedLists: [] as string[],
  clearedJson: [] as string[],
  clearedSnapshots: [] as string[],
  clearedExtra: [] as string[],
  failures: [] as string[],
  rule: null as null | { local: string[]; prefixes: string[]; domains?: string[] },
  worker: null as null | { postMessage: ReturnType<typeof vi.fn> },
}));

vi.mock('@/lib/backgroundTask', () => ({
  reportBackgroundFailure: vi.fn((_src: string, e: unknown) => h.failures.push(String(e))),
}));
vi.mock('@/lib/swReady', () => ({
  getActiveSW: vi.fn(async () => (h.worker ? { active: h.worker } : null)),
}));
vi.mock('@/lib/offlineJsonCache', () => ({
  clearOfflineJson: vi.fn((k: string) => h.clearedJson.push(k)),
  OFFLINE_JSON_KEYS: { appointmentsMine: 'appt', userProfileSelf: 'prof', sellerProfileSelf: 'seller', storeSelf: 'store', serviceProviderSelf: 'provider' },
}));
vi.mock('@/lib/offlineListCache', () => ({
  clearOfflineList: vi.fn((k: string) => h.clearedLists.push(k)),
  OFFLINE_LIST_KEYS: {
    adsBrowse: 'adsB', adsGridBrowse: 'adsG', myAds: 'myAds', productsBrowse: 'pB',
    productsGridBrowse: 'pG', servicesBrowse: 'sB', storesBrowse: 'stB', categories: 'cat',
    productCategories: 'pCat', serviceCategories: 'sCat', activity: 'act', savedSearches: 'ss',
  },
}));
vi.mock('@/lib/offlineBrowseSnapshots', () => ({
  clearOfflineBrowseSnapshots: vi.fn((k: string) => h.clearedSnapshots.push(k)),
}));
vi.mock('@/lib/notificationsCache', () => ({
  clearNotificationsCache: vi.fn(() => h.clearedExtra.push('notifications')),
}));
vi.mock('@/lib/offlineVisitedProducts', () => ({
  clearVisitedProducts: vi.fn(() => h.clearedExtra.push('visitedProducts')),
}));
vi.mock('@/lib/offlineVisitedPublicEntities', () => ({
  clearVisitedPublicStores: vi.fn(() => h.clearedExtra.push('visitedStores')),
  clearVisitedPublicServiceListings: vi.fn(() => h.clearedExtra.push('visitedServices')),
}));
vi.mock('@/lib/offlineVisitedAds', () => ({
  clearVisitedAds: vi.fn(() => h.clearedExtra.push('visitedAds')),
}));
vi.mock('@/lib/cache/cacheInvalidationRegistry', () => ({
  getCacheInvalidationRule: vi.fn(() => h.rule),
}));
vi.mock('@/lib/cache/cacheKey', () => ({
  canonicalPathname: vi.fn((p: string) => p),
}));

import { invalidateOfflineCachesForMutation } from '@/lib/offlineCacheInvalidation';

beforeEach(() => {
  h.clearedLists = [];
  h.clearedJson = [];
  h.clearedSnapshots = [];
  h.clearedExtra = [];
  h.failures = [];
  h.rule = null;
  h.worker = null;
});

afterEach(() => {
  delete (navigator as unknown as Record<string, unknown>).serviceWorker;
});

describe('early exits', () => {
  it.each(['GET', 'head', 'Options'])('skips safe method %s', async (method) => {
    h.rule = { local: ['ads'], prefixes: ['/api/ads'] };
    await invalidateOfflineCachesForMutation('/api/ads/1', method);
    expect(h.clearedLists).toEqual([]);
  });

  it('ignores unparseable URLs', async () => {
    h.rule = { local: ['ads'], prefixes: [] };
    await invalidateOfflineCachesForMutation('http://[::1', 'POST');
    expect(h.clearedLists).toEqual([]);
  });

  it('does nothing when no rule matches the path', async () => {
    await invalidateOfflineCachesForMutation('/api/unknown', 'POST');
    expect(h.clearedLists).toEqual([]);
  });
});

describe('local slot clearing', () => {
  it('clears every ads-slot store', async () => {
    h.rule = { local: ['ads'], prefixes: [] };
    await invalidateOfflineCachesForMutation('/api/ads/1', 'DELETE');
    expect(h.clearedLists).toEqual(['adsB', 'adsG']);
    expect(h.clearedSnapshots).toEqual(['ads']);
    expect(h.clearedExtra).toEqual(['visitedAds']);
  });

  it('clears each mapped slot exactly once', async () => {
    h.rule = {
      local: ['myAds', 'products', 'services', 'stores', 'categories', 'productCategories',
        'serviceCategories', 'activity', 'savedSearches', 'appointments', 'profile',
        'seller', 'storeSelf', 'providerSelf', 'notifications'],
      prefixes: [],
    };
    await invalidateOfflineCachesForMutation('/api/x', 'POST');
    expect(h.clearedLists).toEqual(['myAds', 'pB', 'pG', 'sB', 'stB', 'cat', 'pCat', 'sCat', 'act', 'ss']);
    expect(h.clearedJson).toEqual(['appt', 'prof', 'seller', 'store', 'provider']);
    expect(h.clearedExtra).toEqual(expect.arrayContaining(['visitedProducts', 'visitedServices', 'visitedStores', 'notifications']));
    expect(h.clearedSnapshots).toEqual(['products']);
  });
});

describe('service worker acknowledgement', () => {
  it('resolves without a service worker available', async () => {
    h.rule = { local: ['myAds'], prefixes: [] };
    await expect(invalidateOfflineCachesForMutation('/api/x', 'POST')).resolves.toBeUndefined();
    expect(h.clearedLists).toEqual(['myAds']);
    expect(h.failures).toEqual([]);
  });

  it('posts the invalidation message and resolves on DONE', async () => {
    Object.defineProperty(navigator, 'serviceWorker', { value: {}, configurable: true });
    const posted: unknown[] = [];
    h.worker = {
      postMessage: vi.fn((msg: unknown, ports: MessagePort[]) => {
        posted.push(msg);
        queueMicrotask(() => ports[0].postMessage({ type: 'INVALIDATE_API_CACHE_DONE' }));
      }),
    };
    h.rule = { local: [], prefixes: ['/api/ads'], domains: ['x'] };
    await expect(invalidateOfflineCachesForMutation('/api/ads/1', 'PUT')).resolves.toBeUndefined();
    expect(posted[0]).toMatchObject({ type: 'INVALIDATE_API_CACHE', prefixes: ['/api/ads'], domains: ['x'] });
    expect(h.failures).toEqual([]);
  });

  it('reports a background failure when the SW reports failure', async () => {
    Object.defineProperty(navigator, 'serviceWorker', { value: {}, configurable: true });
    h.worker = {
      postMessage: vi.fn((_msg: unknown, ports: MessagePort[]) => {
        queueMicrotask(() => ports[0].postMessage({ type: 'SOMETHING_ELSE' }));
      }),
    };
    h.rule = { local: [], prefixes: [] };
    await expect(invalidateOfflineCachesForMutation('/api/ads/1', 'POST')).resolves.toBeUndefined();
    expect(h.failures).toHaveLength(1);
    expect(h.failures[0]).toContain('cache invalidation failed');
  });
});
