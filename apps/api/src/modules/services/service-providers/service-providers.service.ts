import { reportBackgroundFailure } from '../../../shared/jobs/backgroundTask';
import { prisma } from '../../../config/prisma';
import { ServiceProviderDetails, ServiceListing } from '@prisma/client';
import { uploadServiceProviderLogo } from '../../../config/cloudinary';
import {
  extractCloudinaryPublicId,
  cleanupUploadedImages,
  deleteCloudinaryAsset,
} from '../../../shared/media/cloudinaryHelpers';
import {
  serviceProvidersRepository,
  NearbyServiceProviderRow,
  PublicServiceProviderSummary,
} from './service-providers.repository';
import { serviceListingsRepository } from '../service-listings/service-listings.repository';
import { serviceRequestsRepository } from '../service-requests/service-requests.repository';
import { appointmentsRepository } from '../appointments/appointments.repository';
import { serviceReviewsRepository } from '../service-reviews/service-reviews.repository';
import {
  CreateServiceProviderInput,
  UpdateServiceProviderInput,
  NearbyServiceProvidersQuery,
  GetServiceProvidersQuery,
  ServiceProviderDashboardQuery,
} from './service-providers.validation';
import { ConflictError } from '../../../shared/errors/ConflictError';
import { NotFoundError } from '../../../shared/errors/NotFoundError';
import { ForbiddenError } from '../../../shared/errors/ForbiddenError';
import { BadRequestError } from '../../../shared/errors/BadRequestError';
import { sellersRepository } from '../../identity/sellers/sellers.repository';
import { withServiceProviderCreationLock } from '../../../shared/locks/serviceProviderLock';
import {
  getPaginationParams,
  PaginationMeta,
  buildPaginationMeta,
} from '../../../shared/http/pagination';
import { cachedPublicList } from '../../../shared/cache/publicListCache';
import { invalidateCache } from '../../../shared/cache/serverCacheInvalidation';
import { serviceTypesRepository } from '../service-types/service-types.repository';
import { validateServiceProviderAttributes } from '../service-types/service-types.service';
import { PaginatedResult } from '../../../shared/types/pagination.types';

// ANALYTICS: mirrors stores.service.ts's StoreAnalytics shape (same
// "views / pipeline counts / top items" structure) adapted to what a
// provider actually has instead of a store's followers/promotions —
// pendingRequests/upcomingAppointments are the provider's equivalent
// of "things needing my attention". ServiceRequest.agreedPrice is used
// for the provider revenue KPI; store checkout orders remain a separate
// MarketplaceOrder aggregate and are not folded into the SaleRecord ledger.
export interface ServiceProviderAnalytics {
  totalViews: number;
  activeListings: number;
  pendingRequests: number;
  completedRequests: number;
  fulfillmentRate: number | null;
  upcomingAppointments: number;
  averageRating: number | null;
  reviewCount: number;
  revenue: number;
  topListings: { id: string; title: string; views: number; image: string | null }[];
  /** Window used for completedRequests + revenue; remaining metrics are current or all-time snapshots. */
  period: '7d' | '30d' | 'all';
}

