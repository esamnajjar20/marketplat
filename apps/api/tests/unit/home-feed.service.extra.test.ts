import { homeFeedService as svc } from '../../src/modules/discovery/home/home-feed.service';
import { prisma } from '../../src/config/prisma';
import { recommendationsService, resolveOptionalUserId } from '../../src/modules/discovery/recommendations/recommendations.service';
import { homeService } from '../../src/modules/discovery/home/home.service';
import { storeTypesService } from '../../src/modules/commerce/store-types/store-types.service';
import { adsService } from '../../src/modules/classifieds/ads/ads.service';
import { productsService } from '../../src/modules/commerce/products/products.service';
import { serviceListingsService } from '../../src/modules/services/service-listings/service-listings.service';
import { storesService } from '../../src/modules/commerce/stores/stores.service';
import { serviceProvidersService } from '../../src/modules/services/service-providers/service-providers.service';
import { logger } from '../../src/shared/observability/logger';
import { homeFeedShortRailTotal } from '../../src/shared/observability/metrics';
import { fetchGoHomeFeedRails, isGoHomeFeedEnabled } from '../../src/shared/go-worker/goRecommendations';
import { isHomeFeedShadowEnabled, runHomeFeedShadow } from '../../src/shared/go-worker/homeFeedShadow';
import * as repos from '../../src/modules/discovery/recommendations/recommendations.repository';

jest.mock('../../src/config/prisma', () => ({ prisma: { user: { findUnique: jest.fn() } } }));
jest.mock('../../src/modules/discovery/recommendations/recommendations.service', () => ({
  resolveOptionalUserId: jest.fn(() => null),
  recommendationsService: { getMixedRecommendations: jest.fn(), getStoreRecommendations: jest.fn(), getServiceProviderRecommendations: jest.fn() },
}));
jest.mock('../../src/modules/discovery/recommendations/recommendations.repository', () => ({
  recommendationsRepository: { findByIds: jest.fn() },
  productRecommendationsRepository: { findByIds: jest.fn() },
  serviceListingRecommendationsRepository: { findByIds: jest.fn() },
  storeRecommendationsRepository: { findByIds: jest.fn() },
  serviceProviderRecommendationsRepository: { findByIds: jest.fn() },
}));
jest.mock('../../src/modules/discovery/home/home.service');
jest.mock('../../src/modules/commerce/store-types/store-types.service');
jest.mock('../../src/modules/classifieds/ads/ads.service');
jest.mock('../../src/modules/commerce/products/products.service');
jest.mock('../../src/modules/services/service-listings/service-listings.service');
jest.mock('../../src/modules/commerce/stores/stores.service');
jest.mock('../../src/modules/services/service-providers/service-providers.service');
jest.mock('../../src/shared/go-worker/goRecommendations', () => ({ fetchGoHomeFeedRails: jest.fn(), isGoHomeFeedEnabled: jest.fn(() => false) }));
jest.mock('../../src/shared/go-worker/homeFeedShadow', () => ({ isHomeFeedShadowEnabled: jest.fn(() => false), runHomeFeedShadow: jest.fn() }));
jest.mock('../../src/shared/observability/logger', () => ({ logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() } }));
jest.mock('../../src/shared/observability/metrics', () => ({ homeFeedShortRailTotal: { inc: jest.fn() } }));

const R: any = recommendationsService, H: any = homeService, P: any = prisma;
const list = (p: string, n: number) => Array.from({ length: n }, (_, i) => ({ id: `${p}${i}` }));
const base = { categories: { ads: ['c'], products: [], services: [] }, stats: { a: 1 }, featuredCarousel: { ads: [1], products: null, stores: null } };

beforeEach(() => {
  jest.resetAllMocks();
  (resolveOptionalUserId as jest.Mock).mockReturnValue(null);
  (isGoHomeFeedEnabled as jest.Mock).mockReturnValue(false);
  (isHomeFeedShadowEnabled as jest.Mock).mockReturnValue(false);
  H.getHomepageBootstrap.mockResolvedValue(base);
  R.getMixedRecommendations.mockResolvedValue({ ads: list('a', 5), products: list('p', 5), services: list('s', 5) });
  R.getStoreRecommendations.mockResolvedValue(list('st', 5));
  R.getServiceProviderRecommendations.mockResolvedValue(list('pr', 5));
  (storeTypesService.getActive as jest.Mock).mockResolvedValue([{ id: 't' }]);
});

