/** Coverage batch 29: home-feed.service city resolution, Go cutover, fallbacks, shadow. */
jest.mock('../../src/config/prisma', () => ({ prisma: { user: { findUnique: jest.fn() } } }));
jest.mock('../../src/modules/discovery/recommendations/recommendations.service', () => ({
  resolveOptionalUserId: jest.fn(),
  recommendationsService: { getMixedRecommendations: jest.fn(), getStoreRecommendations: jest.fn(), getServiceProviderRecommendations: jest.fn() },
}));
jest.mock('../../src/modules/discovery/home/home.service', () => ({ homeService: { getHomepageBootstrap: jest.fn() } }));
jest.mock('../../src/modules/commerce/store-types/store-types.service', () => ({ storeTypesService: { getActive: jest.fn() } }));
jest.mock('../../src/modules/classifieds/ads/ads.service', () => ({ adsService: { getAds: jest.fn() } }));
jest.mock('../../src/modules/commerce/products/products.service', () => ({ productsService: { getProducts: jest.fn() } }));
jest.mock('../../src/modules/services/service-listings/service-listings.service', () => ({ serviceListingsService: { getServiceListings: jest.fn() } }));
jest.mock('../../src/modules/commerce/stores/stores.service', () => ({ storesService: { getStores: jest.fn() } }));
jest.mock('../../src/modules/services/service-providers/service-providers.service', () => ({ serviceProvidersService: { getServiceProviders: jest.fn() } }));
jest.mock('../../src/shared/go-worker/goRecommendations', () => ({ fetchGoHomeFeedRails: jest.fn(), isGoHomeFeedEnabled: jest.fn() }));
jest.mock('../../src/shared/go-worker/homeFeedShadow', () => ({ isHomeFeedShadowEnabled: jest.fn(), runHomeFeedShadow: jest.fn() }));
jest.mock('../../src/modules/discovery/recommendations/recommendations.repository', () => ({
  recommendationsRepository: { findByIds: jest.fn() }, productRecommendationsRepository: { findByIds: jest.fn() },
  serviceListingRecommendationsRepository: { findByIds: jest.fn() }, storeRecommendationsRepository: { findByIds: jest.fn() },
  serviceProviderRecommendationsRepository: { findByIds: jest.fn() },
}));
jest.mock('../../src/shared/observability/logger', () => ({ logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() } }));
jest.mock('../../src/shared/observability/metrics', () => ({ homeFeedShortRailTotal: { inc: jest.fn() } }));

import { homeFeedService as svc } from '../../src/modules/discovery/home/home-feed.service';
import { prisma } from '../../src/config/prisma';
import * as recs from '../../src/modules/discovery/recommendations/recommendations.service';
import { homeService } from '../../src/modules/discovery/home/home.service';
import { storeTypesService } from '../../src/modules/commerce/store-types/store-types.service';
import { adsService } from '../../src/modules/classifieds/ads/ads.service';
import { productsService } from '../../src/modules/commerce/products/products.service';
import { serviceListingsService } from '../../src/modules/services/service-listings/service-listings.service';
import { storesService } from '../../src/modules/commerce/stores/stores.service';
import { serviceProvidersService } from '../../src/modules/services/service-providers/service-providers.service';
import { fetchGoHomeFeedRails, isGoHomeFeedEnabled } from '../../src/shared/go-worker/goRecommendations';
import { isHomeFeedShadowEnabled, runHomeFeedShadow } from '../../src/shared/go-worker/homeFeedShadow';
import * as repos from '../../src/modules/discovery/recommendations/recommendations.repository';
import { logger } from '../../src/shared/observability/logger';
import { homeFeedShortRailTotal } from '../../src/shared/observability/metrics';

