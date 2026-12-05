import { reportBackgroundFailure } from '../../../shared/jobs/backgroundTask';
import { viewsBuffer } from '../../../shared/buffers/viewsBuffer';
import { prisma } from '../../../config/prisma';
import { FavoriteEntityType, FollowTargetType, MarketplaceOrderStatus } from '@prisma/client';
import { StoreDetails, Prisma } from '@prisma/client';
import { uploadStoreLogo, uploadStoreCover } from '../../../config/cloudinary';
import {
  extractCloudinaryPublicId,
  cleanupUploadedImages,
  deleteCloudinaryAsset,
} from '../../../shared/media/cloudinaryHelpers';
import {
  storesRepository,
  StoreWithSeller,
  StoreWithSellerAndCounts,
  StoreDirectoryRow,
} from './stores.repository';
import { storeFollowersRepository, StoreFollowerWithStore } from './store-followers.repository';
import { followsRepository } from '../../engagement/follows/follows.repository';
import { storeReviewsRepository, StoreReviewWithRater } from './store-reviews.repository';
import { promotionsRepository } from '../promotions/promotions.repository';
import { productsRepository } from '../products/products.repository';
import { generateStoreSlug, withSlugSuffix } from '../../../shared/utils/slugify';
import {
  CreateStoreInput,
  UpdateStoreInput,
  GetStoresQuery,
  UpdateStoreStatusInput,
  UpdateStorePlanInput,
  CreateStoreReviewInput,
  GetStoreReviewsQuery,
  AdminGetStoresQuery,
  UpdateStoreTypeInput,
} from './stores.validation';
import { ConflictError } from '../../../shared/errors/ConflictError';
import { NotFoundError } from '../../../shared/errors/NotFoundError';
import { ForbiddenError } from '../../../shared/errors/ForbiddenError';
import { BadRequestError } from '../../../shared/errors/BadRequestError';
import { sellersRepository } from '../../identity/sellers/sellers.repository';
import { blockedUsersService } from '../../trust/blocked-users';
import { withStoreCreationLock } from '../../../shared/locks/storeLock';
import { auditLog, AuditEvent } from '../../../shared/audit/auditLog';
import { activityService, activityTemplates } from '../../engagement/activity';
import { PaginationMeta, buildPaginationMeta } from '../../../shared/http/pagination';
import { PaginatedResult } from '../../../shared/types/pagination.types';
import { cachedPublicList } from '../../../shared/cache/publicListCache';
import { invalidateCache } from '../../../shared/cache/serverCacheInvalidation';
import { isOpenAt } from '../../../shared/utils/marketTime';
import { isPrismaError } from '../../../shared/db/prismaErrors';
import { storeTypesRepository } from '../store-types/store-types.repository';
import { storeTypeFieldsService } from '../store-types/store-type-fields.service';
import { badgesService } from '../../engagement/badges/badges.service';
import { favoritesRepository } from '../../engagement/favorites/favorites.repository';
import { requireStoreAccess } from './store-members.service';

/** Bump when the public store-list response projection changes.
 * A new key prevents Redis from serving an older, wider cached payload.
 */
const STORE_DIRECTORY_CACHE_VERSION = 2;

// STORE-HOURS: derives a live open/closed flag from workingHours.
// (audit H2): this used the *server's* local clock
// (getDay/getHours), so on a UTC host the badge was off by 2–3h, and
// overnight windows (18:00–02:00) always read "closed". Evaluation now
// happens in market time (Asia/Gaza) via shared/utils/marketTime.
// Returns null (render nothing) rather than false when workingHours
// hasn't been set at all, so "unknown" isn't shown as "closed".
const computeIsOpen = (workingHours: Prisma.JsonValue | null): boolean | null =>
  isOpenAt(workingHours);

// Staff settings responses deliberately expose only editable store fields;
// never serialize the StoreAccess row (which also carries owner relations).
type ManagedStoreSettingsView = Pick<
  StoreDetails,
  | 'id'
  | 'name'
  | 'description'
  | 'city'
  | 'address'
  | 'phone'
  | 'logoUrl'
  | 'coverImageUrl'
  | 'workingHours'
  | 'latitude'
  | 'longitude'
>;
const toManagedStoreSettingsView = (store: StoreDetails): ManagedStoreSettingsView => ({
  id: store.id,
  name: store.name,
  description: store.description,
  city: store.city,
  address: store.address,
  phone: store.phone,
  logoUrl: store.logoUrl,
  coverImageUrl: store.coverImageUrl,
  workingHours: store.workingHours,
  latitude: store.latitude,
  longitude: store.longitude,
});