describe('city resolution and meta', () => {
  it('no city, anonymous: general source, no city', async () => {
    const f: any = await svc.getHomeFeed({}, undefined);
    expect(f.meta).toEqual({ city: null, citySource: 'none', personalized: false, explicitAll: false });
    expect(f.rails.ads.source).toBe('general');
    expect(R.getMixedRecommendations.mock.calls[0][0]).toEqual({ limit: 24 });
    expect(H.getHomepageBootstrap).toHaveBeenCalledWith({});
  });
  it('explicit city is a browse source', async () => {
    const f: any = await svc.getHomeFeed({ city: 'غزة' } as any, undefined, null);
    expect(f.meta).toMatchObject({ city: 'غزة', citySource: 'browse' });
    expect(f.rails.stores.source).toBe('city');
    expect(R.getStoreRecommendations.mock.calls[0][0]).toEqual({ limit: 6, city: 'غزة' });
    expect(R.getServiceProviderRecommendations.mock.calls[0][0]).toEqual({ limit: 6, city: 'غزة' });
  });
  it('__ALL__ skips the profile fallback', async () => {
    const f: any = await svc.getHomeFeed({ city: '__ALL__' } as any, undefined, 'u1');
    expect(P.user.findUnique).not.toHaveBeenCalled();
    expect(f.meta).toMatchObject({ city: null, explicitAll: true, citySource: 'none', personalized: true });
  });
  it('falls back to the profile city for signed-in users', async () => {
    P.user.findUnique.mockResolvedValue({ city: '  رفح ' });
    const f: any = await svc.getHomeFeed({}, undefined, 'u1');
    expect(f.meta).toMatchObject({ city: 'رفح', citySource: 'profile' });
  });
  it.each([[null], [{ city: null }], [{ city: '   ' }]])('profile without a usable city %j', async (row) => {
    P.user.findUnique.mockResolvedValue(row);
    const f: any = await svc.getHomeFeed({}, undefined, 'u1');
    expect(f.meta.city).toBeNull();
  });
  it('a failing profile lookup is logged and ignored', async () => {
    P.user.findUnique.mockRejectedValue(new Error('db'));
    const f: any = await svc.getHomeFeed({}, undefined, 'u1');
    expect(f.meta.city).toBeNull();
    expect(logger.error).toHaveBeenCalledWith('[home/feed] failed to resolve profile city', expect.anything());
  });
  it('an explicit city never hits the profile', async () => {
    await svc.getHomeFeed({ city: 'x' } as any, undefined, 'u1');
    expect(P.user.findUnique).not.toHaveBeenCalled();
  });
  it('resolves the user from the auth header when no override is given', async () => {
    (resolveOptionalUserId as jest.Mock).mockReturnValue('u9');
    P.user.findUnique.mockResolvedValue({ city: 'c' });
    const f: any = await svc.getHomeFeed({}, 'Bearer t');
    expect(resolveOptionalUserId).toHaveBeenCalledWith('Bearer t');
    expect(f.meta.personalized).toBe(true);
  });
  it('an explicit null override means anonymous even with a header', async () => {
    await svc.getHomeFeed({}, 'Bearer t', null);
    expect(resolveOptionalUserId).not.toHaveBeenCalled();
  });
});

describe('payload shape', () => {
  it('bootstrap and featured come from the base', async () => {
    const f: any = await svc.getHomeFeed({}, undefined, null);
    expect(f.bootstrap).toEqual({ categories: base.categories, storeTypes: [{ id: 't' }], stats: { a: 1 } });
    expect(f.featured.carousel).toEqual(base.featuredCarousel);
  });
  it('defaults when bootstrap and store types fail', async () => {
    H.getHomepageBootstrap.mockRejectedValue(new Error('x'));
    (storeTypesService.getActive as jest.Mock).mockRejectedValue(new Error('y'));
    const f: any = await svc.getHomeFeed({}, undefined, null);
    expect(f.bootstrap).toEqual({ categories: { ads: null, products: null, services: null }, storeTypes: [], stats: null });
    expect(f.featured.carousel).toEqual({ ads: null, products: null, stores: null });
  });
  it('caps the shelf at 12 per type while rails keep the pool', async () => {
    R.getMixedRecommendations.mockResolvedValue({ ads: list('a', 24), products: list('p', 13), services: list('s', 3) });
    const f: any = await svc.getHomeFeed({}, undefined, null);
    expect(f.rails.forYou.ads).toHaveLength(12);
    expect(f.rails.forYou.products).toHaveLength(12);
    expect(f.rails.forYou.services).toHaveLength(3);
    expect(f.rails.ads.items).toHaveLength(24);
  });
  it('does not call any fallback when every recommendation succeeds', async () => {
    await svc.getHomeFeed({}, undefined, null);
    expect(adsService.getAds).not.toHaveBeenCalled();
    expect(storesService.getStores).not.toHaveBeenCalled();
  });
  it('throws when every section fails', async () => {
    H.getHomepageBootstrap.mockRejectedValue(new Error('1'));
    R.getMixedRecommendations.mockRejectedValue(new Error('2'));
    R.getStoreRecommendations.mockRejectedValue(new Error('3'));
    R.getServiceProviderRecommendations.mockRejectedValue(new Error('4'));
    (storeTypesService.getActive as jest.Mock).mockRejectedValue(new Error('5'));
    await expect(svc.getHomeFeed({}, undefined, null)).rejects.toThrow('Home feed: all sections failed');
  });
});