const m = (f: unknown) => f as jest.Mock;
const R = recs.recommendationsService as any;
const items = (p: string, n: number) => Array.from({ length: n }, (_, i) => ({ id: `${p}${i}` }));
const bootstrap = { categories: { ads: [1], products: [], services: [] }, stats: { s: 1 }, featuredCarousel: { ads: [], products: [], stores: [] } };

beforeEach(() => {
  jest.resetAllMocks();
  m(recs.resolveOptionalUserId).mockReturnValue(null);
  m(homeService.getHomepageBootstrap).mockResolvedValue(bootstrap);
  m(storeTypesService.getActive).mockResolvedValue([{ id: 't' }]);
  R.getMixedRecommendations.mockResolvedValue({ ads: items('a', 8), products: items('p', 8), services: items('s', 8) });
  R.getStoreRecommendations.mockResolvedValue(items('st', 6));
  R.getServiceProviderRecommendations.mockResolvedValue(items('pr', 6));
  m(isGoHomeFeedEnabled).mockReturnValue(false);
  m(isHomeFeedShadowEnabled).mockReturnValue(false);
});

describe('user and city resolution', () => {
  it('uses the header user when no override; override null means anonymous', async () => {
    m(recs.resolveOptionalUserId).mockReturnValue('hdr');
    let f = await svc.getHomeFeed({}, 'Bearer x');
    expect(f.meta.personalized).toBe(true);
    f = await svc.getHomeFeed({}, 'Bearer x', null);
    expect(f.meta.personalized).toBe(false);
    f = await svc.getHomeFeed({}, undefined, 'ovr');
    expect(f.meta.personalized).toBe(true);
  });
  it('falls back to the profile city (trimmed) for signed-in users with no city param', async () => {
    m((prisma as any).user.findUnique).mockResolvedValue({ city: '  غزة ' });
    const f = await svc.getHomeFeed({}, undefined, 'u1');
    expect(f.meta).toMatchObject({ city: 'غزة', citySource: 'profile', explicitAll: false });
    expect(m(homeService.getHomepageBootstrap).mock.calls[0][0]).toEqual({ city: 'غزة' });
    expect(f.rails.ads.source).toBe('city');
  });
  it.each([[null], [{ city: null }], [{ city: '   ' }]])('empty profile city %j -> no city', async u => {
    m((prisma as any).user.findUnique).mockResolvedValue(u);
    const f = await svc.getHomeFeed({}, undefined, 'u1');
    expect(f.meta).toMatchObject({ city: null, citySource: 'none' }); expect(f.rails.ads.source).toBe('general');
  });
  it('profile lookup failure is logged and ignored', async () => {
    m((prisma as any).user.findUnique).mockRejectedValue(new Error('db'));
    const f = await svc.getHomeFeed({}, undefined, 'u1');
    expect(f.meta.city).toBeNull(); expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('profile city'), expect.anything());
  });
  it('explicit city param wins and skips the profile lookup', async () => {
    const f = await svc.getHomeFeed({ city: 'رفح' }, undefined, 'u1');
    expect((prisma as any).user.findUnique).not.toHaveBeenCalled();
    expect(f.meta).toMatchObject({ city: 'رفح', citySource: 'browse' });
  });
  it('__ALL__ means all cities even for a signed-in user', async () => {
    const f = await svc.getHomeFeed({ city: '__ALL__' }, undefined, 'u1');
    expect((prisma as any).user.findUnique).not.toHaveBeenCalled();
    expect(f.meta).toMatchObject({ city: null, citySource: 'none', explicitAll: true });
  });
  it('anonymous without city does no lookup', async () => {
    await svc.getHomeFeed({}, undefined, null);
    expect((prisma as any).user.findUnique).not.toHaveBeenCalled();
  });
});