async function getServiceProviderAnalyticsFor(
  sellerProfileId: string,
  providerId: string,
  period: '7d' | '30d' | 'all' = 'all'
): Promise<ServiceProviderAnalytics> {
  // Only terminal request counts and revenue use the selected period.
  // Views, active listings, pending requests, upcoming appointments, ratings,
  // and top listings are current or all-time snapshots and are intentionally
  // not filtered by this date window.
  const since =
    period === '7d'
      ? new Date(Date.now() - 7 * 24 * 60 * 60 * 1000)
      : period === '30d'
        ? new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
        : undefined;

  const [
    listingStats,
    topListings,
    pendingRequests,
    terminalStats,
    revenue,
    upcomingAppointments,
    rating,
  ] = await Promise.all([
    serviceListingsRepository.getStatsByProviderId(providerId),
    serviceListingsRepository.findTopByProviderId(providerId, 5),
    serviceRequestsRepository.countPendingByProviderId(providerId),
    serviceRequestsRepository.countTerminalStatsByProviderId(providerId, since),
    serviceRequestsRepository.sumRevenueByProviderId(providerId, since),
    appointmentsRepository.countUpcomingByProviderId(providerId),
    serviceReviewsRepository.getRatingSummary(sellerProfileId),
  ]);

  const totalTerminal = terminalStats.completed + terminalStats.cancelledOrRejected;

  return {
    totalViews: listingStats.totalViews,
    activeListings: listingStats.activeCount,
    pendingRequests,
    completedRequests: terminalStats.completed,
    fulfillmentRate:
      totalTerminal > 0
        ? Math.round((terminalStats.completed / totalTerminal) * 10000) / 100
        : null,
    upcomingAppointments,
    averageRating: rating.avg,
    reviewCount: rating.count,
    revenue,
    topListings: topListings.map(listing => ({
      id: listing.id,
      title: listing.title,
      views: listing.views,
      image: listing.images[0] ?? null,
    })),
    period,
  };
}