describe('entity fallbacks', () => {
  beforeEach(() => {
    R.getMixedRecommendations.mockRejectedValue(new Error('rec'));
    R.getStoreRecommendations.mockRejectedValue(new Error('st'));
    R.getServiceProviderRecommendations.mockRejectedValue(new Error('pr'));
    (adsService.getAds as jest.Mock).mockResolvedValue({ items: list('fa', 2) });
    (productsService.getProducts as jest.Mock).mockResolvedValue({ items: list('fp', 2) });
    (serviceListingsService.getServiceListings as jest.Mock).mockResolvedValue({ items: list('fs', 2) });
    (storesService.getStores as jest.Mock).mockResolvedValue({ stores: list('fst', 2) });
    (serviceProvidersService.getServiceProviders as jest.Mock).mockResolvedValue({ providers: list('fpr', 2) });
  });
  it('uses newest-first fallbacks for every rail', async () => {
    const f: any = await svc.getHomeFeed({}, undefined, null);
    expect(f.rails.ads.items).toEqual(list('fa', 2));
    expect(f.rails.products.items).toEqual(list('fp', 2));
    expect(f.rails.services.items).toEqual(list('fs', 2));
    expect(f.rails.stores.items).toEqual(list('fst', 2));
    expect(f.rails.providers.items).toEqual(list('fpr', 2));
    expect((adsService.getAds as jest.Mock).mock.calls[0][0]).toEqual({ limit: 8, sortBy: 'createdAt', sortOrder: 'desc' });
    expect((storesService.getStores as jest.Mock).mock.calls[0][0]).toEqual({ limit: 6 });
  });
  it('passes the city to every fallback', async () => {
    await svc.getHomeFeed({ city: 'c' } as any, undefined, null);
    for (const fn of [adsService.getAds, productsService.getProducts, serviceListingsService.getServiceListings, storesService.getStores, serviceProvidersService.getServiceProviders])
      expect((fn as jest.Mock).mock.calls[0][0].city).toBe('c');
  });
  it('fallback failures give empty rails', async () => {
    for (const fn of [adsService.getAds, productsService.getProducts, serviceListingsService.getServiceListings, storesService.getStores, serviceProvidersService.getServiceProviders])
      (fn as jest.Mock).mockRejectedValue(new Error('x'));
    const f: any = await svc.getHomeFeed({}, undefined, null);
    expect(f.rails.ads.items).toEqual([]);
    expect(f.rails.stores.items).toEqual([]);
    expect(f.rails.providers.items).toEqual([]);
  });
  it('a single null rail inside a successful mixed result does not trigger fallbacks (current behaviour)', async () => {
    R.getMixedRecommendations.mockResolvedValue({ ads: list('a', 5), products: null, services: list('s', 5) });
    R.getStoreRecommendations.mockResolvedValue(list('st', 5));
    R.getServiceProviderRecommendations.mockResolvedValue(list('pr', 5));
    const f: any = await svc.getHomeFeed({}, undefined, null);
    expect(productsService.getProducts).not.toHaveBeenCalled();
    expect(f.rails.products.items).toEqual([]);
  });
  it('only stores fall back when only stores failed', async () => {
    R.getMixedRecommendations.mockResolvedValue({ ads: list('a', 5), products: list('p', 5), services: list('s', 5) });
    R.getServiceProviderRecommendations.mockResolvedValue(list('pr', 5));
    await svc.getHomeFeed({}, undefined, null);
    expect(storesService.getStores).toHaveBeenCalled();
    expect(serviceProvidersService.getServiceProviders).not.toHaveBeenCalled();
    expect(adsService.getAds).not.toHaveBeenCalled();
  });
  it('only providers fall back when only providers failed', async () => {
    R.getMixedRecommendations.mockResolvedValue({ ads: list('a', 5), products: list('p', 5), services: list('s', 5) });
    R.getStoreRecommendations.mockResolvedValue(list('st', 5));
    await svc.getHomeFeed({}, undefined, null);
    expect(serviceProvidersService.getServiceProviders).toHaveBeenCalled();
    expect(storesService.getStores).not.toHaveBeenCalled();
  });
  it('fallback rails are not judged as short rails', async () => {
    await svc.getHomeFeed({}, undefined, null);
    expect(homeFeedShortRailTotal.inc).not.toHaveBeenCalled();
  });
});

