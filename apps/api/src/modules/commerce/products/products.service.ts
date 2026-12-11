import { reportBackgroundFailure } from '../../../shared/jobs/backgroundTask';
import { viewsBuffer } from '../../../shared/buffers/viewsBuffer';
import { prisma } from '../../../config/prisma';
import { FollowTargetType } from '@prisma/client';
import { Product } from '@prisma/client';
import { getPaginationParams } from '../../../shared/http/pagination';
import {
  productsRepository,
  ProductWithStore,
  StockSummary,
} from './products.repository';
import { CreateProductInput, UpdateProductInput, GetProductsQuery } from './products.validation';
import { NotFoundError } from '../../../shared/errors/NotFoundError';
import { ForbiddenError } from '../../../shared/errors/ForbiddenError';
import { BadRequestError } from '../../../shared/errors/BadRequestError';
import { buildPaginationMeta } from '../../../shared/http/pagination';
import { PaginatedResult } from '../../../shared/types/pagination.types';
import { uploadImageBatch } from '../../../shared/media/uploadImageBatch';
import type { UploadResult } from '../../../config/cloudinary';
import {
  extractCloudinaryPublicId,
  cleanupUploadedImages,
  deleteCloudinaryAsset,
} from '../../../shared/media/cloudinaryHelpers';
import { storesRepository } from '../stores/stores.repository';
import { storeTypeFieldsService } from '../store-types/store-type-fields.service';
import { requireStoreAccessForProducts } from '../stores/store-members.service';
import { productCategoriesRepository } from '../product-categories/product-categories.repository';
import { storeFollowersRepository } from '../stores/store-followers.repository';
import { notificationEvents } from '../../engagement/notifications/notifications.service';
import { activityService, activityTemplates } from '../../engagement/activity';
import { withProductImagesLock, withStoreProductCreationLock } from '../../../shared/locks/adLock';
import { createEntityImageOperations } from '../../../shared/media/entityImageOperations';
import { promotionsService, EffectivePrice } from '../promotions/promotions.service';
import { fraudService } from '../../trust/fraud';
import { followsService } from '../../engagement/follows/follows.service';
import { MAX_IMAGES_PER_ENTITY } from '../../../config/limits';
import { consumeDirectImageUploadIntents } from '../../../shared/media/directImageUpload';
import { cachedPublicList } from '../../../shared/cache/publicListCache';
import { invalidateCache } from '../../../shared/cache/serverCacheInvalidation';
import { requestJsonWithGoFallback } from '../../../shared/go-worker/requestJsonWithFallback';
import { availabilityForStock } from '../../../shared/utils/stockAvailability';

const MAX_PRODUCT_IMAGES = MAX_IMAGES_PER_ENTITY; // same cap as ads.images / service-listings.images — see config/limits.ts

// addImages/removeImage used to be ~75 lines of
// hand-rolled logic here, near-identical to service-listings.service.ts's
// copy of the same thing. Now built from the shared factory — see
// entityImageOperations.ts's doc comment for why ads.service.ts is not
// part of this extraction.
const productImageOperations = createEntityImageOperations({
  repository: productsRepository,
  withLock: withProductImagesLock,
  uploadFolder: 'products',
  maxImages: MAX_PRODUCT_IMAGES,
  entityLabel: 'product',
  notFoundCode: 'PRODUCT_NOT_FOUND',
  notOwnedCode: 'NOT_YOUR_PRODUCT',
});

// The free-plan cap is defined by StoreType so different store types can
// have different inventory allowances. null means no cap.
function getFreeProductLimit(store: {
  plan: string;
  storeType?: { freeProductLimit: number | null } | null;
}): number | null {
  if (store.plan !== 'FREE') return null;
  return store.storeType?.freeProductLimit ?? null;
}

// PROMO-1: shape returned alongside every public-facing product,
// folding in whatever promotions.service.ts's getEffectivePrice
// resolved — an ACTIVE Promotion if one is live, else the older static
// discountPrice fallback, never both. See that function's own doc
// comment for the full reconciliation rule.
export type ProductWithEffectivePrice<T> = T & { effectivePrice: EffectivePrice };