describe('fan-out wiring', () => {
  it('passes limits + city to each recommendation call', async () => {
    await svc.getHomeFeed({ city: 'غزة' }, 'auth', 'u1');
    expect(R.getMixedRecommendations).toHaveBeenCalledWith({ limit: 24, city: 'غزة' }, 'auth', 'u1');
    expect(R.getStoreRecommendations).toHaveBeenCalledWith({ limit: 6, city: 'غزة' }, 'auth', 'u1');
    expect(R.getServiceProviderRecommendations).toHaveBeenCalledWith({ limit: 6, city: 'غزة' }, 'auth', 'u1');
  });
  it('bootstrap defaults when the bootstrap section fails', async () => {
    m(homeService.getHomepageBootstrap).mockRejectedValue(new Error('x'));
    const f = await svc.getHomeFeed({}, undefined, null);
    expect(f.bootstrap).toEqual({ categories: { ads: null, products: null, services: null }, storeTypes: [{ id: 't' }], stats: null });
    expect(f.featured.carousel).toEqual({ ads: null, products: null, stores: null });
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('"bootstrap" failed'), expect.anything());
  });
  it('storeTypes failure -> empty list', async () => {
    m(storeTypesService.getActive).mockRejectedValue(new Error('x'));
    expect((await svc.getHomeFeed({}, undefined, null)).bootstrap.storeTypes).toEqual([]);
  });
  it('throws only when every section failed', async () => {
    const boom = new Error('x');
    m(homeService.getHomepageBootstrap).mockRejectedValue(boom); R.getMixedRecommendations.mockRejectedValue(boom);
    R.getStoreRecommendations.mockRejectedValue(boom); R.getServiceProviderRecommendations.mockRejectedValue(boom); m(storeTypesService.getActive).mockRejectedValue(boom);
    await expect(svc.getHomeFeed({}, undefined, null)).rejects.toThrow('all sections failed');
  });
  it('shelf is capped at 12 per type; rails carry the whole pool', async () => {
    R.getMixedRecommendations.mockResolvedValue({ ads: items('a', 20), products: items('p', 3), services: items('s', 13) });
    const f = await svc.getHomeFeed({}, undefined, null);
    expect(f.rails.forYou.ads).toHaveLength(12); expect(f.rails.forYou.products).toHaveLength(3); expect(f.rails.forYou.services).toHaveLength(12);
    expect(f.rails.ads.items).toHaveLength(20);
  });
});