describe('short rail reporting', () => {
  it.each([
    [3, 5, 5, ['ads']], [5, 0, 5, ['products']], [5, 5, 1, ['services']], [1, 1, 1, ['ads', 'products', 'services']], [4, 4, 4, []],
  ])('counts %i/%i/%i -> %j', async (a, p, s, short) => {
    R.getMixedRecommendations.mockResolvedValue({ ads: list('a', a), products: list('p', p), services: list('s', s) });
    await svc.getHomeFeed({}, undefined, 'u1');
    expect((homeFeedShortRailTotal.inc as jest.Mock).mock.calls.map(c => c[0].rail)).toEqual(short);
    if (short.length) expect(logger.warn).toHaveBeenCalledWith('[home/feed] short recommendation rail', expect.objectContaining({ short, personalized: true, userId: 'u1' }));
    else expect(logger.warn).not.toHaveBeenCalled();
  });
  it('labels metrics as anonymous', async () => {
    R.getMixedRecommendations.mockResolvedValue({ ads: [], products: list('p', 9), services: list('s', 9) });
    await svc.getHomeFeed({}, undefined, null);
    expect(homeFeedShortRailTotal.inc).toHaveBeenCalledWith({ rail: 'ads', personalized: 'false' });
  });
  it('ignores null rails', async () => {
    R.getMixedRecommendations.mockResolvedValue({ ads: null, products: list('p', 9), services: list('s', 9) });
    await svc.getHomeFeed({}, undefined, null);
    expect(homeFeedShortRailTotal.inc).not.toHaveBeenCalled();
  });
});

describe('Go-ranked rails', () => {
  beforeEach(() => {
    (isGoHomeFeedEnabled as jest.Mock).mockReturnValue(true);
    (fetchGoHomeFeedRails as jest.Mock).mockResolvedValue({ ads: ['a1'], products: ['p1'], services: ['s1'], stores: ['t1'], providers: ['v1'] });
    (repos.recommendationsRepository.findByIds as jest.Mock).mockResolvedValue(list('ga', 5));
    (repos.productRecommendationsRepository.findByIds as jest.Mock).mockResolvedValue(list('gp', 5));
    (repos.serviceListingRecommendationsRepository.findByIds as jest.Mock).mockResolvedValue(list('gs', 5));
    (repos.storeRecommendationsRepository.findByIds as jest.Mock).mockResolvedValue(list('gst', 5));
    (repos.serviceProviderRecommendationsRepository.findByIds as jest.Mock).mockResolvedValue(list('gpr', 5));
  });
  it('hydrates Go order and skips the Express engines', async () => {
    const f: any = await svc.getHomeFeed({ city: 'c' } as any, undefined, 'u1');
    expect(fetchGoHomeFeedRails).toHaveBeenCalledWith({ userId: 'u1', city: 'c', perType: 24, storeLimit: 6, providerLimit: 6 });
    expect(repos.recommendationsRepository.findByIds).toHaveBeenCalledWith(['a1']);
    expect(R.getMixedRecommendations).not.toHaveBeenCalled();
    expect(f.rails.ads.items).toEqual(list('ga', 5));
    expect(f.rails.providers.items).toEqual(list('gpr', 5));
  });
  it('a Go failure falls back to the Express fan-out', async () => {
    (fetchGoHomeFeedRails as jest.Mock).mockRejectedValue(new Error('go down'));
    const f: any = await svc.getHomeFeed({}, undefined, null);
    expect(R.getMixedRecommendations).toHaveBeenCalled();
    expect(f.rails.ads.items).toEqual(list('a', 5));
    expect(logger.error).toHaveBeenCalled();
  });
  it('city null is passed to Go when there is none', async () => {
    await svc.getHomeFeed({}, undefined, null);
    expect((fetchGoHomeFeedRails as jest.Mock).mock.calls[0][0].city).toBeNull();
  });
});

describe('shadow comparison', () => {
  it('runs after the build with the served ids', async () => {
    (isHomeFeedShadowEnabled as jest.Mock).mockReturnValue(true);
    R.getMixedRecommendations.mockResolvedValue({ ads: [{ id: 'a' }, null, { noid: 1 }, { id: 5 }, 'str'], products: [], services: [] });
    await svc.getHomeFeed({ city: 'c' } as any, undefined, 'u1');
    const arg = (runHomeFeedShadow as jest.Mock).mock.calls[0][0];
    expect(arg.served.ads).toEqual(['a']);
    expect(arg.served.stores).toEqual(['st0', 'st1', 'st2', 'st3', 'st4']);
    expect(arg).toMatchObject({ userId: 'u1', city: 'c', perType: 24, cacheStatus: 'builder' });
    expect(arg.expressDurationMs).toBeGreaterThanOrEqual(0);
  });
  it('is not run when disabled', async () => {
    await svc.getHomeFeed({}, undefined, null);
    expect(runHomeFeedShadow).not.toHaveBeenCalled();
  });
});