export const serviceProvidersService = {
  // ANALYTICS: owner-only. Resolve seller/provider once, then execute the
  // independent analytics reads concurrently.
  getMyServiceProviderAnalytics: async (
    userId: string,
    period: '7d' | '30d' | 'all' = 'all'
  ): Promise<ServiceProviderAnalytics> => {
    const sellerProfile = await sellersRepository.findByUserId(userId);
    if (!sellerProfile) throw new NotFoundError('Seller profile not found', 'SELLER_NOT_FOUND');

    const provider = await serviceProvidersRepository.findBySellerProfileId(sellerProfile.id);
    if (!provider)
      throw new NotFoundError('Service provider profile not found', 'SERVICE_PROVIDER_NOT_FOUND');

    return getServiceProviderAnalyticsFor(sellerProfile.id, provider.id, period);
  },

  // Workspace overview: aggregate the independent analytics and own-listing
  // reads. Provider identity is already supplied by the authenticated bootstrap
  // payload and is deliberately not duplicated here.
  getMyServiceProviderDashboard: async (
    userId: string,
    query: ServiceProviderDashboardQuery
  ): Promise<{
    analytics: ServiceProviderAnalytics;
    listings: PaginatedResult<ServiceListing>;
  }> => {
    const sellerProfile = await sellersRepository.findByUserId(userId);
    if (!sellerProfile) throw new NotFoundError('Seller profile not found', 'SELLER_NOT_FOUND');

    const provider = await serviceProvidersRepository.findBySellerProfileId(sellerProfile.id);
    if (!provider)
      throw new NotFoundError('Service provider profile not found', 'SERVICE_PROVIDER_NOT_FOUND');

    const [analytics, listingResult] = await Promise.all([
      getServiceProviderAnalyticsFor(sellerProfile.id, provider.id, query.period),
      serviceListingsRepository.findManyByProviderId(provider.id, {
        page: query.page,
        limit: query.limit,
        status: query.status,
        search: query.search,
      }),
    ]);

    return {
      analytics,
      listings: {
        items: listingResult.listings,
        meta: buildPaginationMeta(listingResult.total, query.page, query.limit),
      },
    };
  },

  // services-design.md §1: ServiceProviderDetails is built on top of an
  // existing SellerProfile, never created independently of one — the
  // same "eligibility gate" SellerProfile itself already enforces
  // (email verified, agreed to terms) is inherited for free, so no
  // separate service-specific onboarding check is added here (§16).
  createServiceProvider: async (
    userId: string,
    input: CreateServiceProviderInput
  ): Promise<ServiceProviderDetails> => {
    const sellerProfile = await sellersRepository.findByUserId(userId);
    if (!sellerProfile) {
      throw new BadRequestError('You need a seller profile before becoming a service provider.');
    }
    // AUDIT-FIX: same suspension gate as service-listings.service.ts's
    // requireOwnProvider and sellersService.ensureSellerProfileForAdCreation.
    if (sellerProfile.suspended) {
      throw new ForbiddenError('Your seller account has been suspended.', 'SELLER_SUSPENDED');
    }

    // Unlocked pre-check: cheap fast-fail before taking the lock, mirroring
    // sellersService.createSellerProfile's own pattern.
    const existing = await serviceProvidersRepository.findBySellerProfileId(sellerProfile.id);
    if (existing) {
      throw new ConflictError(
        'You already have a service provider profile.',
        'SERVICE_PROVIDER_ALREADY_EXISTS'
      );
    }

    const created = await withServiceProviderCreationLock(sellerProfile.id, async () => {
      const stillExisting = await serviceProvidersRepository.findBySellerProfileId(
        sellerProfile.id
      );
      if (stillExisting) {
        throw new ConflictError(
          'You already have a service provider profile.',
          'SERVICE_PROVIDER_ALREADY_EXISTS'
        );
      }

      try {
        return await prisma.$transaction(async tx =>
          serviceProvidersRepository.create(tx, sellerProfile.id, {
            businessName: input.businessName,
            businessType: input.businessType,
            logoUrl: input.logoUrl,
            description: input.description,
            serviceAreaCities: input.serviceAreaCities,
            workingHours: input.workingHours,
            contactPhone: input.contactPhone,
            latitude: input.latitude,
            longitude: input.longitude,
          })
        );
      } catch (error: any) {
        // Belt-and-suspenders against the same TOCTOU edge case
        // sellersService guards against — the DB's @unique on
        // sellerProfileId is the last line of defense.
        if (error?.code === 'P2002') {
          throw new ConflictError(
            'You already have a service provider profile.',
            'SERVICE_PROVIDER_ALREADY_EXISTS'
          );
        }
        throw error;
      }
    });
    // The public directory is cached independently from the provider write.
    // Soft-bump after commit so a newly created, available provider can appear
    // without waiting for the ordinary cache TTL.
    await invalidateCache('service-providers', { strength: 'soft' });
    return created;
  },

  getMyServiceTypeProfiles: async (userId: string) => {
    const sellerProfile = await sellersRepository.findByUserId(userId);
    if (!sellerProfile) throw new NotFoundError('Seller profile not found', 'SELLER_NOT_FOUND');
    const provider = await serviceProvidersRepository.findBySellerProfileId(sellerProfile.id);
    if (!provider)
      throw new NotFoundError('Service provider profile not found', 'SERVICE_PROVIDER_NOT_FOUND');
    return serviceProvidersRepository.findServiceTypeProfiles(provider.id);
  },

  updateMyServiceTypeProfile: async (
    userId: string,
    serviceTypeId: string,
    input: { attributes: Record<string, unknown>; isActive?: boolean }
  ) => {
    const sellerProfile = await sellersRepository.findByUserId(userId);
    if (!sellerProfile) throw new NotFoundError('Seller profile not found', 'SELLER_NOT_FOUND');
    if (sellerProfile.suspended)
      throw new ForbiddenError('Your seller account has been suspended.', 'SELLER_SUSPENDED');
    const provider = await serviceProvidersRepository.findBySellerProfileId(sellerProfile.id);
    if (!provider)
      throw new NotFoundError('Service provider profile not found', 'SERVICE_PROVIDER_NOT_FOUND');
    const serviceType = await serviceTypesRepository.findById(serviceTypeId);
    if (!serviceType) throw new NotFoundError('Service type not found', 'SERVICE_TYPE_NOT_FOUND');
    const hasListingForType = await prisma.serviceListing.count({
      where: { providerId: provider.id, serviceTypeId },
    });
    if (!hasListingForType) {
      throw new BadRequestError(
        'Create a service listing for this service type before editing provider-specific fields.',
        'SERVICE_TYPE_NOT_IN_PROVIDER_CATALOG'
      );
    }
    if (!serviceType.isActive && input.isActive !== false) {
      throw new BadRequestError(
        'Inactive service types cannot be enabled for a provider.',
        'SERVICE_TYPE_INVALID'
      );
    }
    await validateServiceProviderAttributes(serviceTypeId, input.attributes, {
      allowInactive: !serviceType.isActive,
      allowInactiveFields: true,
    });
    return serviceProvidersRepository.upsertServiceTypeProfile(
      provider.id,
      serviceTypeId,
      input.attributes as unknown as import('@prisma/client').Prisma.InputJsonValue,
      input.isActive ?? true
    );
  },

  getMyServiceProvider: async (userId: string): Promise<ServiceProviderDetails> => {
    const sellerProfile = await sellersRepository.findByUserId(userId);
    if (!sellerProfile) throw new NotFoundError('Seller profile not found', 'SELLER_NOT_FOUND');

    const details = await serviceProvidersRepository.findBySellerProfileId(sellerProfile.id);
    if (!details)
      throw new NotFoundError('Service provider profile not found', 'SERVICE_PROVIDER_NOT_FOUND');
    return details;
  },

  updateMyServiceProvider: async (
    userId: string,
    input: UpdateServiceProviderInput
  ): Promise<ServiceProviderDetails> => {
    const sellerProfile = await sellersRepository.findByUserId(userId);
    if (!sellerProfile) throw new NotFoundError('Seller profile not found', 'SELLER_NOT_FOUND');

    const details = await serviceProvidersRepository.findBySellerProfileId(sellerProfile.id);
    if (!details)
      throw new NotFoundError('Service provider profile not found', 'SERVICE_PROVIDER_NOT_FOUND');

    const updated = await serviceProvidersRepository.update(details.id, input);
    // UNAVAILABLE providers are excluded from the public directory. Treat this
    // transition as a hard hide, not a soft edit, so a cached page cannot keep
    // advertising the provider while a stale refresh is pending.
    if (updated.availabilityStatus === 'UNAVAILABLE') {
      await invalidateCache('service-providers');
    } else {
      await invalidateCache('service-providers', { strength: 'soft' });
    }
    return updated;
  },

  // Feature-completeness fix: logoUrl was fully supported end-to-end
  // (validated, stored, rendered in ServiceProviderHeader/Card) but had
  // no upload path — the only way to set it was a hand-crafted PATCH
  // with an already-hosted URL. Mirrors storesService.uploadLogo and,
  // one module further back, usersService.uploadAvatar exactly: upload
  // first, persist the URL, clean up whichever side fails.
  uploadLogo: async (
    userId: string,
    file: Express.Multer.File
  ): Promise<ServiceProviderDetails> => {
    const sellerProfile = await sellersRepository.findByUserId(userId);
    if (!sellerProfile) throw new NotFoundError('Seller profile not found', 'SELLER_NOT_FOUND');

    const details = await serviceProvidersRepository.findBySellerProfileId(sellerProfile.id);
    if (!details)
      throw new NotFoundError('Service provider profile not found', 'SERVICE_PROVIDER_NOT_FOUND');

    const { url, publicId } = await uploadServiceProviderLogo(file.buffer);

    try {
      const updated = await serviceProvidersRepository.update(details.id, { logoUrl: url });
      await invalidateCache('service-providers', { strength: 'soft' });
      if (details.logoUrl) {
        const oldPublicId = extractCloudinaryPublicId(details.logoUrl);
        if (oldPublicId) await deleteCloudinaryAsset(oldPublicId, 'image');
      }
      return updated;
    } catch (error) {
      await cleanupUploadedImages([publicId]);
      throw error;
    }
  },

  // BUG FIX: findPublicById only ever fetched the provider row +
  // sellerProfile — never `listings`, even though the frontend's
  // ServiceProviderPublic type (types/service.types.ts) and
  // ServiceProviderListings component have always expected a
  // `listings` array on this response. That mismatch surfaced as a
  // runtime crash on /service-providers/[id] ("Cannot read properties
  // of undefined (reading 'filter')") rather than a compile-time
  // error, since this function's own return type never claimed to
  // include listings in the first place.
  //
  // Only ACTIVE listings are attached — this is the public provider
  // page, so PAUSED/DELETED listings a provider is still managing
  // privately (see getMyServiceListings) have no reason to reach an
  // anonymous visitor. limit: 100 avoids an unbounded fetch for a
  // provider with an unusually large catalog while still comfortably
  // covering the normal case; a provider with more active listings
  // than that is a pagination feature to add later, not a case to
  // silently truncate without any signal today.
  getPublicServiceProvider: async (
    id: string
  ): Promise<
    NonNullable<Awaited<ReturnType<typeof serviceProvidersRepository.findPublicById>>> & {
      listings: ServiceListing[];
    }
  > => {
    const details = await serviceProvidersRepository.findPublicById(id);
    if (!details)
      throw new NotFoundError('Service provider not found', 'SERVICE_PROVIDER_NOT_FOUND');
    // SEC-FIX: same gap products.service.ts's getProductById already
    // closed for suspended-seller products, now also closed on
    // stores.service.ts's getPublicStore — findMany/findNearby above
    // both exclude a suspended seller's provider from every discovery
    // path, but this direct-by-id lookup didn't, so admin-suspending a
    // seller (the only moderation lever this feature has) left their
    // provider page fully live at its direct URL. Treated as 404, same
    // as the other two
    if (details.sellerProfile.suspended) {
      throw new ForbiddenError('This account is blocked or unavailable.', 'PUBLIC_ACCOUNT_BLOCKED');
    }
    const providerOwner = await prisma.user.findUnique({
      where: { id: details.sellerProfile.userId },
      select: { isActive: true },
    });
    if (!providerOwner?.isActive) {
      throw new ForbiddenError('This account is blocked or unavailable.', 'PUBLIC_ACCOUNT_BLOCKED');
    }
    const { listings } = await serviceListingsRepository.findManyByProviderId(id, {
      status: 'ACTIVE',
      limit: 100,
    });
    // Public provider pages must not expose direct contact data, exact geo pins,
    // or seller payment-method configuration. Owners still receive these fields
    // from the authenticated /me endpoint.
    const publicDetails = {
      ...details,
      contactPhone: '',
      latitude: null,
      longitude: null,
      sellerProfile: { ...details.sellerProfile, paymentMethods: null },
    };
    return { ...publicDetails, listings };
  },

  // Home discovery plan (): public city/browse list — thin
  // wrapper mirroring storesService.getStores/productsService.getProducts.
  getServiceProviders: async (
    query: GetServiceProvidersQuery
  ): Promise<{ providers: PublicServiceProviderSummary[]; meta: PaginationMeta }> => {
    // Redis SWR cache; see publicListCache.ts.
    return cachedPublicList('service-providers', query, async () => {
      const { page, limit, skip, take } = getPaginationParams(query.page, query.limit);
      const { rows, total } = await serviceProvidersRepository.findMany(query, skip, take);
      return { providers: rows, meta: buildPaginationMeta(total, page, limit) };
    });
  },

  findNearby: async (
    query: NearbyServiceProvidersQuery
  ): Promise<{ providers: NearbyServiceProviderRow[]; meta: PaginationMeta }> => {
    const { page, limit, skip, take } = getPaginationParams(query.page, query.limit);
    const { rows, total } = await serviceProvidersRepository.findNearby(
      query.lat,
      query.lng,
      query.radius,
      skip,
      take
    );
    return { providers: rows, meta: buildPaginationMeta(total, page, limit) };
  },

  // AUDIT-FIX (#8/#10): this helper was written but never called from
  // anywhere (service-listings.service.ts used the simpler
  // requireOwnProvider, which didn't check availabilityStatus — see
  // createServiceListing there for the fix). Rather than wire up this
  // second, slightly-diverging copy (which duplicates sellerProfile
  // lookup + suspension logic already centralized in
  // service-listings.service.ts's requireOwnProvider), the availability
  // check was inlined at the one real call site and this dead duplicate
  // removed to avoid two authorization implementations drifting apart
  // over time.
};