// STORE-SLUG: bounded collision-retry — findBySlug then insert, not a
// unique-constraint catch-and-retry, so the same helper can be reused
// by both createStore (fresh insert) and any future rename flow
// without needing to inspect a Prisma error's target field to tell a
// slug collision apart from the sellerProfileId one-store-per-seller
// constraint. 5 attempts is generous: collisions only happen when two
// stores share an identical name, and each retry adds 4 random chars
// (36^4 ≈ 1.7M combinations).
const generateUniqueSlug = async (name: string): Promise<string> => {
  const base = generateStoreSlug(name);
  let candidate = base;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const existing = await storesRepository.findBySlug(candidate);
    if (!existing) return candidate;
    candidate = withSlugSuffix(base);
  }
  // Last resort: a slug is still required to proceed. Vanishingly
  // unlikely to be reached (see combinations above).
  return withSlugSuffix(base);
};

export type StorePublicView = StoreWithSellerAndCounts & { isOpen: boolean | null };

const findPublicStoreView = async (idOrSlug: string): Promise<StorePublicView> => {
  const store =
    (await storesRepository.findPublicById(idOrSlug)) ??
    (await storesRepository.findPublicBySlug(idOrSlug));
  if (!store) throw new NotFoundError('Store not found', 'STORE_NOT_FOUND');
  if (store.status !== 'ACTIVE') {
    throw new NotFoundError('Store not found', 'STORE_NOT_FOUND');
  }
  if (store.sellerProfile.suspended) {
    throw new ForbiddenError('This account is blocked or unavailable.', 'PUBLIC_ACCOUNT_BLOCKED');
  }
  const storeOwner = await prisma.user.findUnique({
    where: { id: store.sellerProfile.userId },
    select: { isActive: true },
  });
  if (!storeOwner?.isActive) {
    throw new ForbiddenError('This account is blocked or unavailable.', 'PUBLIC_ACCOUNT_BLOCKED');
  }
  return { ...store, isOpen: computeIsOpen(store.workingHours) };
};

const recordPublicStoreView = (storeId: string): void => {
  // Store views share the same Redis counter buffer as ads, products, and services.
  // The counter is derived telemetry; store visibility and access checks remain synchronous.
  void viewsBuffer.increment('STORE', storeId);
};

export interface StoreAnalytics {
  views: number;
  followers: number;
  newFollowers7d: number;
  newFollowers30d: number;
  activeProducts: number;
  activePromotions: number;
  promotionUses: number;
  orders: {
    totalCount: number;
    byStatus: Record<MarketplaceOrderStatus, number>;
    nonCancelledValueByCurrency: { currency: string; total: number }[];
    deliveredValueByCurrency: { currency: string; total: number }[];
  };
  topProducts: { id: string; name: string; views: number; image: string | null }[];
}

/**
 * Aggregated read for the public store page. Defined outside the service
 * object to keep module dependencies straightforward while reusing the
 * exact public-store visibility and view-count behavior.
 */
async function getPublicStorePageData(idOrSlug: string, viewerId?: string, trackView = false) {
  const store = await findPublicStoreView(idOrSlug);
  if (trackView) recordPublicStoreView(store.id);
  const [badges, viewer] = await Promise.all([
    badgesService.getStoreBadgesForRecord(store),
    viewerId
      ? Promise.all([
          followsRepository.find(viewerId, FollowTargetType.STORE, store.id).then(Boolean),
          favoritesRepository
            .findByUserAndEntity(viewerId, FavoriteEntityType.STORE, store.id)
            .then(Boolean),
        ]).then(([isFollowing, isFavorited]) => ({ isFollowing, isFavorited }))
      : Promise.resolve(null),
  ]);

  return { store, badges, viewer };
}

// Same "extension on SellerProfile" entry point service-listings.service.ts's
// requireOwnProvider plays for services — every write in this module goes
// through this first.
const requireOwnStore = async (userId: string): Promise<StoreDetails> => {
  const sellerProfile = await sellersRepository.findByUserId(userId);
  if (!sellerProfile) throw new BadRequestError('You need a seller profile first.');

  if (sellerProfile.suspended) {
    throw new ForbiddenError('Your seller account has been suspended.', 'SELLER_SUSPENDED');
  }

  const store = await storesRepository.findBySellerProfileId(sellerProfile.id);
  if (!store) {
    throw new BadRequestError('You need to create your store first.');
  }
  if (store.status === 'BLOCKED') {
    throw new ForbiddenError('This store is blocked and cannot be managed.', 'STORE_BLOCKED');
  }
  return store;
};

