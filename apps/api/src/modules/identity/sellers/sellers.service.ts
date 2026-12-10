import { reportBackgroundFailure } from '../../../shared/jobs/backgroundTask';
import { prisma } from '../../../config/prisma';
import {
  sellersRepository,
  PublicSellerSummary,
  SellerRatingWithRater,
} from './sellers.repository';
import {
  CreateSellerProfileInput,
  UpdateSellerProfileInput,
  CreateRatingInput,
  GetSellerRatingsQuery,
} from './sellers.validation';
import { ConflictError } from '../../../shared/errors/ConflictError';
import { BadRequestError } from '../../../shared/errors/BadRequestError';
import { NotFoundError } from '../../../shared/errors/NotFoundError';
import { ForbiddenError } from '../../../shared/errors/ForbiddenError';
import { withSellerProfileCreationLock } from '../../../shared/locks/sellerLock';
import { usersRepository } from '../users/users.repository';
import { SellerProfile } from '@prisma/client';
import { buildPaginationMeta } from '../../../shared/http/pagination';
import { PaginatedResult } from '../../../shared/types/pagination.types';
import { auditLog, AuditEvent } from '../../../shared/audit/auditLog';
import { blockedUsersService } from '../../trust/blocked-users';
import {
  hidePublicEntities,
  ALL_PUBLIC_LIST_NAMESPACES,
} from '../../../shared/cache/publicListCache';
import { bumpAdsCacheHard } from '../../classifieds/ads/ads.cache.keys';

/**
 * SEC-LEAK-02: payment-method rows stored on SellerProfile.paymentMethods
 * carry accountName + accountNumber (see
 * shared/utils/paymentMethodSchema.ts — e.g. a bank account or Jawwal
 * wallet number). Public payloads may show WHICH rails a seller accepts
 * but must never send the account holder name or number to anonymous
 * clients — the same rule products.service.ts's
 * sanitizePublicProductPaymentMethods enforces on public product reads,
 * service-listings.service.ts / service-providers.service.ts enforce by
 * nulling the field, and users.service.ts's SEC-LEAK-01 enforces on the
 * public /users/:id profile. Keep only the display-safe id/kind/label
 * fields here.
 */
function sanitizePublicPaymentMethods(
  value: unknown
): Array<{ id: string; kind: string; label: string }> {
  if (!Array.isArray(value)) return [];
  return value.flatMap(entry => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return [];
    const row = entry as Record<string, unknown>;
    if (
      typeof row.id !== 'string' ||
      typeof row.kind !== 'string' ||
      typeof row.label !== 'string'
    )
      return [];
    return [{ id: row.id, kind: row.kind, label: row.label }];
  });
}