describe('createdAt fallbacks', () => {
  const fb = (city?: string) => ({ limit: 8, sortBy: 'createdAt', sortOrder: 'desc', ...(city ? { city } : {}) });
  beforeEach(() => {
    m(adsService.getAds).mockResolvedValue({ items: items('fa', 2) });
    m(productsService.getProducts).mockResolvedValue({ items: items('fp', 2) });
    m(serviceListingsService.getServiceListings).mockResolvedValue({ items: items('fs', 2) });
    m(storesService.getStores).mockResolvedValue({ stores: items('fst', 2) });
    m(serviceProvidersService.getServiceProviders).mockResolvedValue({ providers: items('fpr', 2) });
  });
  it('no fallbacks when everything came back', async () => {
    await svc.getHomeFeed({}, undefined, null);
    expect(adsService.getAds).not.toHaveBeenCalled(); expect(storesService.getStores).not.toHaveBeenCalled();
  });
  it('mixed fails: ads/products/services fall back with city; stores/providers keep engine results', async () => {
    R.getMixedRecommendations.mockRejectedValue(new Error('x'));
    const f = await svc.getHomeFeed({ city: 'غزة' }, undefined, null);
    expect(adsService.getAds).toHaveBeenCalledWith(fb('غزة'));
    expect(productsService.getProducts).toHaveBeenCalledWith(fb('غزة'));
    expect(serviceListingsService.getServiceListings).toHaveBeenCalledWith(fb('غزة'));
    expect(storesService.getStores).not.toHaveBeenCalled();
    expect(f.rails.ads.items).toEqual(items('fa', 2)); expect(f.rails.stores.items).toEqual(items('st', 6));
    expect(homeFeedShortRailTotal.inc).not.toHaveBeenCalled(); // mixed missing: no short-rail judgement
  });
  it('a null rail inside a successful mixed result is NOT back-filled (fallbacks only run when a whole section failed): renders empty', async () => {
    R.getMixedRecommendations.mockResolvedValue({ ads: items('a', 8), products: null, services: items('s', 8) });
    const f = await svc.getHomeFeed({}, undefined, null);
    expect(productsService.getProducts).not.toHaveBeenCalled();
    expect(f.rails.products.items).toEqual([]);
  });
  it('stores and providers fall back (with and without city)', async () => {
    R.getStoreRecommendations.mockRejectedValue(new Error('x')); R.getServiceProviderRecommendations.mockRejectedValue(new Error('x'));
    const f = await svc.getHomeFeed({ city: 'غزة' }, undefined, null);
    expect(storesService.getStores).toHaveBeenCalledWith({ limit: 6, city: 'غزة' });
    expect(serviceProvidersService.getServiceProviders).toHaveBeenCalledWith({ limit: 6, city: 'غزة' });
    expect(f.rails.stores.items).toEqual(items('fst', 2)); expect(f.rails.providers.items).toEqual(items('fpr', 2));
    jest.clearAllMocks(); m(storesService.getStores).mockResolvedValue({ stores: [] }); m(serviceProvidersService.getServiceProviders).mockResolvedValue({ providers: [] });
    await svc.getHomeFeed({}, undefined, null);
    expect(storesService.getStores).toHaveBeenCalledWith({ limit: 6 });
  });
  it('fallback failures degrade to empty rails', async () => {
    R.getMixedRecommendations.mockRejectedValue(new Error('x')); R.getStoreRecommendations.mockRejectedValue(new Error('x'));
    m(adsService.getAds).mockRejectedValue(new Error('x')); m(storesService.getStores).mockRejectedValue(new Error('x'));
    const f = await svc.getHomeFeed({}, undefined, null);
    expect(f.rails.ads.items).toEqual([]); expect(f.rails.stores.items).toEqual([]);
  });
});

describe('short-rail reporting', () => {
  it('counts each short non-null rail with personalized label and logs once', async () => {
    R.getMixedRecommendations.mockResolvedValue({ ads: items('a', 3), products: items('p', 4), services: null });
    m(adsService.getAds).mockResolvedValue({ items: [] }); m(serviceListingsService.getServiceListings).mockResolvedValue({ items: [] });
    await svc.getHomeFeed({ city: 'غزة' }, undefined, 'u1');
    expect(homeFeedShortRailTotal.inc).toHaveBeenCalledTimes(1);
    expect(homeFeedShortRailTotal.inc).toHaveBeenCalledWith({ rail: 'ads', personalized: 'true' });
    expect(logger.warn).toHaveBeenCalledWith('[home/feed] short recommendation rail', expect.objectContaining({ short: ['ads'], city: 'غزة', personalized: true, userId: 'u1', counts: { ads: 3, products: 4, services: 0 } }));
  });
  it('anonymous: personalized=false and null city; healthy rails are silent', async () => {
    R.getMixedRecommendations.mockResolvedValue({ ads: items('a', 1), products: items('p', 9), services: items('s', 9) });
    await svc.getHomeFeed({}, undefined, null);
    expect(homeFeedShortRailTotal.inc).toHaveBeenCalledWith({ rail: 'ads', personalized: 'false' });
    expect(m(logger.warn).mock.calls[0][1]).toMatchObject({ city: null, personalized: false, userId: null });
    jest.clearAllMocks(); m(recs.resolveOptionalUserId).mockReturnValue(null);
    m(homeService.getHomepageBootstrap).mockResolvedValue(bootstrap); m(storeTypesService.getActive).mockResolvedValue([]);
    R.getMixedRecommendations.mockResolvedValue({ ads: items('a', 4), products: items('p', 4), services: items('s', 4) });
    R.getStoreRecommendations.mockResolvedValue([]); R.getServiceProviderRecommendations.mockResolvedValue([]);
    await svc.getHomeFeed({}, undefined, null);
    expect(logger.warn).not.toHaveBeenCalled();
  });
});