/**
 * Public product reads may show which payment rails a seller accepts, but must
 * never send private account holder names or account numbers to anonymous
 * clients. Keep only the display-safe id/kind/label fields in public payloads.
 */
function sanitizePublicProductPaymentMethods<
  T extends { store: { sellerProfile: { paymentMethods?: unknown } | null } | null },
>(product: T): T {
  if (!product.store) return product;
  const profile = product.store.sellerProfile;
  if (!profile) return product;
  const methods = Array.isArray(profile.paymentMethods)
    ? profile.paymentMethods.flatMap(value => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
        const row = value as Record<string, unknown>;
        if (
          typeof row.id !== 'string' ||
          typeof row.kind !== 'string' ||
          typeof row.label !== 'string'
        )
          return [];
        return [{ id: row.id, kind: row.kind, label: row.label }];
      })
    : [];
  return {
    ...product,
    store: {
      ...product.store,
      sellerProfile: { ...profile, paymentMethods: methods },
    },
  } as T;
}

/**
 * costPrice is the seller's private margin input. Public reads (list, detail,
 * cached copies) must never carry it; owners read it through getMyProductById.
 */
function redactPrivateProductFields<T extends object>(product: T): T {
  if (!('costPrice' in product)) return product;
  const { costPrice: _costPrice, ...rest } = product as T & { costPrice?: unknown };
  return rest as T;
}

function deriveAvailabilityFromStock(
  stock: number | null | undefined,
  fallback: 'IN_STOCK' | 'LIMITED' | 'OUT_OF_STOCK' | undefined
): 'IN_STOCK' | 'LIMITED' | 'OUT_OF_STOCK' {
  if (stock === undefined || stock === null) return fallback ?? 'IN_STOCK';
  return availabilityForStock(stock);
}

