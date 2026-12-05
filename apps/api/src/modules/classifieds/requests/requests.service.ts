import { prisma } from '../../../config/prisma';
import {
  Prisma,
  Request as RequestRow,
  RequestOffer,
  RequestType,
  RequestOfferStatus,
} from '@prisma/client';
import {
  requestsRepository,
  requestOffersRepository,
  RequestWithRelations,
  RequestListItem,
  OfferWithOfferer,
} from './requests.repository';
import {
  CreateRequestInput,
  GetOpenRequestsQuery,
  GetMyRequestsQuery,
  SubmitOfferInput,
} from './requests.validation';
import { serviceCategoriesRepository } from '../../services/service-categories/service-categories.repository';
import { productCategoriesRepository } from '../../commerce/product-categories/product-categories.repository';
import { categoriesRepository } from '../categories/categories.repository';
import { serviceProvidersRepository } from '../../services/service-providers/service-providers.repository';
import { sellersRepository } from '../../identity/sellers/sellers.repository';
import { conversationsService } from '../../engagement/conversations/conversations.service';
import { notificationEvents } from '../../engagement/notifications';
import { NotFoundError } from '../../../shared/errors/NotFoundError';
import { ForbiddenError } from '../../../shared/errors/ForbiddenError';
import { ConflictError } from '../../../shared/errors/ConflictError';
import { BadRequestError } from '../../../shared/errors/BadRequestError';
import { buildPaginationMeta } from '../../../shared/http/pagination';
import { PaginatedResult } from '../../../shared/types/pagination.types';
import { logger } from '../../../shared/observability/logger';
import { getServiceTypeCapabilities } from '../../services/service-types/service-types.service';
import { serviceTypesRepository } from '../../services/service-types/service-types.repository';
import type { UploadResult } from '../../../config/cloudinary';
import { consumeDirectImageUploadIntents } from '../../../shared/media/directImageUpload';

/** Max simultaneous OPEN requests per customer (spam guard). */
const MAX_OPEN_REQUESTS = 5;

/** Default lifetime when client omits expiresInDays. */
const DEFAULT_EXPIRES_IN_DAYS = 14;

function resolveExpiresAt(expiresInDays?: number): Date {
  const days = expiresInDays ?? DEFAULT_EXPIRES_IN_DAYS;
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  return d;
}

/**
 * categoryId is not a Prisma FK (different trees per type). Validate here.
 * SERVICE → service_categories (active)
 * PRODUCT → product_categories (active)
 * RENTAL → ad categories (categories)
 */
async function assertCategoryForType(type: RequestType, categoryId: string): Promise<void> {
  if (type === 'SERVICE') {
    const cat = await serviceCategoriesRepository.findById(categoryId);
    if (!cat || cat.isActive === false) {
      throw new BadRequestError('Invalid or inactive service category.', 'INVALID_CATEGORY');
    }
    return;
  }
  if (type === 'PRODUCT') {
    const cat = await productCategoriesRepository.findById(categoryId);
    if (!cat || cat.isActive === false) {
      throw new BadRequestError('Invalid or inactive product category.', 'INVALID_CATEGORY');
    }
    return;
  }
  // RENTAL — classifieds category tree
  const cat = await categoriesRepository.findById(categoryId);
  if (!cat) {
    throw new BadRequestError('Invalid rental/ad category.', 'INVALID_CATEGORY');
  }
}

/**
 * Who may submit an offer (no offererRole column — enforced here).
 * SERVICE → must have ServiceProviderDetails
 * PRODUCT / RENTAL → must have a SellerProfile (any verified or not in )
 */
async function assertCanSubmitOffer(type: RequestType, userId: string): Promise<void> {
  const seller = await sellersRepository.findByUserId(userId);
  if (!seller) {
    throw new ForbiddenError(
      type === 'SERVICE'
        ? 'Only service providers can offer on service requests.'
        : 'Create a seller profile before offering on product or rental requests.',
      type === 'SERVICE' ? 'NOT_A_SERVICE_PROVIDER' : 'NOT_A_SELLER'
    );
  }
  // Discovery hides suspended sellers, but the offer endpoint is callable with
  // a known request ID. Enforce suspension at the mutation boundary as well.
  if (seller.suspended) {
    throw new ForbiddenError('Your seller account has been suspended.', 'SELLER_SUSPENDED');
  }
  if (type === 'SERVICE') {
    const provider = await serviceProvidersRepository.findBySellerProfileId(seller.id);
    if (!provider) {
      throw new ForbiddenError(
        'Only service providers can offer on service requests.',
        'NOT_A_SERVICE_PROVIDER'
      );
    }
  }
}

