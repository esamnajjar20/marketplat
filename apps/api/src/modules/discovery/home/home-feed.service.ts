import { prisma } from '../../../config/prisma';
import { logger } from '../../../shared/observability/logger';
import { homeFeedShortRailTotal } from '../../../shared/observability/metrics';
import {
  resolveOptionalUserId,
  recommendationsService,
} from '../recommendations/recommendations.service';
import { adsService } from '../../classifieds/ads/ads.service';
import { productsService } from '../../commerce/products/products.service';
import { serviceListingsService } from '../../services/service-listings/service-listings.service';
import { storesService } from '../../commerce/stores/stores.service';
import { serviceProvidersService } from '../../services/service-providers/service-providers.service';
import { storeTypesService } from '../../commerce/store-types/store-types.service';
import {
  fetchGoHomeFeedRails,
  isGoHomeFeedEnabled,
} from '../../../shared/go-worker/goRecommendations';
import {
  recommendationsRepository,
  productRecommendationsRepository,
  serviceListingRecommendationsRepository,
  storeRecommendationsRepository,
  serviceProviderRecommendationsRepository,
} from '../recommendations/recommendations.repository';
import { homeService } from './home.service';
import {
  isHomeFeedShadowEnabled,
  runHomeFeedShadow,
} from '../../../shared/go-worker/homeFeedShadow';
import type { GetHomepageQuery } from './home.validation';

// The "مخصص لك" shelf shows the best FOR_YOU_PER_TYPE of each type. The
// per-type rails (ads / products / services) get the whole ranked pool, so
// the client can drop what the shelf already shows and still have a full
// rail left (see frontend lib/homeDedupe.ts). 24 is the validation max.
const FOR_YOU_PER_TYPE = 12;
const RAIL_POOL_PER_TYPE = 24;
/** Below this many items a recommendation rail counts as "short" for monitoring. */
const HOME_RAIL_HEALTHY_MIN = 4;
const STORE_RAIL_LIMIT = 6;
const PROVIDER_RAIL_LIMIT = 6;

type RailSource = 'city' | 'general';

const settle = async <T>(name: string, run: () => Promise<T>): Promise<T | null> => {
  try {
    return await run();
  } catch (error) {
    logger.error(`[home/feed] section "${name}" failed`, error);
    return null;
  }
};

/**
 * A rail that comes back nearly empty used to be invisible (it just rendered
 * a one-card shelf). Surface it: a log line with the counts for diagnosis and
 * a counter for alerting. Small catalogs legitimately trigger this, so look
 * at the personalized=true series and the log context together.
 */
function reportShortRails(
  rails: { ads: unknown[] | null; products: unknown[] | null; services: unknown[] | null },
  ctx: { userId: string | null; city: string | null }
): void {
  const counts = {
    ads: rails.ads?.length ?? 0,
    products: rails.products?.length ?? 0,
    services: rails.services?.length ?? 0,
  };
  const personalized = String(Boolean(ctx.userId));
  const short = (Object.keys(counts) as Array<keyof typeof counts>).filter(
    rail => rails[rail] !== null && counts[rail] < HOME_RAIL_HEALTHY_MIN
  );
  if (short.length === 0) return;

  for (const rail of short) homeFeedShortRailTotal.inc({ rail, personalized });
  logger.warn('[home/feed] short recommendation rail', {
    short,
    counts,
    city: ctx.city,
    personalized: ctx.userId !== null,
    userId: ctx.userId,
  });
}

/**
 * One logical homepage read. The browser makes one HTTP request; the backend
 * fans out internally in parallel and reuses the mixed recommendation result
 * for both the "مخصص لك" shelf and the individual ads/products/services rails.
 *
 * The city is a ranking priority, never a hard filter. Recommendation engines
 * already backfill from the general marketplace when the selected city is
 * sparse.
 */