export const storesService = {
  // Store is built on top of an existing SellerProfile, never created
  // independently of one — same eligibility gate (email verified,
  // agreed to seller terms) SellerProfile itself already enforces is
  // inherited for free, mirroring createServiceProvider.
  createStore: async (userId: string, input: CreateStoreInput): Promise<StoreDetails> => {
    const sellerProfile = await sellersRepository.findByUserId(userId);
    if (!sellerProfile) {
      throw new BadRequestError('You need a seller profile before opening a store.');
    }
    if (sellerProfile.suspended) {
      throw new ForbiddenError('Your seller account has been suspended.', 'SELLER_SUSPENDED');
    }

    const existing = await storesRepository.findBySellerProfileId(sellerProfile.id);
    if (existing) {
      throw new ConflictError('You already have a store.', 'STORE_ALREADY_EXISTS');
    }

    const store = await withStoreCreationLock(sellerProfile.id, async () => {
      const stillExisting = await storesRepository.findBySellerProfileId(sellerProfile.id);
      if (stillExisting) {
        throw new ConflictError('You already have a store.', 'STORE_ALREADY_EXISTS');
      }

      const slug = await generateUniqueSlug(input.name);
      const storeType = await storeTypesRepository.findById(input.storeTypeId ?? 'st_general');
      if (!storeType) throw new BadRequestError('Store type not found', 'STORE_TYPE_NOT_FOUND');
      if (!storeType.isActive)
        throw new BadRequestError('Store type is inactive', 'STORE_TYPE_INACTIVE');
      const attributes = await storeTypeFieldsService.validateAttributes(
        storeType.id,
        input.attributes,
        true
      );

      try {
        return await prisma.$transaction(async tx =>
          storesRepository.create(tx, sellerProfile.id, {
            name: input.name,
            slug,
            description: input.description,
            city: input.city,
            address: input.address,
            phone: input.phone,
            logoUrl: input.logoUrl,
            coverImageUrl: input.coverImageUrl,
            latitude: input.latitude,
            longitude: input.longitude,
            workingHours: input.workingHours as Prisma.InputJsonValue | undefined,
            storeTypeId: storeType.id,
            ...(attributes !== null ? { attributes: attributes as Prisma.InputJsonValue } : {}),
          })
        );
      } catch (error: any) {
        if (error?.code === 'P2002') {
          throw new ConflictError('You already have a store.', 'STORE_ALREADY_EXISTS');
        }
        throw error;
      }
    });

    // Gap #10: fire-and-forget, see activityService.record()'s own doc
    // comment — runs after the lock has released and the transaction
    // has committed, never awaited inline with either.
    activityService.record({ userId, ...activityTemplates.storeCreated(store.id, store.name) });

    return store;
  },

  getMyStore: async (userId: string): Promise<StoreDetails> => {
    const sellerProfile = await sellersRepository.findByUserId(userId);
    if (!sellerProfile) throw new NotFoundError('Seller profile not found', 'SELLER_NOT_FOUND');

    const store = await storesRepository.findBySellerProfileId(sellerProfile.id);
    if (!store) throw new NotFoundError('Store not found', 'STORE_NOT_FOUND');
    return store;
  },

  // UNIFY-PAYMENTS-STORES: no paymentMethods handling here anymore —
  // UpdateStoreInput no longer carries that field (see
  // stores.validation.ts), so `input` forwards straight through.
  getManagedStoreSettings: async (
    userId: string,
    storeId: string
  ): Promise<ManagedStoreSettingsView> => {
    const access = await requireStoreAccess(userId, storeId, 'manageStoreSettings');
    return toManagedStoreSettingsView(access.store);
  },

  updateManagedStoreSettings: async (
    userId: string,
    storeId: string,
    input: UpdateStoreInput
  ): Promise<ManagedStoreSettingsView> => {
    const access = await requireStoreAccess(userId, storeId, 'manageStoreSettings');
    const store = access.store;
    const updated = await storesRepository.update(store.id, input);
    await invalidateCache('stores', { strength: 'soft' });
    activityService.record({ userId, ...activityTemplates.storeUpdated(updated.id, updated.name) });
    return toManagedStoreSettingsView(updated);
  },

  uploadManagedLogo: async (
    userId: string,
    storeId: string,
    file: Express.Multer.File
  ): Promise<ManagedStoreSettingsView> => {
    const access = await requireStoreAccess(userId, storeId, 'manageStoreSettings');
    const store = access.store;
    const { url, publicId } = await uploadStoreLogo(file.buffer);
    let updated: StoreDetails;
    try {
      // Compensate only while the database still points at the old asset.
      updated = await storesRepository.update(store.id, { logoUrl: url });
    } catch (error) {
      await cleanupUploadedImages([publicId]);
      throw error;
    }

    // From this point on the new asset is committed and must never be deleted
    // because an ancillary cache invalidation or old-asset cleanup failed.
    await invalidateCache('stores', { strength: 'soft' }).catch(error =>
      reportBackgroundFailure('stores.uploadManagedLogo.cache-invalidation', error)
    );
    if (store.logoUrl) {
      const oldPublicId = extractCloudinaryPublicId(store.logoUrl);
      if (oldPublicId) {
        await deleteCloudinaryAsset(oldPublicId, 'image').catch(error =>
          reportBackgroundFailure('stores.uploadManagedLogo.old-asset-cleanup', error)
        );
      }
    }
    return toManagedStoreSettingsView(updated);
  },

  uploadManagedCover: async (
    userId: string,
    storeId: string,
    file: Express.Multer.File
  ): Promise<ManagedStoreSettingsView> => {
    const access = await requireStoreAccess(userId, storeId, 'manageStoreSettings');
    const store = access.store;
    const { url, publicId } = await uploadStoreCover(file.buffer);
    let updated: StoreDetails;
    try {
      // Compensate only while the database still points at the old asset.
      updated = await storesRepository.update(store.id, { coverImageUrl: url });
    } catch (error) {
      await cleanupUploadedImages([publicId]);
      throw error;
    }

    // The replacement is committed; failures in cache/old-asset cleanup are
    // observable but must not roll back the user-visible success or delete it.
    await invalidateCache('stores', { strength: 'soft' }).catch(error =>
      reportBackgroundFailure('stores.uploadManagedCover.cache-invalidation', error)
    );
    if (store.coverImageUrl) {
      const oldPublicId = extractCloudinaryPublicId(store.coverImageUrl);
      if (oldPublicId) {
        await deleteCloudinaryAsset(oldPublicId, 'image').catch(error =>
          reportBackgroundFailure('stores.uploadManagedCover.old-asset-cleanup', error)
        );
      }
    }
    return toManagedStoreSettingsView(updated);
  },

  updateMyStore: async (userId: string, input: UpdateStoreInput): Promise<StoreDetails> => {
    const store = await requireOwnStore(userId);

    if (input.storeTypeId && input.storeTypeId !== store.storeTypeId) {
      if (store.status !== 'PENDING') {
        throw new BadRequestError(
          'Store type can only be changed while the store is pending.',
          'STORE_TYPE_CHANGE_NOT_ALLOWED'
        );
      }
      const storeType = await storeTypesRepository.findById(input.storeTypeId);
      if (!storeType) throw new BadRequestError('Store type not found', 'STORE_TYPE_NOT_FOUND');
      if (!storeType.isActive)
        throw new BadRequestError('Store type is inactive', 'STORE_TYPE_INACTIVE');
      const attributes = await storeTypeFieldsService.validateAttributes(
        storeType.id,
        input.attributes ?? store.attributes,
        true
      );
      if (attributes !== null) (input as any).attributes = attributes;
    } else if (input.attributes !== undefined) {
      const attributes = await storeTypeFieldsService.validateAttributes(
        store.storeTypeId,
        input.attributes,
        false
      );
      (input as any).attributes = attributes;
    }

    const updated = await storesRepository.update(store.id, {
      ...input,
      ...(input.attributes !== undefined
        ? { attributes: input.attributes as Prisma.InputJsonValue }
        : {}),
    });
    await invalidateCache('stores', { strength: 'soft' });

    // Gap #10: fire-and-forget, see createStore's own comment above.
    activityService.record({ userId, ...activityTemplates.storeUpdated(updated.id, updated.name) });

    return updated;
  },

  // Feature-completeness fix: logoUrl/coverImageUrl were fully
  // supported end-to-end by createStore/updateStore (validated, stored,
  // rendered in StoreHeader/StoreCard/MyStoreCard) but had no upload
  // path anywhere — the only way to set either was a hand-crafted PATCH
  // with an already-hosted URL. Follows usersService.uploadAvatar's
  // exact pattern: upload first, persist the URL, clean up whichever
  // side fails.
  uploadLogo: async (userId: string, file: Express.Multer.File): Promise<StoreDetails> => {
    const store = await requireOwnStore(userId);
    const { url, publicId } = await uploadStoreLogo(file.buffer);

    try {
      const updated = await storesRepository.update(store.id, { logoUrl: url });
      await invalidateCache('stores', { strength: 'soft' });
      if (store.logoUrl) {
        const oldPublicId = extractCloudinaryPublicId(store.logoUrl);
        if (oldPublicId) await deleteCloudinaryAsset(oldPublicId, 'image');
      }
      return updated;
    } catch (error) {
      await cleanupUploadedImages([publicId]);
      throw error;
    }
  },

  uploadCover: async (userId: string, file: Express.Multer.File): Promise<StoreDetails> => {
    const store = await requireOwnStore(userId);
    const { url, publicId } = await uploadStoreCover(file.buffer);

    try {
      const updated = await storesRepository.update(store.id, { coverImageUrl: url });
      await invalidateCache('stores', { strength: 'soft' });
      if (store.coverImageUrl) {
        const oldPublicId = extractCloudinaryPublicId(store.coverImageUrl);
        if (oldPublicId) await deleteCloudinaryAsset(oldPublicId, 'image');
      }
      return updated;
    } catch (error) {
      await cleanupUploadedImages([publicId]);
      throw error;
    }
  },

  // STORE-SLUG: `idOrSlug` tries the cuid `id` lookup first (cheap PK
  // hit), then falls back to `slug` — so existing bookmarked/shared
  // /stores/:id links never break, while new shares can use the
  // friendlier slug. Same NotFoundError/status gate as before either
  // way.
  getPublicStore: async (idOrSlug: string): Promise<StorePublicView> => {
    const store = await findPublicStoreView(idOrSlug);
    // Public detail GET owns the visit counter. The header aggregate does not
    // increment by default because the Server Component already fetched it.
    recordPublicStoreView(store.id);
    return store;
  },

  getPublicStorePageData,

  getStores: async (
    query: GetStoresQuery
  ): Promise<{ stores: StoreDirectoryRow[]; meta: PaginationMeta }> => {
    const { page = 1, limit = 20 } = query;
    // Redis SWR cache; see publicListCache.ts.
    return cachedPublicList(
      'stores',
      { ...query, __projectionVersion: STORE_DIRECTORY_CACHE_VERSION },
      async () => {
        const { stores, total } = await storesRepository.findMany(query);
        return { stores, meta: buildPaginationMeta(total, page, limit) };
      }
    );
  },

  getFeaturedStores: async (params: {
    limit: number;
    city?: string;
  }): Promise<{ stores: StoreDirectoryRow[]; meta: PaginationMeta }> => {
    const { limit, city } = params;
    return cachedPublicList(
      'stores',
      { __op: 'featured', __projectionVersion: STORE_DIRECTORY_CACHE_VERSION, limit, city },
      async () => {
        const { stores, total } = await storesRepository.findFeatured({ limit, city });
        return {
          stores,
          meta: buildPaginationMeta(total, 1, limit),
        };
      }
    );
  },

  // FEAT-REPORT-USER-STORE: facade for cross-module use (reportsService),
  // same pattern as ads.service.ts's findAdForReference — returns the
  // store without side effects, so reportsService can validate a
  // targetId=STORE report points at a real store without importing
  // storesRepository directly. Includes sellerProfile (not just the bare
  // store row) because reportsService needs sellerProfile.userId to
  // resolve "who owns this store" for its self-report check — a store
  // has no userId column of its own, only sellerProfileId.
  findStoreForReference: async (storeId: string): Promise<StoreWithSeller | null> => {
    return storesRepository.findActiveByIdWithSeller(storeId);
  },

  // Admin directory — see audit report issue #1: PENDING stores had no
  // endpoint to even list them for approval, so createStore's required
  // admin approval step was unreachable. Mirrors sellersService.getAllSellers.
  getAllStores: async (
    query: AdminGetStoresQuery
  ): Promise<{ stores: StoreWithSeller[]; meta: PaginationMeta }> => {
    const { page = 1, limit = 20, status, q, featureRequested } = query;
    const skip = (page - 1) * limit;
    const { stores, total } = await storesRepository.findManyForAdmin({
      skip,
      take: limit,
      status,
      q,
      featureRequested: featureRequested === true,
    });
    return { stores, meta: buildPaginationMeta(total, page, limit) };
  },

  // Admin-only: PENDING → ACTIVE (approve) or → BLOCKED. Mirrors
  // sellersService's verify/suspend admin actions.
  updateStoreStatus: async (
    id: string,
    input: UpdateStoreStatusInput,
    adminUserId: string
  ): Promise<StoreDetails> => {
    const store = await storesRepository.findById(id);
    if (!store) throw new NotFoundError('Store not found', 'STORE_NOT_FOUND');
    const updated = await storesRepository.updateStatus(id, input.status);
    // A store leaving ACTIVE (BLOCKED) must vanish from lists + homepage now;
    // approving (→ ACTIVE) is covered by the same bump.
    await invalidateCache('stores');

    // AUDIT-FIX (issue #10 follow-up): this admin action wrote no audit
    // trail at all — same gap sellersService.setVerification/setSuspension
    // closed for ADMIN_SELLER_VERIFIED/SUSPENDED. adminUserId is required
    // () so a future caller can't silently forget to pass it
    // and lose the audit trail — the type system enforces what used to
    // only be true by convention.
    //
    // the `.catch(() => {})` that used to sit on this call
    // was dead code — auditLog() itself never rejects (it logs via
    // logger.info unconditionally first, then attempts the DB write with
    // its own internal .catch() that logs any DB failure via
    // logger.error; see shared/audit/auditLog.ts). It read as if it were
    // the thing protecting against a failed audit write, which was
    // misleading. Removed; if auditLog()'s own contract ever changes to
    // reject, this call site should be revisited deliberately rather
    // than silently swallowing it again.
    void auditLog({
      event: AuditEvent.ADMIN_STORE_STATUS_CHANGED,
      userId: adminUserId,
      details: {
        storeId: id,
        status: input.status,
        ...(input.reason ? { reason: input.reason } : {}),
      },
    });

    return updated;
  },

  // StorePlan.FEATURED had no code path that ever set it —
  // no admin endpoint, no billing integration. This is the admin-only
  // manual toggle (billing can call the same repository method later
  // once it exists). Mirrors updateStoreStatus above: existence check,
  // repository write, audit trail via the new ADMIN_STORE_PLAN_CHANGED
  // event.

  updateStoreType: async (
    id: string,
    input: UpdateStoreTypeInput,
    adminUserId: string
  ): Promise<StoreDetails> => {
    const store = await storesRepository.findById(id);
    if (!store) throw new NotFoundError('Store not found', 'STORE_NOT_FOUND');

    const storeType = await storeTypesRepository.findById(input.storeTypeId);
    if (!storeType) throw new BadRequestError('Store type not found', 'STORE_TYPE_NOT_FOUND');
    if (!storeType.isActive)
      throw new BadRequestError('Store type is inactive', 'STORE_TYPE_INACTIVE');
    if (store.storeTypeId === storeType.id) return store;

    const productCount = await prisma.product.count({
      where: { storeId: id, status: { not: 'DELETED' } },
    });
    if (productCount > 0) {
      throw new BadRequestError(
        `Store type cannot be changed while the store has ${productCount} existing products. Archive or remove the products first.`,
        'STORE_TYPE_CHANGE_HAS_PRODUCTS'
      );
    }

    // an admin changing a store's type must
    // not be blocked by the store's pre-existing attributes (written under
    // the old type) or by the new type's required fields (which the owner
    // has not yet filled in). Lenient mode drops unknown keys and does not
    // enforce required — the next owner save will validate strictly.
    const attributes = await storeTypeFieldsService.validateAttributes(
      storeType.id,
      store.attributes ?? {},
      false,
      'STORE',
      { dropUnknownKeys: true }
    );
    if (attributes !== null) {
      await storesRepository.update(id, { attributes: attributes as Prisma.InputJsonValue });
    }

    const updated = await storesRepository.updateStoreType(id, storeType.id);
    await invalidateCache('stores', { strength: 'soft' });

    void auditLog({
      event: AuditEvent.ADMIN_STORE_TYPE_CHANGED,
      userId: adminUserId,
      details: {
        storeId: id,
        oldStoreTypeId: store.storeTypeId,
        newStoreTypeId: storeType.id,
      },
    });

    return updated;
  },

  requestFeature: async (userId: string) => {
    const sellerProfile = await sellersRepository.findByUserId(userId);
    if (!sellerProfile) throw new NotFoundError('Seller profile not found', 'SELLER_NOT_FOUND');
    const store = await storesRepository.findBySellerProfileId(sellerProfile.id);
    if (!store) throw new NotFoundError('Store not found', 'STORE_NOT_FOUND');
    if (store.status !== 'ACTIVE') {
      throw new BadRequestError('Store must be active before requesting featured placement.');
    }
    if (store.plan === 'FEATURED') {
      throw new BadRequestError('Store is already featured.');
    }
    if (store.featureRequestedAt) {
      return store;
    }
    return storesRepository.setFeatureRequestedAt(store.id, new Date());
  },

  updateStorePlan: async (
    id: string,
    input: UpdateStorePlanInput,
    adminUserId: string
  ): Promise<StoreDetails> => {
    const store = await storesRepository.findById(id);
    if (!store) throw new NotFoundError('Store not found', 'STORE_NOT_FOUND');
    const updated = await storesRepository.updatePlan(id, input.plan);
    await invalidateCache('stores', { strength: 'soft' });

    void auditLog({
      event: AuditEvent.ADMIN_STORE_PLAN_CHANGED,
      userId: adminUserId,
      details: { storeId: id, plan: input.plan },
    });

    return updated;
  },

  // --- Follow / unfollow -------------------------------------------------

  toggleFollow: async (
    userId: string,
    storeId: string
  ): Promise<{ action: 'followed' | 'unfollowed' }> => {
    const store = await storesRepository.findById(storeId);
    if (!store || store.status !== 'ACTIVE') {
      throw new NotFoundError('Store not found', 'STORE_NOT_FOUND');
    }
    const sellerProfile = await sellersRepository.findById(store.sellerProfileId);
    if (sellerProfile?.userId === userId) {
      throw new ForbiddenError('You cannot follow your own store.', 'CANNOT_FOLLOW_OWN_STORE');
    }

    const existing = await storeFollowersRepository.findByUserAndStore(userId, storeId);
    if (existing) {
      try {
        await storeFollowersRepository.delete(userId, storeId);
        await followsRepository.delete(userId, FollowTargetType.STORE, storeId);
      } catch (err) {
        if (!isPrismaError(err, 'P2025')) throw err;
      }
      activityService.record({
        userId,
        ...activityTemplates.storeUnfollowed(store.id, store.name),
      });
      return { action: 'unfollowed' };
    }

    try {
      await storeFollowersRepository.create(userId, storeId);
      try {
        await followsRepository.create(userId, FollowTargetType.STORE, storeId);
      } catch (err) {
        if (!isPrismaError(err, 'P2002')) throw err;
      }
    } catch (err) {
      if (!isPrismaError(err, 'P2002')) throw err;
      try {
        await followsRepository.create(userId, FollowTargetType.STORE, storeId);
      } catch (syncErr) {
        if (!isPrismaError(syncErr, 'P2002')) throw syncErr;
      }
    }
    activityService.record({ userId, ...activityTemplates.storeFollowed(store.id, store.name) });
    return { action: 'followed' };
  },

  getMyFollowedStores: async (
    userId: string,
    query: { page?: number; limit?: number }
  ): Promise<PaginatedResult<StoreFollowerWithStore>> => {
    const page = query.page || 1;
    const limit = query.limit || 20;
    const { follows, total } = await storeFollowersRepository.findManyByUserId(userId, query);
    return { items: follows, meta: buildPaginationMeta(total, page, limit) };
  },

  // --- Reviews -------------------------------------------------------------

  createReview: async (
    raterId: string,
    storeId: string,
    input: CreateStoreReviewInput
  ): Promise<void> => {
    const store = await storesRepository.findById(storeId);
    if (!store || store.status !== 'ACTIVE') {
      throw new NotFoundError('Store not found', 'STORE_NOT_FOUND');
    }

    const sellerProfile = await sellersRepository.findById(store.sellerProfileId);
    if (!sellerProfile) throw new NotFoundError('Seller not found', 'SELLER_NOT_FOUND');

    if (sellerProfile.userId === raterId) {
      throw new ForbiddenError('You cannot review your own store.', 'CANNOT_RATE_OWN_STORE');
    }

    // SECURITY FIX (blocked-user coverage gap): same gap closed on the
    // service-requests/appointments/service-reviews paths — a store
    // review requires no prior transaction check at all here (unlike
    // service-reviews, which is gated on a COMPLETED request), so this
    // is the most exposed of the review surfaces to a blocked user
    // leaving a purely retaliatory review with zero prior interaction.
    if (await blockedUsersService.isBlockedEitherDirection(raterId, sellerProfile.userId)) {
      throw new ForbiddenError('You cannot review this store.', 'USER_BLOCKED');
    }

    const existing = await storeReviewsRepository.findBySellerAndRater(sellerProfile.id, raterId);
    if (existing)
      throw new ConflictError('You have already reviewed this store.', 'ALREADY_REVIEWED_STORE');

    try {
      await prisma.$transaction(async tx => {
        await storeReviewsRepository.create(tx, {
          sellerProfileId: sellerProfile.id,
          raterId,
          score: input.score,
          comment: input.comment,
        });
      });
    } catch (error: any) {
      if (error?.code === 'P2002') {
        throw new ConflictError('You have already reviewed this store.', 'ALREADY_REVIEWED_STORE');
      }
      throw error;
    }
  },

  getStoreReviews: async (
    storeId: string,
    query: GetStoreReviewsQuery
  ): Promise<PaginatedResult<StoreReviewWithRater>> => {
    // SEC-FIX: was storesRepository.findById (no sellerProfile include,
    // no status/suspended check at all) — a suspended seller's or a
    // non-ACTIVE store's reviews stayed fully readable here even after
    // getPublicStore above was to 404 the store page itself.
    // Same gate as getPublicStore, applied here too since this is an
    // independent public entry point keyed only by storeId.
    const store = await storesRepository.findByIdWithSeller(storeId);
    if (!store || store.status !== 'ACTIVE') {
      throw new NotFoundError('Store not found', 'STORE_NOT_FOUND');
    }
    if (store.sellerProfile.suspended) {
      throw new ForbiddenError('This account is blocked or unavailable.', 'PUBLIC_ACCOUNT_BLOCKED');
    }
    const storeOwner = await prisma.user.findUnique({
      where: { id: store.sellerProfile.userId },
      select: { isActive: true },
    });
    if (!storeOwner?.isActive) {
      throw new ForbiddenError('This account is blocked or unavailable.', 'PUBLIC_ACCOUNT_BLOCKED');
    }

    const { reviews, total } = await storeReviewsRepository.findManyBySellerProfileId(
      store.sellerProfileId,
      query
    );
    return {
      items: reviews,
      meta: buildPaginationMeta(total, query.page ?? 1, query.limit ?? 20),
    };
  },

  // --- Analytics -------------------------------------------------------
  // MarketplaceOrder is the buyer checkout flow. It is intentionally kept
  // separate from SaleRecord (the seller's independently entered ledger).
  // Values are grouped by currency; cancelled orders are excluded from the
  // value totals and delivered totals are labelled as order value, not cash
  // collected or accounting revenue.
  getMyStoreAnalytics: async (userId: string): Promise<StoreAnalytics> => {
    const store = await requireOwnStore(userId);
    const since7d = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const since30d = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

    const orderWhere = { storeId: store.id, sellerId: userId };
    const [
      followerSummary,
      activeProducts,
      promotionSummary,
      topProducts,
      orderStatuses,
      orderValueGroups,
    ] = await Promise.all([
      storeFollowersRepository.countAnalyticsByStoreId(store.id, since7d, since30d),
      storesRepository.countActiveProducts(store.id),
      promotionsRepository.getStoreAnalyticsSummary(store.id),
      productsRepository.findTopByStoreId(store.id, 5),
      prisma.marketplaceOrder.groupBy({
        by: ['status'],
        where: orderWhere,
        _count: { _all: true },
      }),
      prisma.marketplaceOrder.groupBy({
        by: ['currency', 'status'],
        where: orderWhere,
        _sum: { total: true },
      }),
    ]);
    const { followers, newFollowers7d, newFollowers30d } = followerSummary;
    const byStatus = Object.fromEntries(
      Object.values(MarketplaceOrderStatus).map(status => [status, 0])
    ) as Record<MarketplaceOrderStatus, number>;
    for (const row of orderStatuses) byStatus[row.status] = row._count._all;
    const currencyTotals = new Map<
      string,
      { nonCancelled: number; delivered: number; hasNonCancelled: boolean; hasDelivered: boolean }
    >();
    for (const row of orderValueGroups) {
      const totals = currencyTotals.get(row.currency) ?? {
        nonCancelled: 0,
        delivered: 0,
        hasNonCancelled: false,
        hasDelivered: false,
      };
      const amount = Number(row._sum.total ?? 0);
      if (row.status !== MarketplaceOrderStatus.CANCELLED) {
        totals.nonCancelled += amount;
        totals.hasNonCancelled = true;
      }
      if (row.status === MarketplaceOrderStatus.DELIVERED) {
        totals.delivered += amount;
        totals.hasDelivered = true;
      }
      currencyTotals.set(row.currency, totals);
    }
    const currencyRows = [...currencyTotals.entries()].sort(([a], [b]) => a.localeCompare(b));

    return {
      views: store.views,
      followers,
      newFollowers7d,
      newFollowers30d,
      activeProducts,
      activePromotions: promotionSummary.find(row => row.status === 'ACTIVE')?._count._all ?? 0,
      promotionUses: promotionSummary.reduce((sum, row) => sum + (row._sum.usageCount ?? 0), 0),
      orders: {
        totalCount: Object.values(byStatus).reduce((total, count) => total + count, 0),
        byStatus,
        nonCancelledValueByCurrency: currencyRows
          .filter(([, totals]) => totals.hasNonCancelled)
          .map(([currency, totals]) => ({
            currency,
            total: Math.round(totals.nonCancelled * 100) / 100,
          })),
        deliveredValueByCurrency: currencyRows
          .filter(([, totals]) => totals.hasDelivered)
          .map(([currency, totals]) => ({
            currency,
            total: Math.round(totals.delivered * 100) / 100,
          })),
      },
      topProducts: topProducts.map(p => ({
        id: p.id,
        name: p.name,
        views: p.views,
        image: p.images[0] ?? null,
      })),
    };
  },
};

// Exposed for products.service.ts, which needs "this user's own store"
// without duplicating the sellerProfile-lookup + suspension-check logic
// above (same relationship products.service.ts has to
// service-listings.service.ts's requireOwnProvider via
// service-providers.repository.ts).
export const requireOwnStoreForProducts = requireOwnStore;