export const productsService = {
  createProduct: async (
    userId: string,
    input: CreateProductInput,
    files: Express.Multer.File[],
    offlineOperationId?: string | null,
    storeId?: string,
    directUploads?: UploadResult[],
    directImagePublicIds?: string[]
  ): Promise<Product> => {
    const requestedStoreId = storeId ?? input.storeId;
    if (offlineOperationId) {
      const existing = await prisma.product.findUnique({
        where: { offlineOperationId },
      });
      if (existing) {
        const store = await requireStoreAccessForProducts(
          userId,
          'manageProducts',
          requestedStoreId ?? existing.storeId
        );
        if (existing.storeId !== store.id) {
          throw new BadRequestError(
            'Offline operation id already used by another store',
            'OFFLINE_OP_ID_CONFLICT'
          );
        }
        return existing;
      }
    }

    const store = await requireStoreAccessForProducts(userId, 'manageProducts', requestedStoreId);

    if (store.status !== 'ACTIVE') {
      throw new ForbiddenError(
        'Your store must be approved before you can publish products.',
        'STORE_NOT_ACTIVE'
      );
    }

    // AUDIT-FIX (#3): require at least one image (Cloudinary path is live;
    // same rule as createAd).
    if (directUploads && files.length) throw new BadRequestError('Use one image upload mode at a time.', 'MIXED_IMAGE_UPLOAD_MODES');
    if ((directImagePublicIds?.length ?? 0) !== (directUploads?.length ?? 0)) throw new BadRequestError('Direct image intent metadata is incomplete.', 'DIRECT_UPLOAD_INVALID');
    const incomingImageCount = directUploads?.length ?? files.length;
    if (incomingImageCount < 1) {
      throw new BadRequestError(
        'At least one product image is required.',
        'PRODUCT_IMAGE_REQUIRED'
      );
    }

    const category = await productCategoriesRepository.findById(input.categoryId);

    const validatedAttributes = await storeTypeFieldsService.validateAttributes(
      store.storeTypeId,
      input.attributes,
      true,
      'PRODUCT'
    );
    if (!category || !category.isActive) {
      throw new BadRequestError('Invalid or inactive product category.');
    }
    if (category.storeTypeId !== null && category.storeTypeId !== store.storeTypeId) {
      throw new BadRequestError(
        'This product category is not available for this store type.',
        'PRODUCT_CATEGORY_STORE_TYPE_MISMATCH'
      );
    }

    // fast-path check, before doing any Cloudinary uploads —
    // this alone does NOT close the race (see the lock-guarded re-check
    // below, which is what actually prevents two concurrent requests
    // from both slipping past the cap).
    const freeProductLimit = getFreeProductLimit(store);
    if (freeProductLimit !== null) {
      const activeCount = await storesRepository.countActiveProducts(store.id);
      if (activeCount >= freeProductLimit) {
        throw new BadRequestError(
          `Free plan stores can list up to ${freeProductLimit} products. Upgrade to add more.`,
          'PRODUCT_LIMIT_REACHED'
        );
      }
    }

    if (incomingImageCount > MAX_PRODUCT_IMAGES) {
      throw new BadRequestError(`You can upload at most ${MAX_PRODUCT_IMAGES} images.`);
    }

    const uploads = directUploads ?? await uploadImageBatch(files, 'products');
    const cleanupUploads = !directUploads;

    let product: Product;
    // A concurrent replay can reach the unique index after both requests
    // uploaded images. Only the request that inserted the row may emit
    // create-only notifications/activity/fraud scoring.
    let createdNew = true;
    try {
      // the count check above and the insert below are now
      // serialized per-store via withStoreProductCreationLock (same
      // check-then-act race closed for ad creation by
      // withUserAdCreationLock — see adLock.ts). The count is
      // re-checked here, *after* acquiring the lock, immediately before
      // the insert — this is the check that actually matters; the one
      // above is only a fast-path so an obviously-over-the-cap request
      // doesn't pay for Cloudinary uploads first.
      product = await withStoreProductCreationLock(store.id, async () => {
        if (freeProductLimit !== null) {
          const activeCount = await storesRepository.countActiveProducts(store.id);
          if (activeCount >= freeProductLimit) {
            throw new BadRequestError(
              `Free plan stores can list up to ${freeProductLimit} products. Upgrade to add more.`,
              'PRODUCT_LIMIT_REACHED'
            );
          }
        }

        return prisma.$transaction(async tx => {
          if (directImagePublicIds?.length) {
            await consumeDirectImageUploadIntents(tx, userId, 'products', directImagePublicIds);
          }
          const created = await productsRepository.create(tx, store.id, {
            categoryId: input.categoryId,
            name: input.name,
            description: input.description,
            images: uploads.map(u => u.url),
            price: input.price,
            discountPrice: input.discountPrice,
            wholesalePrice: input.wholesalePrice,
            costPrice: input.costPrice ?? null,
            wholesaleMinQty: input.wholesaleMinQty,
            availability: deriveAvailabilityFromStock(input.stockQuantity, input.availability),
            stockQuantity: input.stockQuantity ?? null,
            offlineOperationId: offlineOperationId ?? null,
            ...(validatedAttributes ? { attributes: validatedAttributes } : {}),
          });
          if (input.stockQuantity !== undefined) {
            await tx.stockMovement.create({
              data: {
                productId: created.id,
                storeId: store.id,
                changedByUserId: userId,
                previousQuantity: null,
                newQuantity: input.stockQuantity ?? null,
                delta: null,
                reason: 'INITIAL_STOCK',
              },
            });
          }

          // Saved-search matching is a durable post-commit worker operation.
          // Enqueue in this transaction so the intent cannot be lost if the
          // API process exits immediately after product creation.
          const databaseClock = await tx.$queryRaw<Array<{ snapshotAt: Date }>>`
            SELECT clock_timestamp() AS "snapshotAt"
          `;
          if (!databaseClock[0]?.snapshotAt) {
            throw new Error('Unable to capture the database snapshot time for saved-search matching');
          }
          await tx.outboxEvent.create({
            data: {
              eventType: 'SAVED_SEARCH_MATCH_SCAN',
              aggregateType: 'PRODUCT',
              aggregateId: created.id,
              ownerUserId: userId,
              idempotencyKey: `saved-search-match-scan:product-created:${created.id}`,
              payload: {
                entityType: 'PRODUCT',
                entityId: created.id,
                entityTitle: created.name,
                productId: created.id,
                ownerUserId: userId,
                title: created.name,
                description: created.description,
                categoryId: created.categoryId,
                price: String(created.price),
                snapshotAt: databaseClock[0].snapshotAt.toISOString(),
                cursor: null,
              },
            },
          });
          return created;
        });
      });
    } catch (error: unknown) {
      // concurrent same offline op id
      if (
        offlineOperationId &&
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        (error as { code?: string }).code === 'P2002'
      ) {
        const existing = await prisma.product.findUnique({ where: { offlineOperationId } });
        if (existing && existing.storeId === store.id) {
          product = existing;
          createdNew = false;
          if (cleanupUploads) await cleanupUploadedImages(uploads.map(u => u.publicId));
        } else {
          if (cleanupUploads) await cleanupUploadedImages(uploads.map(u => u.publicId));
          throw error;
        }
      } else {
        if (cleanupUploads) await cleanupUploadedImages(uploads.map(u => u.publicId));
        throw error;
      }
    }

    if (createdNew) {
      // Fire-and-forget fan-out to everyone following this store — a
      // notification failing here must never fail product creation, same
      // convention as every other notificationEvents caller.
      notificationEvents
        .onStoreNewProduct(
          storeFollowersRepository.findUserIdsByStoreId(store.id),
          store.id,
          store.name,
          product.name
        )
        .catch(error =>
          reportBackgroundFailure(
            'apps/api/src/modules/commerce/products/products.service.ts',
            error
          )
        );

      void followsService
        .notifyActivityForTargets(
          [{ targetType: FollowTargetType.CATEGORY, targetId: `PRODUCT:${product.categoryId}` }],
          'منتج جديد',
          `${product.name} أُضيف إلى متجر ${store.name}`,
          {
            targetType: FollowTargetType.STORE,
            targetId: store.id,
            contentType: 'PRODUCT',
            contentId: product.id,
            categoryId: product.categoryId,
          }
        )
        .catch(error =>
          reportBackgroundFailure(
            'apps/api/src/modules/commerce/products/products.service.ts',
            error
          )
        );

      // Gap #10: fire-and-forget, same contract as activityService
      // .record()'s own doc comment — never awaited, never fails product
      // creation. Logged for `userId` (the store owner), not store.id.
      activityService.record({
        userId,
        ...activityTemplates.productCreated(product.id, product.name),
      });

      // Fraud scoring (content heuristics) — fire-and-forget, same contract as ads.service scoreAd
      fraudService
        .scoreListing({
          entityType: 'PRODUCT',
          id: product.id,
          userId,
          title: product.name,
          description: product.description ?? '',
          price: product.price != null ? Number(product.price) : null,
          categoryId: product.categoryId,
        })
        .catch(error =>
          reportBackgroundFailure(
            'apps/api/src/modules/commerce/products/products.service.ts',
            error
          )
        );
    }

    return product;
  },

  getMyProducts: async (
    userId: string,
    query: {
      page?: number;
      limit?: number;
      status?: 'ACTIVE' | 'PAUSED' | 'DELETED';
      availability?: 'IN_STOCK' | 'LIMITED' | 'OUT_OF_STOCK';
      search?: string;
      storeId?: string;
    }
  ): Promise<PaginatedResult<Product>> => {
    const store = await requireStoreAccessForProducts(userId, 'manageProducts', query.storeId);
    const { products, total } = await productsRepository.findManyByStoreId(store.id, query);
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    return { items: products, meta: buildPaginationMeta(total, page, limit) };
  },

  /** Owner/manager read of one product including private fields (costPrice). */
  getMyProductById: async (userId: string, id: string): Promise<Product & { storeTypeId: string }> => {
    const product = await productsRepository.findById(id);
    if (!product || product.status === 'DELETED') {
      throw new NotFoundError('Product not found', 'PRODUCT_NOT_FOUND');
    }
    const store = await requireStoreAccessForProducts(userId, 'manageProducts', product.storeId);
    if (product.storeId !== store.id) {
      throw new ForbiddenError('You do not own this product.', 'NOT_YOUR_PRODUCT');
    }
    return { ...product, storeTypeId: store.storeTypeId };
  },

  getProducts: async (
    query: GetProductsQuery
  ): Promise<PaginatedResult<ProductWithEffectivePrice<ProductWithStore>>> => {
    // Redis SWR cache; see publicListCache.ts.
    const result = await cachedPublicList('products', query, async () => {
      const { products, total } = await productsRepository.findMany(query);
      // PROMO-1: one batched query for the whole page's live promotions
      // rather than N+1 — see promotionsService.getEffectivePrices.
      const effectivePrices = await promotionsService.getEffectivePrices(products);
      const items = products.map(product => ({
        ...product,
        effectivePrice: effectivePrices.get(product.id)!,
      }));
      const page = query.page ?? 1;
      const limit = query.limit ?? 20;
      return { items, meta: buildPaginationMeta(total, page, limit) };
    });
    // Redact after cache retrieval too, so payloads cached before this fix
    // cannot continue exposing account numbers until the cache naturally expires.
    return {
      ...result,
      items: result.items.map(item =>
        redactPrivateProductFields(sanitizePublicProductPaymentMethods(item))
      ),
    };
  },

  // FEAT-FAVORITE-POLYMORPHIC PR2: facade for cross-module use
  // (favoritesService), same pattern as ads.service.ts's
  // findAdForReference / stores.service.ts's findStoreForReference —
  // returns the product without side effects (no view increment,
  // unlike getProductById which is the public detail-page path) so
  // favoritesService can validate a PRODUCT favorite target exists
  // without importing productsRepository directly.
  findProductForReference: async (id: string): Promise<Product | null> => {
    const product = await productsRepository.findById(id);
    if (!product || product.status === 'DELETED') return null;
    return product;
  },

  getProductById: async (id: string): Promise<ProductWithEffectivePrice<ProductWithStore>> => {
    const product = await productsRepository.findPublicDetailById(id);
    if (!product || product.status === 'DELETED') {
      throw new NotFoundError('Product not found', 'PRODUCT_NOT_FOUND');
    }
    // SEC-FIX: keep the public detail authorization check aligned with
    // list/search visibility. The detail-only projection loads suspension
    // and owner activation in the same DB read; private dashboard/reference
    // reads keep their lighter, independent repository projections.
    if (!product.store) {
      throw new NotFoundError('Product not found', 'PRODUCT_NOT_FOUND');
    }
    if (product.store.sellerProfile?.suspended) {
      throw new ForbiddenError('This account is blocked or unavailable.', 'PUBLIC_ACCOUNT_BLOCKED');
    }
    // The activation bit is projected through store.sellerProfile.user by
    // findPublicDetailById, avoiding a second round-trip to PostgreSQL.
    if (product.store.sellerProfile && !product.store.sellerProfile.user.isActive) {
      throw new ForbiddenError('This account is blocked or unavailable.', 'PUBLIC_ACCOUNT_BLOCKED');
    }
    // SEC-FIX: same gap, different trigger — an admin blocking a store
    // via storesService.updateStoreStatus (status -> BLOCKED) already
    // hides its products from findMany's list query (`store: { status:
    // 'ACTIVE' }`), but this direct-by-id lookup ignored store.status
    // entirely, so a blocked store's product page — and the ability to
    // buy from it — stayed reachable via direct link.
    if (product.store.status !== 'ACTIVE') {
      throw new NotFoundError('Product not found', 'PRODUCT_NOT_FOUND');
    }
    // Fire-and-forget: a failed view-count bump shouldn't fail the read.
    void viewsBuffer.increment('PRODUCT', id);
    const effectivePrice = promotionsService.getEffectivePriceFromLoadedPromotion(
      product,
      product.promotions[0] ?? null
    );

    // Strip owner-status and promotion helper relations: they are only loaded
    // to make the public read atomic/cheap and are not part of the public DTO.
    const { promotions: _promotions, store, ...productFields } = product;
    const { sellerProfile, ...storeFields } = store;
    const publicSellerProfile = sellerProfile
      ? (({ user: _owner, ...fields }) => fields)(sellerProfile)
      : sellerProfile;
    const publicProduct = {
      ...productFields,
      store: { ...storeFields, sellerProfile: publicSellerProfile },
    } as ProductWithStore;
    return redactPrivateProductFields(
      sanitizePublicProductPaymentMethods({ ...publicProduct, effectivePrice })
    );
  },

  updateProduct: async (
    userId: string,
    id: string,
    input: UpdateProductInput
  ): Promise<Product> => {
    const product = await productsRepository.findById(id);
    if (!product) throw new NotFoundError('Product not found', 'PRODUCT_NOT_FOUND');
    const store = await requireStoreAccessForProducts(userId, 'manageProducts', product.storeId);
    if (product.storeId !== store.id) {
      throw new ForbiddenError('You do not own this product.', 'NOT_YOUR_PRODUCT');
    }

    if (input.categoryId) {
      const category = await productCategoriesRepository.findById(input.categoryId);
      if (!category || !category.isActive) {
        throw new BadRequestError('Invalid or inactive product category.');
      }
      // Keep update semantics aligned with createProduct: global categories
      // (storeTypeId=null) are allowed, but a category owned by another
      // store type must never be attached to this store's product.
      if (category.storeTypeId && category.storeTypeId !== store.storeTypeId) {
        throw new BadRequestError(
          'This product category is not available for this store type.',
          'PRODUCT_CATEGORY_STORE_TYPE_MISMATCH'
        );
      }
    }

    const patch = { ...input };
    if (input.attributes !== undefined) {
      const currentAttributes =
        product.attributes &&
        typeof product.attributes === 'object' &&
        !Array.isArray(product.attributes)
          ? (product.attributes as Record<string, unknown>)
          : {};
      const validatedAttributes = await storeTypeFieldsService.validateAttributes(
        store.storeTypeId,
        { ...currentAttributes, ...input.attributes },
        true,
        'PRODUCT'
      );
      patch.attributes = validatedAttributes ?? {};
    }
    if (input.stockQuantity !== undefined) {
      patch.availability = deriveAvailabilityFromStock(
        input.stockQuantity,
        input.availability ?? product.availability
      );
    }

    // Validate the final persisted pricing state, not just the
    // A partial update can otherwise make an existing discount >= price or
    // leave only one half of the wholesale pair populated.
    const finalPrice = input.price ?? Number(product.price);
    const finalDiscountPrice =
      input.discountPrice === undefined
        ? product.discountPrice == null
          ? null
          : Number(product.discountPrice)
        : input.discountPrice;
    const finalWholesalePrice =
      input.wholesalePrice === undefined
        ? product.wholesalePrice == null
          ? null
          : Number(product.wholesalePrice)
        : input.wholesalePrice;
    const finalWholesaleMinQty =
      input.wholesaleMinQty === undefined ? product.wholesaleMinQty : input.wholesaleMinQty;

    if (finalDiscountPrice !== null && finalDiscountPrice >= finalPrice) {
      throw new BadRequestError('discountPrice must be less than price', 'INVALID_DISCOUNT_PRICE');
    }
    const wholesalePricePresent = finalWholesalePrice !== null;
    const wholesaleQtyPresent = finalWholesaleMinQty !== null;
    if (wholesalePricePresent !== wholesaleQtyPresent) {
      throw new BadRequestError(
        'wholesalePrice and wholesaleMinQty must be provided together',
        'INVALID_WHOLESALE_PRICING'
      );
    }

    // Always serialize product edits through the row-locking transaction.
    // Even a non-stock patch can change one side of the pricing pair, so the
    // repository revalidates the complete final state against the locked row.
    const updated = await productsRepository.updateWithStockMovement(
      id,
      store.id,
      userId,
      patch,
      'MANUAL_ADJUSTMENT'
    );
    // Edits (incl. stock/availability): soft invalidation (stale once, then
    // refreshed). A status change away from ACTIVE must hide the product now.
    if (patch.status && patch.status !== 'ACTIVE') {
      await invalidateCache('products');
    } else {
      await invalidateCache('products', { strength: 'soft' });
    }

    // Gap #10: fire-and-forget, see createProduct's own comment above.
    activityService.record({
      userId,
      ...activityTemplates.productUpdated(updated.id, updated.name),
    });

    fraudService
      .scoreListing({
        entityType: 'PRODUCT',
        id: updated.id,
        userId,
        title: updated.name,
        description: updated.description ?? '',
        price: updated.price != null ? Number(updated.price) : null,
        categoryId: updated.categoryId,
      })
      .catch(error =>
        reportBackgroundFailure('apps/api/src/modules/commerce/products/products.service.ts', error)
      );

    // STORE-FOLLOWER-NOTIFICATIONS (Foundation v1): fires once, on the
    // OUT_OF_STOCK -> (IN_STOCK | LIMITED) edge only — checked against
    // `product` (the pre-update row), not just "input.availability was
    // provided", so a touches other fields on an already
    // in-stock product never re-fires this. Fire-and-forget, same
    // convention as onStoreNewProduct above.
    if (product.availability === 'OUT_OF_STOCK' && updated.availability !== 'OUT_OF_STOCK') {
      notificationEvents
        .onStoreProductRestocked(
          storeFollowersRepository.findUserIdsByStoreId(store.id),
          store.id,
          updated.id,
          updated.name
        )
        .catch(error =>
          reportBackgroundFailure(
            'apps/api/src/modules/commerce/products/products.service.ts',
            error
          )
        );
    }

    return updated;
  },

  adjustStock: async (
    userId: string,
    id: string,
    stockQuantity: number | null,
    reason = 'MANUAL_ADJUSTMENT'
  ): Promise<Product> => {
    const product = await productsRepository.findById(id);
    if (!product) throw new NotFoundError('Product not found', 'PRODUCT_NOT_FOUND');
    const store = await requireStoreAccessForProducts(userId, 'manageProducts', product.storeId);
    if (product.storeId !== store.id) {
      throw new ForbiddenError('You do not own this product.', 'NOT_YOUR_PRODUCT');
    }

    const availability = deriveAvailabilityFromStock(stockQuantity, product.availability);
    const updated = await productsRepository.updateWithStockMovement(
      id,
      store.id,
      userId,
      { stockQuantity, availability },
      reason
    );

    await invalidateCache('products', { strength: 'soft' });
    activityService.record({
      userId,
      ...activityTemplates.productUpdated(updated.id, updated.name),
    });

    if (product.availability === 'OUT_OF_STOCK' && updated.availability !== 'OUT_OF_STOCK') {
      notificationEvents
        .onStoreProductRestocked(
          storeFollowersRepository.findUserIdsByStoreId(store.id),
          store.id,
          updated.id,
          updated.name
        )
        .catch(error =>
          reportBackgroundFailure(
            'apps/api/src/modules/commerce/products/products.service.ts',
            error
          )
        );
    }

    return updated;
  },

  getStockSummary: async (userId: string): Promise<StockSummary> => {
    const store = await requireStoreAccessForProducts(userId, 'manageProducts');
    const isStockSummary = (value: unknown): value is StockSummary => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
      const row = value as Record<string, unknown>;
      const countKeys = [
        'totalProducts',
        'trackedProducts',
        'untrackedProducts',
        'inStock',
        'limited',
        'outOfStock',
        'lowStockTrackedProducts',
        'zeroStockTrackedProducts',
        'negativeStockProducts',
        'availabilityMismatchProducts',
        'movementMismatchProducts',
      ];
      if (!countKeys.every(key => Number.isSafeInteger(row[key]) && (row[key] as number) >= 0))
        return false;
      if (!Number.isSafeInteger(row.totalUnits)) return false;
      return (
        (row.totalProducts as number) ===
          (row.trackedProducts as number) + (row.untrackedProducts as number) &&
        (row.totalProducts as number) ===
          (row.inStock as number) + (row.limited as number) + (row.outOfStock as number) &&
        (row.lowStockTrackedProducts as number) <= (row.trackedProducts as number) &&
        (row.zeroStockTrackedProducts as number) <= (row.trackedProducts as number) &&
        (row.negativeStockProducts as number) <= (row.trackedProducts as number)
      );
    };
    return requestJsonWithGoFallback<StockSummary>({
      jobName: 'inventory-stock-summary',
      path: '/internal/inventory/store-summary',
      body: { storeId: store.id },
      validateResult: isStockSummary,
      timeoutMs: 3_000,
      runExpressFallback: () => productsRepository.getStockSummary(store.id),
    });
  },

  getStockHistory: async (
    userId: string,
    query: { page?: number; limit?: number; productId?: string }
  ) => {
    const store = await requireStoreAccessForProducts(userId, 'manageProducts');
    const { page, limit } = getPaginationParams(query, 20);
    const result = await productsRepository.getStockHistory(store.id, page, limit, query.productId);
    return {
      items: result.items,
      meta: buildPaginationMeta(result.total, page, limit),
    };
  },

  deleteProduct: async (userId: string, id: string): Promise<void> => {
    const product = await productsRepository.findById(id);
    if (!product) throw new NotFoundError('Product not found', 'PRODUCT_NOT_FOUND');
    // findById returns soft-deleted rows: without this guard a second DELETE
    // on an already-DELETED product re-succeeded and the UI toasted a false
    // "تم حذف" (live QA finding). Treat already-deleted as gone, same 404
    // the update path returns for deleted rows.
    if (product.status === 'DELETED') {
      throw new NotFoundError('Product not found', 'PRODUCT_NOT_FOUND');
    }
    const store = await requireStoreAccessForProducts(userId, 'manageProducts', product.storeId);
    if (product.storeId !== store.id) {
      throw new ForbiddenError('You do not own this product.', 'NOT_YOUR_PRODUCT');
    }

    await productsRepository.softDelete(id, store.id);
    await invalidateCache('products');

    await Promise.all(
      product.images.map(imageUrl => {
        const publicId = extractCloudinaryPublicId(imageUrl);
        return publicId ? deleteCloudinaryAsset(publicId, 'image') : Promise.resolve();
      })
    );

    // Gap #10: fire-and-forget, see createProduct's own comment above.
    activityService.record({
      userId,
      ...activityTemplates.productDeleted(product.id, product.name),
    });
  },

  // Gap #3 fix: closes the report's finding — products had no way to
  // add/replace photos after creation (JSON-only, no images
  // field). Delegates to the shared factory () — ownership
  // check, 10-image cap, lock-guarded re-check, parallel uploads,
  // cleanup on failure are all implemented once in
  // entityImageOperations.ts rather than duplicated here.
  addImages: async (
    productId: string,
    userId: string,
    files: Express.Multer.File[],
    directUploads?: UploadResult[],
    directImagePublicIds?: string[]
  ): Promise<Product> => {
    if ((directImagePublicIds?.length ?? 0) !== (directUploads?.length ?? 0)) throw new BadRequestError('Direct image intent metadata is incomplete.', 'DIRECT_UPLOAD_INVALID');
    const target = await productsRepository.findById(productId);
    if (!target) throw new NotFoundError('Product not found', 'PRODUCT_NOT_FOUND');
    const store = await requireStoreAccessForProducts(userId, 'manageProducts', target.storeId);
    return productImageOperations.addImages(
      productId,
      product => product.storeId === store.id,
      files,
      directUploads,
      directImagePublicIds,
      userId,
      'products'
    );
  },

  // Gap #3 fix: mirrors ads.service.ts's removeImage, including the
  // "can't remove the last image" guard (EPIC 1.5's rationale applies
  // identically here — a product must always keep at least one image).
  // Delegates to the shared factory ().
  removeImage: async (productId: string, userId: string, imageUrl: string): Promise<Product> => {
    const target = await productsRepository.findById(productId);
    if (!target) throw new NotFoundError('Product not found', 'PRODUCT_NOT_FOUND');
    const store = await requireStoreAccessForProducts(userId, 'manageProducts', target.storeId);
    return productImageOperations.removeImage(
      productId,
      product => product.storeId === store.id,
      imageUrl
    );
  },

  // Gap #11: delegates to the shared factory's reorderImages —
  // ownership check + permutation validation + lock-guarded re-check
  // are all implemented once in entityImageOperations.ts.
  reorderImages: async (
    productId: string,
    userId: string,
    orderedImages: string[]
  ): Promise<Product> => {
    const target = await productsRepository.findById(productId);
    if (!target) throw new NotFoundError('Product not found', 'PRODUCT_NOT_FOUND');
    const store = await requireStoreAccessForProducts(userId, 'manageProducts', target.storeId);
    return productImageOperations.reorderImages(
      productId,
      product => product.storeId === store.id,
      orderedImages
    );
  },
};