export const sellersService = {
  createSellerProfile: async (
    userId: string,
    input: CreateSellerProfileInput
  ): Promise<SellerProfile> => {
    // Unlocked pre-check: cheap fast-fail before we even try to take the
    // lock. The authoritative check is the one inside the lock below.
    const existing = await sellersRepository.findByUserId(userId);
    if (existing) {
      throw new ConflictError(
        'You already have a seller profile.',
        'SELLER_PROFILE_ALREADY_EXISTS'
      );
    }

    const user = await usersRepository.findById(userId);
    if (!user) throw new NotFoundError('User not found', 'USER_NOT_FOUND');

    // Eligibility checks happen before any transaction starts — no need
    // to roll back on a plain business-logic rejection.
    if (!user.email) {
      throw new BadRequestError('You need to verify your email before selling.');
    }
    if (!input.agreedToSellerTerms) {
      throw new BadRequestError('You must agree to the seller terms to continue.');
    }

    return withSellerProfileCreationLock(userId, async () => {
      // Authoritative check, now serialized per-user — closes the TOCTOU
      // race the unlocked pre-check above can't close on its own.
      const stillExisting = await sellersRepository.findByUserId(userId);
      if (stillExisting) {
        throw new ConflictError(
          'You already have a seller profile.',
          'SELLER_PROFILE_ALREADY_EXISTS'
        );
      }

      try {
        return await prisma.$transaction(async tx => {
          return sellersRepository.create(tx, userId, {
            displayName: input.displayName ?? user.name,
            bio: input.bio,
            avatarUrl: input.avatarUrl ?? user.avatarUrl ?? undefined,
          });
        });
      } catch (error: any) {
        // Belt-and-suspenders: if a request somehow still raced past both
        // checks above (e.g. a lock TTL edge case), the DB's own @unique
        // constraint on userId is the last line of defense — surfaced as
        // a clean business error, not a raw Prisma P2002 leak.
        if (error?.code === 'P2002') {
          throw new ConflictError(
            'You already have a seller profile.',
            'SELLER_PROFILE_ALREADY_EXISTS'
          );
        }
        throw error;
      }
    });
  },

  getMySellerProfile: async (userId: string): Promise<SellerProfile> => {
    const profile = await sellersRepository.findByUserId(userId);
    if (!profile) throw new NotFoundError('Seller profile not found', 'SELLER_NOT_FOUND');
    return profile;
  },

  updateMySellerProfile: async (
    userId: string,
    input: UpdateSellerProfileInput
  ): Promise<SellerProfile> => {
    const profile = await sellersRepository.findByUserId(userId);
    if (!profile) throw new NotFoundError('Seller profile not found', 'SELLER_NOT_FOUND');
    if (profile.suspended) {
      throw new ForbiddenError('Your seller account has been suspended.', 'SELLER_SUSPENDED');
    }
    return sellersRepository.updateMyProfile(profile.id, {
      displayName: input.displayName,
      bio: input.bio,
      avatarUrl: input.avatarUrl,
      paymentMethods: input.paymentMethods,
    });
  },

  getMyAttention: async (
    userId: string
  ): Promise<{
    adsMissingImages: number;
    productsOutOfStock: number;
    productsMissingImages: number;
    pendingServiceRequests: number;
    hasStore: boolean;
    isProvider: boolean;
  }> => {
    const profile = await sellersRepository.findByUserId(userId);

    const [adsMissingImages, store, provider] = await Promise.all([
      prisma.$queryRaw<[{ c: bigint }]>`
            SELECT COUNT(*)::bigint AS c
            FROM ads
            WHERE "userId" = ${userId}
              AND status = 'ACTIVE'
              AND cardinality(images) = 0
          `.then(rows => Number(rows[0]?.c ?? 0)),
      profile
        ? prisma.storeDetails.findUnique({
            where: { sellerProfileId: profile.id },
            select: { id: true },
          })
        : Promise.resolve(null),
      profile
        ? prisma.serviceProviderDetails.findUnique({
            where: { sellerProfileId: profile.id },
            select: { id: true },
          })
        : Promise.resolve(null),
    ]);

    let productsOutOfStock = 0;
    let productsMissingImages = 0;
    if (store) {
      const [oos, noImg] = await Promise.all([
        prisma.product.count({
          where: { storeId: store.id, status: 'ACTIVE', availability: 'OUT_OF_STOCK' },
        }),
        prisma.$queryRaw<[{ c: bigint }]>`
          SELECT COUNT(*)::bigint AS c
          FROM products
          WHERE "storeId" = ${store.id}
            AND status = 'ACTIVE'
            AND cardinality(images) = 0
        `.then(rows => Number(rows[0]?.c ?? 0)),
      ]);
      productsOutOfStock = oos;
      productsMissingImages = noImg;
    }

    let pendingServiceRequests = 0;
    if (provider) {
      pendingServiceRequests = await prisma.serviceRequest.count({
        where: { listing: { providerId: provider.id }, status: 'PENDING' },
      });
    }

    return {
      adsMissingImages,
      productsOutOfStock,
      productsMissingImages,
      pendingServiceRequests,
      hasStore: Boolean(store),
      isProvider: Boolean(provider),
    };
  },

  // PLAN-P1-4: verification was previously admin-initiated only —
  // an admin had to already know/decide a seller deserved it, with
  // no signal from the seller side that they wanted it. This is the
  // missing self-service half: moves the seller's own profile to
  // PENDING so it surfaces in the admin queue (AdminSellersTable).
  requestSellerVerification: async (userId: string): Promise<SellerProfile> => {
    const profile = await sellersRepository.findByUserId(userId);
    if (!profile) throw new NotFoundError('Seller profile not found', 'SELLER_NOT_FOUND');
    if (profile.suspended) {
      throw new ForbiddenError('Your seller account has been suspended.', 'SELLER_SUSPENDED');
    }
    if (profile.verified) {
      throw new ConflictError('This seller is already verified.', 'SELLER_ALREADY_VERIFIED');
    }
    if (profile.verificationStatus === 'PENDING') {
      throw new ConflictError(
        'A verification request is already pending review.',
        'VERIFICATION_ALREADY_PENDING'
      );
    }
    return sellersRepository.requestVerification(profile.id);
  },

  getPublicSellerProfile: async (
    sellerProfileId: string,
    includeAds = true
  ): Promise<PublicSellerSummary> => {
    const profile = await (includeAds
      ? sellersRepository.findPublicProfile(sellerProfileId)
      : sellersRepository.findPublicSummary(sellerProfileId));
    if (!profile) throw new NotFoundError('Seller not found', 'SELLER_NOT_FOUND');
    // previously returned the profile for
    // any existing sellerProfileId, suspended or not — a suspended
    // seller's storefront stayed fully live at its direct URL even
    // though ads.service.ts's getAdById / products.service.ts's
    // getProductById / service-listings.service.ts's
    // getServiceListingById all treat "suspended seller" as 404 on
    // their own direct-by-id lookups. users.service.ts's getUserById
    // makes the same assumption for its public profile, and its
    // comment explicitly cites sellersService as the model — so the
    // one place it referenced was the one place still missing the
    // check. Treated as 404, same as those four siblings.
    if (profile.suspended) {
      throw new ForbiddenError('This account is blocked or unavailable.', 'PUBLIC_ACCOUNT_BLOCKED');
    }
    const owner = await prisma.user.findUnique({ where: { id: profile.userId }, select: { isActive: true } });
    if (!owner?.isActive) {
      throw new ForbiddenError('This account is blocked or unavailable.', 'PUBLIC_ACCOUNT_BLOCKED');
    }
    // SEC-LEAK-02: this endpoint is PUBLIC (sellers.routes.ts mounts it
    // with no authenticate) and previously returned the full SellerProfile
    // row, including raw paymentMethods with account names/numbers — while
    // every sibling public surface (products, service-listings,
    // service-providers, /users/:id) strips them. Owners still read the
    // full list via the authenticated GET /sellers/me/profile.
    return { ...profile, paymentMethods: sanitizePublicPaymentMethods(profile.paymentMethods) };
  },

  // Called from ads.service.ts's createAd, before any Cloudinary upload,
  // so a request that will be rejected anyway doesn't burn upload cost.
  ensureSellerProfileForAdCreation: async (userId: string): Promise<SellerProfile> => {
    const profile = await sellersRepository.findByUserId(userId);
    if (!profile) {
      throw new BadRequestError('You need to create your seller profile first.');
    }
    // AUDIT-FIX: a suspended seller keeps their profile/history visible
    // (see schema.prisma comment) but is blocked from new writes.
    if (profile.suspended) {
      throw new ForbiddenError('Your seller account has been suspended.', 'SELLER_SUSPENDED');
    }
    return profile;
  },

  createRating: async (
    sellerProfileId: string,
    raterId: string,
    input: CreateRatingInput
  ): Promise<void> => {
    const profile = await sellersRepository.findById(sellerProfileId);
    if (!profile) throw new NotFoundError('Seller not found', 'SELLER_NOT_FOUND');

    // Self-rating guard — a seller can never rate their own profile.
    if (profile.userId === raterId) {
      throw new ForbiddenError(
        'You cannot rate your own seller profile.',
        'CANNOT_RATE_OWN_PROFILE'
      );
    }

    // SECURITY FIX (blocked-user coverage gap): same gap closed on
    // stores.service.ts's createReview / service-reviews.service.ts's
    // createReview — this is the rating path and had
    // the identical hole.
    if (await blockedUsersService.isBlockedEitherDirection(raterId, profile.userId)) {
      throw new ForbiddenError('You cannot rate this seller.', 'USER_BLOCKED');
    }

    if (input.adId) {
      // The rating's transaction anchor must actually belong to the rated
      // seller. Without this check any ad id (including one owned by a
      // different seller) satisfied the (sellerProfileId, raterId, adId)
      // uniqueness tuple, letting one rater stack multiple ratings on the
      // same seller by cycling unrelated ad ids — and attaching ratings to
      // transactions that never involved this seller.
      const ad = await prisma.ad.findUnique({
        where: { id: input.adId },
        select: { userId: true },
      });
      if (!ad || ad.userId !== profile.userId) {
        throw new BadRequestError(
          'This ad does not belong to the rated seller.',
          'RATING_AD_MISMATCH'
        );
      }
    } else {
      // The @@unique([sellerProfileId, raterId, adId]) constraint does NOT
      // dedupe rows where adId is NULL: Postgres treats NULLs as distinct
      // in unique indexes, so the P2002 backstop below never fires for
      // ad-less ratings and one rater could submit unlimited duplicates,
      // skewing averageRating/totalRatings. Enforce the one-rating-per-
      // rater rule for the null-adId case in the service instead.
      const existing = await prisma.sellerRating.findFirst({
        where: { sellerProfileId, raterId, adId: null },
        select: { id: true },
      });
      if (existing) {
        throw new ConflictError(
          'You have already rated this seller.',
          'ALREADY_RATED'
        );
      }
    }

    try {
      await prisma.$transaction(async tx => {
        await sellersRepository.createRating(tx, {
          sellerProfileId,
          raterId,
          adId: input.adId,
          score: input.score,
          comment: input.comment,
        });
      });
    } catch (error: any) {
      // seller_ratings has @@unique([sellerProfileId, raterId, adId]) —
      // this is the DB-level backstop against duplicate ratings for the
      // same seller+deal from the same rater.
      if (error?.code === 'P2002') {
        throw new ConflictError(
          'You have already rated this seller for this transaction.',
          'ALREADY_RATED'
        );
      }
      throw error;
    }
  },

  // TRACK-AD-RATINGS-LIST: mirrors service-reviews.service.ts's
  // getReviewsForSeller / stores.service.ts's getStoreReviews exactly
  // — public (no auth check here, same as those two; sellersRouter's
  // GET /:id/ratings route itself is unauthenticated).
  getSellerRatings: async (
    sellerProfileId: string,
    query: GetSellerRatingsQuery
  ): Promise<PaginatedResult<SellerRatingWithRater>> => {
    const profile = await sellersRepository.findById(sellerProfileId);
    if (!profile) throw new NotFoundError('Seller not found', 'SELLER_NOT_FOUND');
    // SEC-FIX: same gap closed on
    // getPublicSellerProfile just above — this sibling ratings-list
    // endpoint checked existence but never `suspended`, so a suspended
    // seller's ratings stayed publicly readable even after their own
    // profile page started 404ing.
    if (profile.suspended) {
      throw new ForbiddenError('This account is blocked or unavailable.', 'PUBLIC_ACCOUNT_BLOCKED');
    }
    const owner = await prisma.user.findUnique({ where: { id: profile.userId }, select: { isActive: true } });
    if (!owner?.isActive) {
      throw new ForbiddenError('This account is blocked or unavailable.', 'PUBLIC_ACCOUNT_BLOCKED');
    }

    const { ratings, total } = await sellersRepository.findManyRatingsBySellerProfileId(
      sellerProfileId,
      query
    );
    return {
      items: ratings,
      meta: buildPaginationMeta(total, query.page ?? 1, query.limit ?? 20),
    };
  },

  // EPIC 1.1: admin sellers list — the report's finding was that
  // verify/suspend existed with "zero frontend UI" and no way to even
  // discover a seller's id. Mirrors adminService.getAllAds/getAllUsers's
  // shape exactly (skip/take + count in parallel, buildPaginationMeta).
  getAllSellers: async (query: {
    page?: number;
    limit?: number;
    verified?: boolean;
    suspended?: boolean;
    verificationStatus?: 'UNVERIFIED' | 'PENDING' | 'VERIFIED' | 'REJECTED';
    q?: string;
  }) => {
    const { page = 1, limit = 20, verified, suspended, verificationStatus, q } = query;
    const skip = (page - 1) * limit;

    const [items, total] = await Promise.all([
      sellersRepository.findMany({ skip, take: limit, verified, suspended, verificationStatus, q }),
      sellersRepository.count({ verified, suspended, verificationStatus, q }),
    ]);

    return { items, meta: buildPaginationMeta(total, page, limit) };
  },

  setVerification: async (
    sellerProfileId: string,
    verified: boolean,
    adminUserId?: string
  ): Promise<SellerProfile> => {
    const profile = await sellersRepository.findById(sellerProfileId);
    if (!profile) throw new NotFoundError('Seller not found', 'SELLER_NOT_FOUND');
    const updated = await sellersRepository.setVerification(
      sellerProfileId,
      verified,
      profile.verificationStatus
    );

    // EPIC 1.1: this admin action previously left no audit trail at
    // all — every other admin.service.ts mutation (feature/pin/delete
    // ad, activate/deactivate user, change role) calls auditLog, but
    // verifySeller/suspendSeller were added later and missed it.
    auditLog({
      event: AuditEvent.ADMIN_SELLER_VERIFIED,
      userId: adminUserId,
      details: { sellerProfileId, verified },
    }).catch(error =>
      reportBackgroundFailure('apps/api/src/modules/identity/sellers/sellers.service.ts', error)
    );

    return updated;
  },

  // AUDIT-FIX: admin-only. Answers "how do we remove seller status?" —
  // suspension rather than deletion, since SellerProfile is the parent
  // of Ad/SellerRating/ServiceProviderDetails (all onDelete: Cascade)
  // and deleting it would destroy real transaction/rating history.
  // Enforced at every write-gating entry point across the seller,
  // service-provider, and service-listing modules (see
  // ensureSellerProfileForAdCreation above and requireOwnProvider in
  // service-listings.service.ts).
  setSuspension: async (
    sellerProfileId: string,
    suspended: boolean,
    adminUserId?: string,
    reason?: string
  ): Promise<SellerProfile> => {
    const profile = await sellersRepository.findById(sellerProfileId);
    if (!profile) throw new NotFoundError('Seller not found', 'SELLER_NOT_FOUND');
    const updated = await sellersRepository.setSuspension(sellerProfileId, suspended);

    // a suspended seller's ads, products, stores,
    // listings and provider profile are filtered out of every public list
    // (and un-suspending brings them back). None of the caches knew about it,
    // so a suspended seller stayed visible on lists and the homepage until
    // the entries expired. Ads first, then lists + home (home reads through
    // both).
    await bumpAdsCacheHard();
    await hidePublicEntities(...ALL_PUBLIC_LIST_NAMESPACES);

    // EPIC 1.1: same missing-audit-trail gap as setVerification above.
    auditLog({
      event: AuditEvent.ADMIN_SELLER_SUSPENDED,
      userId: adminUserId,
      details: { sellerProfileId, suspended, ...(reason ? { reason } : {}) },
    }).catch(error =>
      reportBackgroundFailure('apps/api/src/modules/identity/sellers/sellers.service.ts', error)
    );

    return updated;
  },
};