export const requestsService = {
  create: async (
    customerId: string,
    input: CreateRequestInput,
    offlineOperationId?: string | null,
    directUploads?: UploadResult[],
    directImagePublicIds?: string[]
  ): Promise<RequestRow> => {
    if (offlineOperationId) {
      const existing = await prisma.request.findUnique({ where: { offlineOperationId } });
      if (existing) {
        if (existing.customerId !== customerId) {
          throw new ConflictError('Offline operation id already used', 'OFFLINE_OP_ID_CONFLICT');
        }
        return existing as RequestRow;
      }
    }

    await assertCategoryForType(input.type, input.categoryId);

    let serviceTypeId: string | null = null;
    if (input.type === 'SERVICE') {
      const category = await serviceCategoriesRepository.findById(input.categoryId);
      if (!category?.serviceTypeId) {
        throw new BadRequestError(
          'The selected service category has no service type.',
          'SERVICE_TYPE_REQUIRED'
        );
      }
      if (input.serviceTypeId && input.serviceTypeId !== category.serviceTypeId) {
        throw new BadRequestError(
          'The selected service type does not match the selected category.',
          'SERVICE_TYPE_CATEGORY_MISMATCH'
        );
      }
      serviceTypeId = category.serviceTypeId;
      const serviceType = await serviceTypesRepository.findById(serviceTypeId);
      if (!serviceType || !serviceType.isActive) {
        throw new BadRequestError('The selected service type is inactive.', 'SERVICE_TYPE_INVALID');
      }
      if (getServiceTypeCapabilities(serviceType.capabilities).requestQuote === false) {
        throw new BadRequestError(
          'This service type does not accept open service requests.',
          'SERVICE_REQUESTS_NOT_SUPPORTED'
        );
      }
    } else if (input.serviceTypeId) {
      throw new BadRequestError(
        'serviceTypeId is only valid for service requests.',
        'SERVICE_TYPE_NOT_ALLOWED'
      );
    }

    const openCount = await requestsRepository.countOpenByCustomer(customerId);
    if (openCount >= MAX_OPEN_REQUESTS) {
      throw new ConflictError(
        `You already have ${MAX_OPEN_REQUESTS} open requests. Close or wait for one to expire.`,
        'MAX_OPEN_REQUESTS',
        { maxOpenRequests: MAX_OPEN_REQUESTS }
      );
    }

    if ((directImagePublicIds?.length ?? 0) !== (directUploads?.length ?? 0)) {
      throw new BadRequestError(
        'Direct image intent metadata is incomplete.',
        'DIRECT_UPLOAD_INVALID'
      );
    }
    if (directUploads?.length && input.attachedImages?.length) {
      throw new BadRequestError(
        'Use attachedImages or directImagePublicIds, not both.',
        'MIXED_IMAGE_UPLOAD_MODES'
      );
    }
    const attachedImages = directUploads?.map(upload => upload.url) ?? input.attachedImages;

    try {
      return await prisma.$transaction(async tx => {
        if (directImagePublicIds?.length) {
          await consumeDirectImageUploadIntents(tx, customerId, 'requests', directImagePublicIds);
        }
        return requestsRepository.create(
          customerId,
          {
            type: input.type,
            categoryId: input.categoryId,
            serviceTypeId,
            title: input.title,
            description: input.description,
            city: input.city,
            attachedImages,
            budgetMin: input.budgetMin,
            budgetMax: input.budgetMax,
            attributes: input.attributes as Prisma.InputJsonValue | undefined,
            expiresAt: resolveExpiresAt(input.expiresInDays),
            offlineOperationId: offlineOperationId ?? null,
          },
          tx
        );
      });
    } catch (err: unknown) {
      // P2002 race: concurrent replay of the same offline op id
      if (
        offlineOperationId &&
        typeof err === 'object' &&
        err !== null &&
        'code' in err &&
        (err as { code?: string }).code === 'P2002'
      ) {
        const existing = await prisma.request.findUnique({ where: { offlineOperationId } });
        if (existing && existing.customerId === customerId) return existing as RequestRow;
      }
      throw err;
    }
  },

  getOpenFeed: async (query: GetOpenRequestsQuery): Promise<PaginatedResult<RequestListItem>> => {
    const { requests, total } = await requestsRepository.findOpenFeed(query);
    return {
      items: requests,
      meta: buildPaginationMeta(total, query.page ?? 1, query.limit ?? 20),
    };
  },

  getMyRequests: async (
    userId: string,
    query: GetMyRequestsQuery
  ): Promise<PaginatedResult<RequestListItem>> => {
    const { requests, total } = await requestsRepository.findManyByCustomerId(userId, query);
    return {
      items: requests,
      meta: buildPaginationMeta(total, query.page ?? 1, query.limit ?? 20),
    };
  },

  /**
   * Competitive pricing: only the request owner sees all offers.
   * An offerer sees only their own offer; other authenticated users see
   * offer count via _count but no prices/names/messages.
   */
  getById: async (id: string, viewerUserId?: string | null): Promise<RequestWithRelations> => {
    const row = await requestsRepository.findById(id);
    if (!row) throw new NotFoundError('Request not found', 'REQUEST_NOT_FOUND');

    // A direct request URL must enforce the same publisher visibility as the public feed.
    // Do not turn a deactivated account's previously published request into a public detail.
    const ownerState = await requestsRepository.findPublicOwnerState(row.customerId);
    if (!ownerState?.isActive || ownerState.sellerProfile?.suspended) {
      throw new ForbiddenError('This account is blocked or unavailable.', 'PUBLIC_ACCOUNT_BLOCKED');
    }

    // The accepted offer is a single relation, so it cannot be filtered in
    // the Prisma include like the offers collection. Verify its publisher
    // separately to avoid exposing a suspended/deactivated offerer through
    // the accepted-offer summary.
    let acceptedOffer = row.acceptedOffer;
    if (acceptedOffer) {
      const acceptedOfferer = await requestsRepository.findPublicOwnerState(
        acceptedOffer.offererUserId
      );
      if (!acceptedOfferer?.isActive || acceptedOfferer.sellerProfile?.suspended) {
        acceptedOffer = null;
      }
    }
    const visibleRow = acceptedOffer === row.acceptedOffer ? row : { ...row, acceptedOffer };

    if (viewerUserId && row.customerId === viewerUserId) {
      return visibleRow;
    }

    if (viewerUserId) {
      const mine = (visibleRow.offers ?? []).filter(o => o.offererUserId === viewerUserId);
      return { ...visibleRow, offers: mine };
    }

    // Anonymous: never expose competitive offer details
    return { ...visibleRow, offers: [] };
  },

  cancel: async (userId: string, id: string): Promise<RequestRow> => {
    const row = await requestsRepository.findById(id);
    if (!row) throw new NotFoundError('Request not found', 'REQUEST_NOT_FOUND');
    if (row.customerId !== userId) {
      throw new ForbiddenError(
        'Only the customer who posted this can cancel it.',
        'NOT_YOUR_REQUEST'
      );
    }
    // T353 — conditional write closes the read→write race against acceptOffer.
    const result = await requestsRepository.cancelIfOpen(id, userId);
    if (result.count === 0) {
      throw new ConflictError('Only an open request can be cancelled.', 'REQUEST_NOT_OPEN');
    }
    return requestsRepository.findRowById(id) as Promise<RequestRow>;
  },

  submitOffer: async (
    userId: string,
    requestId: string,
    input: SubmitOfferInput,
    offlineOperationId?: string | null
  ): Promise<RequestOffer> => {
    if (offlineOperationId) {
      const existingOperation = await prisma.requestOffer.findUnique({
        where: { offlineOperationId },
      });
      if (existingOperation) {
        if (
          existingOperation.requestId !== requestId ||
          existingOperation.offererUserId !== userId
        ) {
          throw new ConflictError('Offline operation id already used', 'OFFLINE_OP_ID_CONFLICT');
        }
        return existingOperation;
      }
    }
    const request = await requestsRepository.findById(requestId);
    if (!request) throw new NotFoundError('Request not found', 'REQUEST_NOT_FOUND');
    if (request.status !== 'OPEN') {
      throw new ConflictError('This request is no longer accepting offers.', 'REQUEST_NOT_OPEN');
    }
    if (request.expiresAt && request.expiresAt.getTime() <= Date.now()) {
      throw new ConflictError('This request has expired.', 'REQUEST_EXPIRED');
    }
    if (request.customerId === userId) {
      throw new BadRequestError(
        'You cannot offer on your own request.',
        'CANNOT_OFFER_OWN_REQUEST'
      );
    }

    await assertCanSubmitOffer(request.type, userId);

    if (request.type === 'SERVICE' && request.serviceTypeId) {
      const seller = await sellersRepository.findByUserId(userId);
      const provider = seller
        ? await serviceProvidersRepository.findBySellerProfileId(seller.id)
        : null;
      if (!provider) {
        throw new ForbiddenError(
          'Only service providers can offer on service requests.',
          'NOT_A_SERVICE_PROVIDER'
        );
      }
      const supported = await prisma.serviceProviderServiceType.findFirst({
        where: { providerId: provider.id, serviceTypeId: request.serviceTypeId, isActive: true },
        select: { id: true },
      });
      if (!supported) {
        throw new ForbiddenError(
          'Your service provider profile does not support this service type.',
          'SERVICE_TYPE_NOT_SUPPORTED'
        );
      }
      if (request.city && !provider.serviceAreaCities.includes(request.city)) {
        throw new ForbiddenError(
          'You do not currently serve the requested city.',
          'SERVICE_CITY_NOT_SUPPORTED'
        );
      }
    }

    const existing = await requestOffersRepository.findByRequestAndOfferer(requestId, userId);
    const payload = {
      price: input.price,
      message: input.message,
      meta: input.meta as Prisma.InputJsonValue | undefined,
    };

    if (existing) {
      if (existing.status === 'WITHDRAWN') {
        return prisma.requestOffer.update({
          where: { id: existing.id },
          data: {
            price: payload.price,
            message: payload.message,
            meta: payload.meta ?? Prisma.JsonNull,
            status: 'PENDING',
            ...(offlineOperationId ? { offlineOperationId } : {}),
          },
        });
      }
      if (existing.status !== 'PENDING') {
        throw new ConflictError('This offer can no longer be revised.', 'OFFER_NOT_PENDING');
      }
      return requestOffersRepository.update(existing.id, { ...payload, offlineOperationId });
    }

    let created: RequestOffer;
    try {
      created = await requestOffersRepository.create(requestId, userId, {
        ...payload,
        offlineOperationId,
      });
    } catch (err: unknown) {
      // Two retries can arrive concurrently before either sees the operation
      // ID. Resolve the unique-key race to the already-created offer instead
      // of returning a 500 for a successful idempotent replay.
      if (
        offlineOperationId &&
        typeof err === 'object' &&
        err !== null &&
        'code' in err &&
        (err as { code?: string }).code === 'P2002'
      ) {
        const existingOperation = await prisma.requestOffer.findUnique({
          where: { offlineOperationId },
        });
        if (
          existingOperation &&
          existingOperation.requestId === requestId &&
          existingOperation.offererUserId === userId
        ) {
          return existingOperation;
        }
        if (existingOperation) {
          throw new ConflictError('Offline operation id already used', 'OFFLINE_OP_ID_CONFLICT');
        }
      }
      throw err;
    }

    // Fire-and-forget notification to the request owner
    const offererName =
      (await prisma.user.findUnique({ where: { id: userId }, select: { name: true } }))?.name ??
      'مستخدم';
    notificationEvents
      .onNewRequestOffer(request.customerId, requestId, created.id, offererName, request.title)
      .catch(err =>
        logger.error('Failed to create NEW_REQUEST_OFFER notification', { err, requestId })
      );

    return created;
  },

  withdrawOffer: async (
    userId: string,
    requestId: string,
    offerId: string
  ): Promise<RequestOffer> => {
    const offer = await requestOffersRepository.findById(offerId);
    if (!offer || offer.requestId !== requestId) {
      throw new NotFoundError('Offer not found on this request.', 'OFFER_NOT_FOUND');
    }
    if (offer.offererUserId !== userId) {
      throw new ForbiddenError('You can only withdraw your own offer.', 'NOT_YOUR_OFFER');
    }
    // T357 — conditional write closes the read→write race against acceptOffer.
    const result = await requestOffersRepository.withdrawIfPending(offerId, userId);
    if (result.count === 0) {
      throw new ConflictError('Only a pending offer can be withdrawn.', 'OFFER_NOT_PENDING');
    }
    return requestOffersRepository.findOfferById(offerId) as Promise<RequestOffer>;
  },

  acceptOffer: async (
    userId: string,
    requestId: string,
    offerId: string
  ): Promise<RequestRow & { conversationId?: string }> => {
    const request = await requestsRepository.findById(requestId);
    if (!request) throw new NotFoundError('Request not found', 'REQUEST_NOT_FOUND');
    if (request.customerId !== userId) {
      throw new ForbiddenError('Only the customer can accept an offer.', 'NOT_YOUR_REQUEST');
    }
    if (request.status !== 'OPEN') {
      throw new ConflictError('This request has already been decided.', 'REQUEST_NOT_OPEN');
    }
    const now = new Date();
    if (request.expiresAt && request.expiresAt.getTime() <= now.getTime()) {
      throw new ConflictError('This request has expired.', 'REQUEST_EXPIRED');
    }

    const offer = await requestOffersRepository.findById(offerId);
    if (!offer || offer.requestId !== requestId) {
      throw new NotFoundError('Offer not found on this request.', 'OFFER_NOT_FOUND');
    }
    if (offer.status !== 'PENDING') {
      throw new ConflictError('This offer is no longer available.', 'OFFER_NOT_PENDING');
    }

    const result = await prisma.$transaction(async tx => {
      const acceptResult = await requestsRepository.markAccepted(tx, requestId, offerId, now);
      if (acceptResult.count === 0) {
        throw new ConflictError('This request has already been decided.', 'REQUEST_NOT_OPEN');
      }
      // T358 — conditional accept inside tx; a concurrent withdraw cannot be overwritten.
      const offerAccept = await requestOffersRepository.accept(tx, offerId);
      if (offerAccept.count === 0) {
        throw new ConflictError('This offer is no longer available.', 'OFFER_NOT_PENDING');
      }
      await requestOffersRepository.declineOthers(tx, requestId, offerId);
      return tx.request.findUniqueOrThrow({ where: { id: requestId } });
    });

    notificationEvents
      .onRequestOfferAccepted(offer.offererUserId, requestId, offerId, request.title)
      .catch(err =>
        logger.error('Failed to create REQUEST_OFFER_ACCEPTED notification', { err, requestId })
      );

    let conversationId: string | undefined;
    try {
      const conversation = await conversationsService.startFromUser(userId, offer.offererUserId);
      conversationId = conversation.id;
    } catch (err) {
      logger.error('Failed to start conversation after request offer acceptance', {
        err,
        requestId,
      });
    }

    return { ...result, conversationId };
  },

  getMyOffers: async (
    userId: string,
    query: { page?: number; limit?: number; status?: RequestOfferStatus }
  ): Promise<PaginatedResult<OfferWithOfferer>> => {
    const { offers, total } = await requestOffersRepository.findManyByOfferer(userId, query);
    return {
      items: offers,
      meta: buildPaginationMeta(total, query.page ?? 1, query.limit ?? 20),
    };
  },

  /**
   * Marks OPEN rows past expiresAt as EXPIRED. Intended for cron / job runner.
   * Returns number of rows updated.
   */
  expireDueRequests: async (): Promise<number> => {
    const result = await requestsRepository.expireDue(new Date());
    if (result.count > 0) {
      logger.info('Expired open requests', { count: result.count });
    }
    return result.count;
  },
};