describe('Go-first cutover', () => {
  const ranked = { ads: ['a1'], products: ['p1'], services: ['s1'], stores: ['st1'], providers: ['pr1'] };
  beforeEach(() => {
    m(isGoHomeFeedEnabled).mockReturnValue(true);
    m(fetchGoHomeFeedRails).mockResolvedValue(ranked);
    m(repos.recommendationsRepository.findByIds).mockResolvedValue([{ id: 'a1' }]);
    m(repos.productRecommendationsRepository.findByIds).mockResolvedValue([{ id: 'p1' }]);
    m(repos.serviceListingRecommendationsRepository.findByIds).mockResolvedValue([{ id: 's1' }]);
    m(repos.storeRecommendationsRepository.findByIds).mockResolvedValue([{ id: 'st1' }]);
    m(repos.serviceProviderRecommendationsRepository.findByIds).mockResolvedValue([{ id: 'pr1' }]);
  });
  it('hydrates Go-ranked ids and skips the Express recommendation fan-out', async () => {
    const f = await svc.getHomeFeed({ city: 'غزة' }, undefined, 'u1');
    expect(fetchGoHomeFeedRails).toHaveBeenCalledWith({ userId: 'u1', city: 'غزة', perType: 24, storeLimit: 6, providerLimit: 6 });
    expect(repos.recommendationsRepository.findByIds).toHaveBeenCalledWith(['a1']);
    expect(R.getMixedRecommendations).not.toHaveBeenCalled();
    expect(f.rails.ads.items).toEqual([{ id: 'a1' }]); expect(f.rails.stores.items).toEqual([{ id: 'st1' }]); expect(f.rails.providers.items).toEqual([{ id: 'pr1' }]);
    expect(f.bootstrap.storeTypes).toEqual([{ id: 't' }]);
  });
  it('null city when none; Go failure falls back to the Express fan-out', async () => {
    m(fetchGoHomeFeedRails).mockRejectedValueOnce(new Error('go down'));
    const f = await svc.getHomeFeed({}, undefined, null);
    expect(m(fetchGoHomeFeedRails).mock.calls[0][0].city).toBeNull();
    expect(R.getMixedRecommendations).toHaveBeenCalled();
    expect(f.rails.ads.items).toHaveLength(8);
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('goFeedRails'), expect.anything());
  });
  it('hydration failure also falls back', async () => {
    m(repos.storeRecommendationsRepository.findByIds).mockRejectedValue(new Error('x'));
    await svc.getHomeFeed({}, undefined, null);
    expect(R.getMixedRecommendations).toHaveBeenCalled();
  });
});

describe('Go shadow comparison', () => {
  it('runs after build with served ids, ignoring items without string ids', async () => {
    m(isHomeFeedShadowEnabled).mockReturnValue(true);
    R.getMixedRecommendations.mockResolvedValue({ ads: [{ id: 'a' }, { id: 5 }, null, 'x', {}], products: [], services: [] });
    await svc.getHomeFeed({ city: 'غزة' }, undefined, 'u1');
    const arg = m(runHomeFeedShadow).mock.calls[0][0];
    expect(arg).toMatchObject({ userId: 'u1', city: 'غزة', perType: 24, storeLimit: 6, providerLimit: 6, cacheStatus: 'builder' });
    expect(arg.served.ads).toEqual(['a']); expect(arg.served.stores).toEqual(items('st', 6).map(x => x.id));
    expect(typeof arg.expressDurationMs).toBe('number');
  });
  it('disabled -> not called', async () => {
    await svc.getHomeFeed({}, undefined, null);
    expect(runHomeFeedShadow).not.toHaveBeenCalled();
  });
});
