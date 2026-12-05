const order: string[] = [];

jest.mock('../../src/modules/classifieds/ads/ads.cache.keys', () => ({
  bumpAdsCacheVersion: jest.fn(async () => void order.push('ads:soft')),
  bumpAdsCacheVersionAndHome: jest.fn(async () => void order.push('ads:hard+home')),
}));
jest.mock('../../src/shared/cache/publicListCache', () => ({
  ALL_PUBLIC_LIST_NAMESPACES: ['stores', 'products', 'service-listings', 'service-providers'],
  bumpPublicListCache: jest.fn(
    async (...ns: string[]) => void order.push(`list:soft:${ns.join('+')}`)
  ),
  hidePublicEntities: jest.fn(
    async (...ns: string[]) => void order.push(`list:hard:${ns.join('+')}`)
  ),
}));
jest.mock('../../src/modules/discovery/home/home.cache.keys', () => ({
  invalidateHomeCache: jest.fn(async () => void order.push('home')),
}));

import {
  INVALIDATION_DEPENDENTS,
  invalidateCache,
} from '../../src/shared/cache/serverCacheInvalidation';

describe('serverCacheInvalidation gateway', () => {
  beforeEach(() => {
    order.length = 0;
    jest.clearAllMocks();
  });

  it('defaults to hard strength', async () => {
    await invalidateCache('stores');
    expect(order).toEqual(['list:hard:stores']);
  });

  it('soft list edit does not touch the homepage', async () => {
    await invalidateCache(['products', 'stores'], { strength: 'soft' });
    expect(order).toEqual(['list:soft:products+stores']);
  });

  it('invalidates sibling list namespaces in one call so a retry covers the whole set', async () => {
    await invalidateCache(['stores', 'products']);
    expect(order).toEqual(['list:hard:stores+products']);
  });

  it('hard ads uses the ads+home primitive and does not invalidate home twice', async () => {
    await invalidateCache(['ads', 'home']);
    expect(order).toEqual(['ads:hard+home']);
  });

  it('soft ads maps to the soft ads bump', async () => {
    await invalidateCache('ads', { strength: 'soft' });
    expect(order).toEqual(['ads:soft']);
  });

  it('explicit home invalidates the homepage on its own', async () => {
    await invalidateCache('home');
    expect(order).toEqual(['home']);
  });

  it('de-duplicates repeated domains', async () => {
    await invalidateCache(['stores', 'stores']);
    expect(order).toEqual(['list:hard:stores']);
  });

  it('declares home -> recommendations as the dependency chain for every hard source', () => {
    for (const deps of Object.values(INVALIDATION_DEPENDENTS)) {
      expect(deps[deps.length - 1]).toBe('recommendations');
    }
    expect(INVALIDATION_DEPENDENTS.ads).toEqual(['home', 'recommendations']);
  });
});