export const homeFeedService = {
  getHomeFeed: async (
    query: GetHomepageQuery,
    authHeader: string | undefined,
    userIdOverride?: string | null
  ) => {
    const feedStarted = Date.now();
    const userId =
      userIdOverride !== undefined ? userIdOverride : resolveOptionalUserId(authHeader);

    // three distinct states are possible now —
    //   query.city === undefined → no param sent (fall back to profile)
    //   query.city === '__ALL__'  → user explicitly chose "all cities"
    //   query.city === 'غزة'      → specific city
    // Without this distinction, a signed-in user picking "كل المدن" was
    // silently reset to their profile city by the fallback below.
    const EXPLICIT_ALL = '__ALL__';
    const isExplicitAll = query.city === EXPLICIT_ALL;
    let city: string | undefined = isExplicitAll ? undefined : query.city;

    if (!isExplicitAll && !city && userId) {
      try {
        const user = await prisma.user.findUnique({
          where: { id: userId },
          select: { city: true },
        });
        city = user?.city?.trim() || undefined;
      } catch (error) {
        logger.error('[home/feed] failed to resolve profile city', { error, userId });
      }
    }

    const effectiveQuery: GetHomepageQuery = city ? { city } : {};

    // Item 13 PR B: Go-first cutover. Go ranks all five rails (same
    // handler the shadow validated), Express hydrates by ID in Go's
    // order — serialization stays byte-identical. A null/malformed Go
    // rail throws inside settle() and lands on the full Express fan-out
    // below. Rollback: flip the env flag off.
    const goRails = isGoHomeFeedEnabled()
      ? await settle('goFeedRails', async () => {
          const ranked = await fetchGoHomeFeedRails({
            userId,
            city: city ?? null,
            perType: RAIL_POOL_PER_TYPE,
            storeLimit: STORE_RAIL_LIMIT,
            providerLimit: PROVIDER_RAIL_LIMIT,
          });
          return {
            ads: await recommendationsRepository.findByIds(ranked.ads),
            products: await productRecommendationsRepository.findByIds(ranked.products),
            services: await serviceListingRecommendationsRepository.findByIds(ranked.services),
            stores: await storeRecommendationsRepository.findByIds(ranked.stores),
            providers: await serviceProviderRecommendationsRepository.findByIds(ranked.providers),
          };
        })
      : null;

    const [base, mixed, stores, providers, storeTypes] = goRails
      ? [
          await settle('bootstrap', () => homeService.getHomepageBootstrap(effectiveQuery)),
          { ads: goRails.ads, products: goRails.products, services: goRails.services },
          goRails.stores,
          goRails.providers,
          await settle('storeTypes', () => storeTypesService.getActive()),
        ]
      : await Promise.all([
      settle('bootstrap', () => homeService.getHomepageBootstrap(effectiveQuery)),
      settle('recommendations', () =>
        recommendationsService.getMixedRecommendations(
          { limit: RAIL_POOL_PER_TYPE, ...effectiveQuery },
          authHeader,
          userId
        )
      ),
      settle('stores', () =>
        recommendationsService.getStoreRecommendations(
          { limit: STORE_RAIL_LIMIT, ...effectiveQuery },
          authHeader,
          userId
        )
      ),
      settle('providers', () =>
        recommendationsService.getServiceProviderRecommendations(
          { limit: PROVIDER_RAIL_LIMIT, ...effectiveQuery },
          authHeader,
          userId
        )
      ),
      settle('storeTypes', () => storeTypesService.getActive()),
      ]);

    if (!base && !mixed && !stores && !providers && !storeTypes) {
      throw new Error('Home feed: all sections failed');
    }

    const needsEntityFallbacks = !mixed || !stores || !providers;
    const [fallbackAds, fallbackProducts, fallbackServices, fallbackStores, fallbackProviders] =
      needsEntityFallbacks
        ? await Promise.all([
            !mixed?.ads
              ? settle('fallbackAds', () =>
                  adsService.getAds({
                    limit: 8,
                    sortBy: 'createdAt',
                    sortOrder: 'desc',
                    ...(city ? { city } : {}),
                  })
                )
              : Promise.resolve(null),
            !mixed?.products
              ? settle('fallbackProducts', () =>
                  productsService.getProducts({
                    limit: 8,
                    sortBy: 'createdAt',
                    sortOrder: 'desc',
                    ...(city ? { city } : {}),
                  })
                )
              : Promise.resolve(null),
            !mixed?.services
              ? settle('fallbackServices', () =>
                  serviceListingsService.getServiceListings({
                    limit: 8,
                    sortBy: 'createdAt',
                    sortOrder: 'desc',
                    ...(city ? { city } : {}),
                  })
                )
              : Promise.resolve(null),
            !stores
              ? settle('fallbackStores', () =>
                  storesService.getStores({ limit: 6, ...(city ? { city } : {}) })
                )
              : Promise.resolve(null),
            !providers
              ? settle('fallbackProviders', () =>
                  serviceProvidersService.getServiceProviders({
                    limit: 6,
                    ...(city ? { city } : {}),
                  })
                )
              : Promise.resolve(null),
          ])
        : [null, null, null, null, null];

    const fallbackAdItems = fallbackAds?.items ?? [];
    const fallbackProductItems = fallbackProducts?.items ?? [];
    const fallbackServiceItems = fallbackServices?.items ?? [];
    const fallbackStoreItems = fallbackStores?.stores ?? [];
    const fallbackProviderItems = fallbackProviders?.providers ?? [];

    const ads = mixed?.ads ?? fallbackAdItems;
    const products = mixed?.products ?? fallbackProductItems;
    const services = mixed?.services ?? fallbackServiceItems;
    const storeItems = stores ?? fallbackStoreItems;
    const providerItems = providers ?? fallbackProviderItems;
    const source: RailSource = city ? 'city' : 'general';

    // Only judge rails that came from the recommendation engine: when a rail
    // is the createdAt fallback the failure is already logged by settle().
    if (mixed) {
      reportShortRails(
        { ads: mixed.ads, products: mixed.products, services: mixed.services },
        { userId, city: city ?? null }
      );
    }

    // Item 13 PR A shadow: AFTER the feed payload is built, compare the
    // served rails against the Go feed-rails handler. Only runs on a cache
    // build (a HIT never re-enters this service), so cacheStatus is logged
    // as "builder"; fire-and-forget — see homeFeedShadow.ts.
    if (isHomeFeedShadowEnabled()) {
      const pickIds = (items: ReadonlyArray<unknown>): string[] =>
        items
          .map(item =>
            item && typeof item === 'object' ? (item as { id?: unknown }).id : undefined
          )
          .filter((id): id is string => typeof id === 'string');
      void runHomeFeedShadow({
        userId,
        city: city ?? null,
        perType: RAIL_POOL_PER_TYPE,
        storeLimit: STORE_RAIL_LIMIT,
        providerLimit: PROVIDER_RAIL_LIMIT,
        served: {
          ads: pickIds(ads),
          products: pickIds(products),
          services: pickIds(services),
          stores: pickIds(storeItems),
          providers: pickIds(providerItems),
        },
        cacheStatus: 'builder',
        expressDurationMs: Date.now() - feedStarted,
      });
    }

    return {
      meta: {
        city: city ?? null,
        citySource:
          query.city && !isExplicitAll ? 'browse' : city && !query.city ? 'profile' : 'none',
        personalized: Boolean(userId),
        explicitAll: isExplicitAll,
      },
      bootstrap: {
        categories: base?.categories ?? { ads: null, products: null, services: null },
        storeTypes: storeTypes ?? [],
        stats: base?.stats ?? null,
      },
      featured: {
        carousel: base?.featuredCarousel ?? { ads: null, products: null, stores: null },
      },
      rails: {
        forYou: {
          ads: ads.slice(0, FOR_YOU_PER_TYPE),
          products: products.slice(0, FOR_YOU_PER_TYPE),
          services: services.slice(0, FOR_YOU_PER_TYPE),
        },
        ads: { items: ads, source },
        products: { items: products, source },
        services: { items: services, source },
        stores: { items: storeItems, source },
        providers: { items: providerItems, source },
      },
    };
  },
};

export type HomeFeedResult = Awaited<ReturnType<typeof homeFeedService.getHomeFeed>>;
