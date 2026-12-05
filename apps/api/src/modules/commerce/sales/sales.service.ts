import { prisma } from '../../../config/prisma';
import { availabilityForStock } from '../../../shared/utils/stockAvailability';
import { userCache } from '../../../shared/cache/userCache';
import { Prisma, SalePaymentStatus } from '@prisma/client';
import { salesRepository } from './sales.repository';
import { invoicesService } from './invoices.service';
import { customersService } from '../customers/customers.service';
import { computeLoyaltyPoints, loyaltyPointsValue } from '../customers/loyalty';
import { couponsService } from '../coupons/coupons';
import { allocateDiscount } from '../coupons/coupons-math';
import { salesAuditService } from './sales-audit.service';
import { requireStoreAccess } from '../stores/store-members.service';
import {
  CreateSaleInput,
  UpdateSaleInput,
  ListSalesQuery,
  AddPaymentInput,
  UpdatePaymentInput,
  VoidPaymentInput,
  ReturnSaleInput,
  RemoveReturnInput,
  ScheduleInstallmentsInput,
  UpdateCostSettingsInput,
  UpdateProductCostInput,
  ReportQuery,
} from './sales.validation';
import { NotFoundError } from '../../../shared/errors/NotFoundError';
import { ForbiddenError } from '../../../shared/errors/ForbiddenError';
import { BadRequestError } from '../../../shared/errors/BadRequestError';
import { ConflictError } from '../../../shared/errors/ConflictError';
import { buildPaginationMeta, getPaginationParams } from '../../../shared/http/pagination';

const roundMoney = (n: number) => Math.round(n * 100) / 100;

const buildSalesReportWhere = (
  userId: string,
  query: ReportQuery
): Prisma.SaleRecordWhereInput => ({
  sellerId: userId,
  ...(query.storeId ? { storeId: query.storeId } : {}),
  ...(query.status ? { paymentStatus: query.status } : {}),
  ...(query.from || query.to
    ? {
        soldAt: {
          ...(query.from ? { gte: query.from } : {}),
          ...(query.to ? { lte: query.to } : {}),
        },
      }
    : {}),
});

const salesReportSelect = {
  id: true,
  invoiceNumber: true,
  soldAt: true,
  buyerName: true,
  buyerPhone: true,
  entityTitle: true,
  totalPrice: true,
  refundedAmount: true,
  paidAmount: true,
  dueAmount: true,
  paymentStatus: true,
  currency: true,
  store: { select: { name: true } },
  items: {
    select: {
      title: true,
      quantity: true,
      returnedQuantity: true,
      unitPrice: true,
      lineTotal: true,
      costPrice: true,
    },
  },
} satisfies Prisma.SaleRecordSelect;

type SalesReportSale = Prisma.SaleRecordGetPayload<{ select: typeof salesReportSelect }>;

const mapSalesReportRows = (sales: SalesReportSale[]) =>
  sales.map(sale => {
    const cost = sale.items.reduce(
      (sum, item) =>
        sum +
        (item.costPrice === null
          ? 0
          : Number(item.costPrice) * Math.max(item.quantity - item.returnedQuantity, 0)),
      0
    );
    const revenue = Number(sale.totalPrice) - Number(sale.refundedAmount);
    return {
      id: sale.id,
      invoiceNumber: sale.invoiceNumber,
      soldAt: sale.soldAt,
      buyerName: sale.buyerName,
      buyerPhone: sale.buyerPhone,
      storeName: sale.store?.name ?? null,
      title: sale.entityTitle,
      quantity: sale.items.reduce(
        (sum, item) => sum + Math.max(item.quantity - item.returnedQuantity, 0),
        0
      ),
      revenue: roundMoney(revenue),
      cost: roundMoney(cost),
      profit: roundMoney(revenue - cost),
      paid: roundMoney(Number(sale.paidAmount)),
      due: roundMoney(Number(sale.dueAmount)),
      refunded: roundMoney(Number(sale.refundedAmount)),
      status: sale.paymentStatus,
      currency: sale.currency,
    };
  });
const sameDate = (left: Date | null | undefined, right: Date | null | undefined) =>
  left == null || right == null
    ? left == null && right == null
    : left.getTime() === right.getTime();

const paymentOperationMatches = (
  existing: {
    saleId: string;
    amount: Prisma.Decimal | number | string;
    method: string;
    transferRef: string | null;
    paidAt: Date;
    note: string | null;
  },
  saleId: string,
  input: AddPaymentInput
) =>
  existing.saleId === saleId &&
  roundMoney(Number(existing.amount)) === roundMoney(input.amount) &&
  existing.method === input.method &&
  (existing.transferRef ?? null) === (input.transferRef ?? null) &&
  (existing.note ?? null) === (input.note ?? null) &&
  (input.paidAt === undefined || sameDate(existing.paidAt, input.paidAt));

const returnOperationMatches = (
  existing: {
    saleId: string;
    itemId: string | null;
    quantity: number;
    refundAmount: Prisma.Decimal | number | string;
    reason: string;
    reasonNote: string | null;
    restockedToInventory: boolean;
  },
  saleId: string,
  itemId: string,
  input: ReturnSaleInput
) =>
  existing.saleId === saleId &&
  existing.itemId === itemId &&
  existing.quantity === input.quantity &&
  roundMoney(Number(existing.refundAmount)) === roundMoney(input.refundAmount) &&
  existing.reason === input.reason &&
  (existing.reasonNote ?? null) === (input.reasonNote ?? null) &&
  existing.restockedToInventory === input.restockedToInventory;

const computeStatus = (total: number, paid: number, dueDate?: Date | null): SalePaymentStatus => {
  const due = roundMoney(Math.max(total - paid, 0));
  if (due <= 0) return 'PAID';
  if (paid <= 0 && dueDate && dueDate < new Date()) return 'OVERDUE';
  if (dueDate && dueDate < new Date()) return 'OVERDUE';
  return paid > 0 ? 'PARTIAL' : 'UNPAID';
};

const installmentNoFromPaymentNote = (note: string | null): number | null => {
  const match = /^INSTALLMENT:(\d+)$/.exec(note ?? '');
  return match ? Number(match[1]) : null;
};

const installmentStatusFor = (
  amount: number,
  paid: number,
  dueDate: Date
): 'PAID' | 'PARTIAL' | 'OVERDUE' | 'PENDING' => {
  if (paid >= amount) return 'PAID';
  if (paid > 0) return 'PARTIAL';
  return dueDate < new Date() ? 'OVERDUE' : 'PENDING';
};

/**
 * Keep installments consistent after a payment was edited or voided.
 * - The installment the payment was collected against moves by the same delta.
 * - If the sale was fully settled before (installments.pay force-closed the rest as PAID)
 *   and is no longer settled, those force-closed installments are reopened.
 */
const reconcileInstallmentsAfterPaymentChange = async (
  tx: Prisma.TransactionClient,
  saleId: string,
  paymentNote: string | null,
  delta: number,
  dueBefore: number,
  dueAfter: number
) => {
  const installmentNo = installmentNoFromPaymentNote(paymentNote);
  if (installmentNo !== null && delta !== 0) {
    const installment = await tx.saleInstallment.findUnique({
      where: { saleId_installmentNo: { saleId, installmentNo } },
    });
    if (installment) {
      const nextPaid = roundMoney(Number(installment.paidAmount ?? 0) + delta);
      if (nextPaid < 0 || nextPaid > Number(installment.amount)) {
        throw new BadRequestError(
          'Payment exceeds the installment balance.',
          'PAYMENT_EXCEEDS_INSTALLMENT'
        );
      }
      await tx.saleInstallment.update({
        where: { id: installment.id },
        data: {
          paidAmount: nextPaid,
          status: installmentStatusFor(Number(installment.amount), nextPaid, installment.dueDate),
          paidAt: nextPaid >= Number(installment.amount) ? (installment.paidAt ?? new Date()) : null,
        },
      });
    }
  }
  if (dueBefore <= 0 && dueAfter > 0) {
    const closed = await tx.saleInstallment.findMany({ where: { saleId, status: 'PAID' } });
    for (const row of closed) {
      const paid = Number(row.paidAmount ?? 0);
      if (paid >= Number(row.amount)) continue;
      await tx.saleInstallment.update({
        where: { id: row.id },
        data: { status: installmentStatusFor(Number(row.amount), paid, row.dueDate), paidAt: null },
      });
    }
  }
};

const getPeriodStart = (end: Date, period: 'day' | 'week' | 'month' | 'year'): Date => {
  const start = new Date(end);
  if (period === 'day') start.setDate(start.getDate() - 1);
  if (period === 'week') start.setDate(start.getDate() - 7);
  if (period === 'month') start.setMonth(start.getMonth() - 1);
  if (period === 'year') start.setFullYear(start.getFullYear() - 1);
  return start;
};

const getPreviousPeriodStart = (end: Date, currentStart: Date): Date =>
  new Date(currentStart.getTime() - (end.getTime() - currentStart.getTime()));

const buildComparison = (
  period: 'week' | 'month' | 'year',
  current: Awaited<ReturnType<typeof salesRepository.summary>>,
  previous: Awaited<ReturnType<typeof salesRepository.summary>>
) => ({
  period,
  current,
  previous,
  revenueChangePercentage:
    previous.totalRevenue === 0
      ? current.totalRevenue === 0
        ? 0
        : null
      : roundMoney(((current.totalRevenue - previous.totalRevenue) / previous.totalRevenue) * 100),
});

const ensureEntityOwnership = async (userId: string, input: CreateSaleInput) => {
  if (input.entityType === 'FREE') {
    // A caller-supplied storeId is still a tenant boundary even for manual
    // (FREE) sales. Resolve and authorize it before persisting the relation;
    // use the canonical store ID returned by the access gate, not raw input.
    const storeId = input.storeId
      ? (await requireStoreAccess(userId, input.storeId, 'manageProducts')).store.id
      : null;
    return { storeId, costPrice: input.costPrice ?? null, imageUrl: input.entityImageUrl ?? null };
  }

  if (!input.entityId)
    throw new BadRequestError(
      'entityId is required for this sale type.',
      'SALE_ENTITY_ID_REQUIRED'
    );

  if (input.entityType === 'PRODUCT') {
    const product = await prisma.product.findUnique({
      where: { id: input.entityId },
      select: {
        id: true,
        name: true,
        images: true,
        price: true,
        wholesalePrice: true,
        costPrice: true,
        storeId: true,
        status: true,
      },
    });
    if (!product || product.status === 'DELETED')
      throw new NotFoundError('Product not found.', 'PRODUCT_NOT_FOUND');
    const access = await requireStoreAccess(userId, product.storeId, 'manageProducts');
    if (input.storeId && input.storeId !== product.storeId)
      throw new BadRequestError(
        'storeId does not match the selected product.',
        'STORE_PRODUCT_MISMATCH'
      );
    return {
      storeId: access.store.id,
      costPrice: input.costPrice ?? (product.costPrice == null ? null : Number(product.costPrice)),
      imageUrl: input.entityImageUrl ?? product.images[0] ?? null,
    };
  }

  if (input.entityType === 'AD') {
    const ad = await prisma.ad.findUnique({
      where: { id: input.entityId },
      select: { id: true, userId: true, storeId: true, title: true, images: true, status: true },
    });
    if (!ad) throw new NotFoundError('Ad not found.', 'AD_NOT_FOUND');
    if (ad.userId !== userId) throw new ForbiddenError('You do not own this ad.', 'NOT_YOUR_AD');
    if (input.storeId && input.storeId !== ad.storeId)
      throw new BadRequestError('storeId does not match the selected ad.', 'STORE_AD_MISMATCH');
    if (ad.storeId) await requireStoreAccess(userId, ad.storeId, 'manageAds');
    return {
      storeId: ad.storeId,
      costPrice: input.costPrice ?? null,
      imageUrl: input.entityImageUrl ?? ad.images[0] ?? null,
    };
  }

  const listing = await prisma.serviceListing.findUnique({
    where: { id: input.entityId },
    include: { provider: { select: { sellerProfile: { select: { userId: true } } } } },
  });
  if (!listing) throw new NotFoundError('Service listing not found.', 'SERVICE_NOT_FOUND');
  if (listing.provider.sellerProfile.userId !== userId)
    throw new ForbiddenError('You do not own this service.', 'NOT_YOUR_SERVICE');
  if (input.serviceRequestId) {
    const request = await prisma.serviceRequest.findUnique({
      where: { id: input.serviceRequestId },
      select: { listingId: true },
    });
    if (!request || request.listingId !== listing.id)
      throw new BadRequestError(
        'serviceRequestId does not belong to the selected service.',
        'SERVICE_REQUEST_MISMATCH'
      );
  }
  if (input.storeId) await requireStoreAccess(userId, input.storeId, 'manageProducts');
  return {
    storeId: input.storeId ?? null,
    costPrice: input.costPrice ?? null,
    imageUrl: input.entityImageUrl ?? listing.images[0] ?? null,
  };
};

// Spread a cart-level discount over the POS line totals (the sum stays exact).
const applyCartDiscount = (
  pos: { items: Array<{ lineTotal: number }>; total: number },
  discount: number
) => {
  const shares = allocateDiscount(
    pos.items.map(item => item.lineTotal),
    discount
  );
  pos.items.forEach((item, i) => {
    item.lineTotal = roundMoney(item.lineTotal - shares[i]);
  });
  pos.total = roundMoney(pos.total - discount);
};

const resolveCustomer = async (
  tx: Prisma.TransactionClient,
  sellerId: string,
  input: CreateSaleInput
) => {
  if (input.customerId) {
    const customer = await tx.customer.findFirst({ where: { id: input.customerId, sellerId } });
    if (!customer) throw new NotFoundError('Customer not found.', 'CUSTOMER_NOT_FOUND');
    return customer;
  }
  const phone = customersService.normalizePhone(input.buyerPhone);
  if (!phone) return null;
  const existing = await tx.customer.findFirst({ where: { sellerId, phone } });
  if (existing) return existing;
  return tx.customer.create({
    data: { seller: { connect: { id: sellerId } }, name: input.buyerName, phone, tags: [] },
  });
};

const recomputeCustomer = async (
  tx: Prisma.TransactionClient,
  sellerId: string,
  customerId: string
) => {
  // Serialize aggregate refreshes for a customer, even when concurrent transactions
  // mutate different sales belonging to that same customer. Under READ COMMITTED,
  // the aggregate below then observes transactions that committed while this lock waited.
  const lockedCustomer = await tx.$queryRaw<Array<{ id: string }>>(
    Prisma.sql`SELECT "id" FROM "sales_customers" WHERE "id" = ${customerId} AND "sellerId" = ${sellerId} FOR UPDATE`
  );
  if (!lockedCustomer.length) return;

  // Aggregate in PostgreSQL instead of materializing every historical sale for this customer.
  const aggregate = await tx.saleRecord.aggregate({
    where: { sellerId, customerId },
    _sum: { totalPrice: true, refundedAmount: true, dueAmount: true },
    _count: { _all: true },
    _min: { soldAt: true },
    _max: { soldAt: true },
  });
  const totalSpent =
    Number(aggregate._sum.totalPrice ?? 0) - Number(aggregate._sum.refundedAmount ?? 0);
  const totalDue = Number(aggregate._sum.dueAmount ?? 0);
  const redeemed = await tx.saleRecord.aggregate({
    where: { sellerId, customerId },
    _sum: { loyaltyPointsRedeemed: true },
  });
  await tx.customer.update({
    where: { id: customerId },
    data: {
      totalSpent,
      totalDue,
      purchaseCount: aggregate._count._all,
      loyaltyPoints: computeLoyaltyPoints(
        totalSpent,
        totalDue,
        redeemed._sum.loyaltyPointsRedeemed ?? 0
      ),
      firstPurchaseAt: aggregate._min.soldAt,
      lastPurchaseAt: aggregate._max.soldAt,
    },
  });
};

const lockProduct = async (
  tx: Prisma.TransactionClient,
  productId: string,
  options: { allowDeleted?: boolean } = {}
) => {
  const rows = await tx.$queryRaw<
    Array<{ id: string; storeId: string; stockQuantity: number | null; status: string }>
  >(
    Prisma.sql`SELECT "id", "storeId", "stockQuantity", "status" FROM "products" WHERE "id" = ${productId} FOR UPDATE`
  );
  const product = rows[0];
  // Normal sale creation must reject deleted products. Reconciliation paths (sale
  // deletion and returns) may still need the historical row to restore inventory
  // and preserve stock-movement accounting after a product was soft-deleted.
  if (!product || (product.status === 'DELETED' && !options.allowDeleted))
    throw new NotFoundError('Product not found.', 'PRODUCT_NOT_FOUND');
  return product;
};

// Serialize payment and return mutations for a sale. Reading the sale only after
// acquiring this row lock prevents concurrent requests from validating stale totals.
const lockSaleForUpdate = async (tx: Prisma.TransactionClient, saleId: string) => {
  const rows = await tx.$queryRaw<Array<{ id: string }>>(
    Prisma.sql`SELECT "id" FROM "sale_records" WHERE "id" = ${saleId} FOR UPDATE`
  );
  if (!rows.length) throw new NotFoundError('Sale not found.', 'SALE_NOT_FOUND');
  const sale = await tx.saleRecord.findUnique({
    where: { id: saleId },
    include: {
      items: {
        include: {
          returns: { select: { quantity: true, refundAmount: true, restockedToInventory: true } },
        },
      },
    },
  });
  if (!sale) throw new NotFoundError('Sale not found.', 'SALE_NOT_FOUND');
  return sale;
};

const preparePosItems = async (userId: string, input: CreateSaleInput) => {
  if (!input.items?.length) return null;
  const seen = new Set<string>();
  const prepared = [] as Array<{
    productId: string;
    title: string;
    imageUrl: string | null;
    storeId: string;
    quantity: number;
    unitPrice: number;
    discount: number;
    costPrice: number | null;
    lineTotal: number;
  }>;
  let storeId: string | null = null;

  // Resolve the cart's product records in one bounded query rather than one
  // lookup per line item. The schema caps POS carts at 200 lines; duplicate
  // IDs are rejected before the query so the returned map is deterministic.
  for (const item of input.items) {
    if (seen.has(item.productId))
      throw new BadRequestError(
        'The same product cannot appear twice in a POS cart.',
        'DUPLICATE_POS_PRODUCT'
      );
    seen.add(item.productId);
  }

  const products = await prisma.product.findMany({
    where: { id: { in: Array.from(seen) } },
    select: {
      id: true,
      name: true,
      images: true,
      price: true,
      costPrice: true,
      storeId: true,
      status: true,
    },
  });
  const productsById = new Map(products.map(product => [product.id, product]));
  let authorizedStoreId: string | null = null;

  for (const item of input.items) {
    const product = productsById.get(item.productId);
    if (!product || product.status === 'DELETED')
      throw new NotFoundError('Product not found.', 'PRODUCT_NOT_FOUND');

    if (storeId && storeId !== product.storeId) {
      // Preserve the former authorization boundary for a cross-store cart:
      // prove access to the second store before returning the single-store
      // validation error. Valid carts still perform only one access check.
      await requireStoreAccess(userId, product.storeId, 'manageProducts');
      throw new BadRequestError(
        'A POS sale must contain products from the same store.',
        'POS_MULTI_STORE_NOT_SUPPORTED'
      );
    }

    if (!storeId) {
      storeId = product.storeId;
      // Every accepted POS cart belongs to one store. Authorize that store
      // once, not once per product line.
      const access = await requireStoreAccess(userId, storeId, 'manageProducts');
      authorizedStoreId = access.store.id;
    }

    const unitPrice = roundMoney(item.unitPrice);
    const discount = roundMoney(item.discount ?? 0);
    const lineTotal = roundMoney(Math.max(unitPrice - discount, 0) * item.quantity);
    prepared.push({
      productId: product.id,
      title: product.name,
      imageUrl: product.images[0] ?? null,
      storeId: product.storeId,
      quantity: item.quantity,
      unitPrice,
      discount,
      costPrice: product.costPrice == null ? null : Number(product.costPrice),
      lineTotal,
    });
  }
  return {
    items: prepared,
    storeId: authorizedStoreId ?? storeId!,
    total: roundMoney(prepared.reduce((s, item) => s + item.lineTotal, 0)),
    quantity: prepared.reduce((s, item) => s + item.quantity, 0),
  };
};

// Public sales statistics are currently calculated directly by
// modules/commerce/sales/public-stats.controller.ts. Do not maintain the legacy
// SalesStatsCache row until a read path is implemented; its former writes were
// write-only, added post-commit database work, and silently swallowed failures.

export const salesService = {
  getCostSettings: async (userId: string) => {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { salesCostTrackingEnabled: true },
    });
    return { enabled: user?.salesCostTrackingEnabled ?? true };
  },

  updateCostSettings: async (userId: string, input: UpdateCostSettingsInput) => {
    const user = await prisma.user.update({
      where: { id: userId },
      data: { salesCostTrackingEnabled: input.enabled },
      select: { salesCostTrackingEnabled: true },
    });
    await userCache.invalidate(userId);
    return { enabled: user.salesCostTrackingEnabled };
  },

  listCostProducts: async (
    userId: string,
    query: { page?: number; limit?: number; q?: string } = {}
  ) => {
    const { page = 1, limit = 50, q } = query;
    const { skip, take } = getPaginationParams({ page, limit });
    const search = q?.trim();
    const where: Prisma.ProductWhereInput = {
      status: { not: 'DELETED' },
      store: { sellerProfile: { userId } },
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: 'insensitive' } },
              { store: { name: { contains: search, mode: 'insensitive' } } },
            ],
          }
        : {}),
    };
    const [items, total] = await Promise.all([
      prisma.product.findMany({
        where,
        select: {
          id: true,
          storeId: true,
          name: true,
          price: true,
          costPrice: true,
          stockQuantity: true,
          availability: true,
          // The cost table renders text/value only; loading every image URL
          // for every row added needless response and heap pressure.
          store: { select: { id: true, name: true } },
        },
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
        skip,
        take,
      }),
      prisma.product.count({ where }),
    ]);
    return { items, pagination: buildPaginationMeta(total, page, limit) };
  },

  updateProductCost: async (userId: string, productId: string, input: UpdateProductCostInput) => {
    const product = await prisma.product.findUnique({
      where: { id: productId },
      select: { id: true, storeId: true },
    });
    if (!product) throw new NotFoundError('Product not found.', 'PRODUCT_NOT_FOUND');
    const store = await prisma.storeDetails.findFirst({
      where: { id: product.storeId, sellerProfile: { userId } },
      select: { id: true },
    });
    if (!store) throw new ForbiddenError('You do not own this product.', 'NOT_YOUR_PRODUCT');
    return prisma.product.update({
      where: { id: productId },
      data: { costPrice: input.costPrice },
      select: {
        id: true,
        storeId: true,
        name: true,
        price: true,
        costPrice: true,
        stockQuantity: true,
        availability: true,
        images: true,
        store: { select: { id: true, name: true } },
      },
    });
  },

  create: async (userId: string, input: CreateSaleInput, offlineOperationId?: string) => {
    if (offlineOperationId) {
      const existing = await prisma.saleRecord.findFirst({
        where: { sellerId: userId, offlineOperationId },
      });
      if (existing) {
        const replay = await salesRepository.findById(existing.id);
        // Same key with a different single-line payload is a client bug, not a replay.
        if (
          replay &&
          !input.manualItems?.length &&
          !input.items?.length &&
          (Number(replay.quantity) !== Number(input.quantity) ||
            Number(replay.unitPrice) !== Number(input.unitPrice))
        ) {
          throw new ConflictError(
            'Sale operation id was already used with a different payload.',
            'SALE_OPERATION_CONFLICT',
            // The original sale is already stored; clients use this to show it
            // instead of retrying forever.
            { existingSaleId: existing.id }
          );
        }
        return replay;
      }
    }

    const pos = await preparePosItems(userId, input);
    const manualItems = input.manualItems?.map(item => ({
      title: item.title.trim(),
      quantity: item.quantity,
      unitPrice: roundMoney(item.unitPrice),
      lineTotal: roundMoney(item.unitPrice * item.quantity),
    }));
    const entity = pos
      ? { storeId: pos.storeId, costPrice: null, imageUrl: pos.items[0]?.imageUrl ?? null }
      : await ensureEntityOwnership(userId, input);
    // Coupon: POS carts only. The discount is spread over the line totals, so item
    // totals, returns and margins keep summing to the sale total.
    let appliedCoupon: { id: string; code: string; discount: number } | null = null;
    if (input.couponCode) {
      if (!pos)
        throw new BadRequestError('Coupons apply to POS carts only.', 'COUPON_POS_ONLY');
      const resolved = await couponsService.resolve(pos.storeId, input.couponCode, pos.total);
      applyCartDiscount(pos, resolved.discount);
      appliedCoupon = { id: resolved.coupon.id, code: resolved.coupon.code, discount: resolved.discount };
    }
    // Loyalty redemption: POS carts only, applied after the coupon. The balance itself
    // is verified under the customer row lock inside the transaction.
    let redeemedPoints = 0;
    let loyaltyDiscount = 0;
    if (input.redeemPoints) {
      if (!pos)
        throw new BadRequestError('Points apply to POS carts only.', 'LOYALTY_POS_ONLY');
      loyaltyDiscount = loyaltyPointsValue(input.redeemPoints);
      if (loyaltyDiscount > pos.total)
        throw new BadRequestError('Points exceed the cart total.', 'LOYALTY_EXCEEDS_TOTAL');
      redeemedPoints = input.redeemPoints;
      applyCartDiscount(pos, loyaltyDiscount);
    }
    const costTracking = await salesService.getCostSettings(userId);
    const effectiveCostPrice = costTracking.enabled ? entity.costPrice : null;
    const total =
      pos?.total ??
      (manualItems
        ? roundMoney(manualItems.reduce((sum, item) => sum + item.lineTotal, 0))
        : roundMoney(input.unitPrice * input.quantity));
    const initialPaid = roundMoney(input.payment?.amount ?? input.paidAmount ?? 0);
    if (initialPaid > total)
      throw new BadRequestError('Paid amount cannot exceed total.', 'PAYMENT_EXCEEDS_TOTAL');

    return prisma
      .$transaction(async tx => {
        const customer = await resolveCustomer(tx, userId, input);
        if (redeemedPoints) {
          if (!customer)
            throw new BadRequestError('Redeeming points needs a customer.', 'LOYALTY_CUSTOMER_REQUIRED');
          const locked = await tx.$queryRaw<Array<{ loyaltyPoints: number }>>(
            Prisma.sql`SELECT "loyaltyPoints" FROM "sales_customers" WHERE "id" = ${customer.id} FOR UPDATE`
          );
          if (!locked.length || locked[0].loyaltyPoints < redeemedPoints)
            throw new BadRequestError('Not enough loyalty points.', 'INSUFFICIENT_LOYALTY_POINTS');
        }
        const invoiceNumber = await invoicesService.nextInvoiceNumber(tx, userId);
        const dueAmount = roundMoney(total - initialPaid);
        const status = computeStatus(total, initialPaid, input.dueDate);
        const manualQuantity = manualItems?.reduce((sum, item) => sum + item.quantity, 0);
        const saleQuantity = pos?.quantity ?? manualQuantity ?? input.quantity;
        const saleUnitPrice =
          pos || manualItems ? roundMoney(total / Math.max(1, saleQuantity)) : input.unitPrice;
        const saleCostPrice =
          pos && costTracking.enabled
            ? (() => {
                const cost = pos.items.reduce(
                  (s, item) => s + (item.costPrice ?? 0) * item.quantity,
                  0
                );
                return saleQuantity ? roundMoney(cost / saleQuantity) : null;
              })()
            : effectiveCostPrice;
        const saleTitle = pos
          ? pos.items.length === 1
            ? pos.items[0].title
            : `${pos.items[0].title} + ${pos.items.length - 1} منتجات`
          : manualItems
            ? `${manualItems[0].title} + ${manualItems.length - 1} أصناف`
            : input.entityTitle;

        if (appliedCoupon) await couponsService.consume(tx, appliedCoupon.id);
        const sale = await salesRepository.create(tx, {
          seller: { connect: { id: userId } },
          ...(appliedCoupon
            ? {
                coupon: { connect: { id: appliedCoupon.id } },
                couponCode: appliedCoupon.code,
                couponDiscount: appliedCoupon.discount,
              }
            : {}),
          ...(redeemedPoints
            ? { loyaltyPointsRedeemed: redeemedPoints, loyaltyDiscount }
            : {}),
          ...(entity.storeId ? { store: { connect: { id: entity.storeId } } } : {}),
          ...(customer ? { customer: { connect: { id: customer.id } } } : {}),
          ...(input.serviceRequestId
            ? { serviceRequest: { connect: { id: input.serviceRequestId } } }
            : {}),
          entityType: input.entityType,
          entityId: pos ? (pos.items.length === 1 ? pos.items[0].productId : null) : input.entityId,
          entityTitle: saleTitle,
          entityImageUrl: entity.imageUrl,
          quantity: saleQuantity,
          unitPrice: saleUnitPrice,
          costPrice: saleCostPrice,
          totalPrice: total,
          currency: input.currency,
          invoiceNumber,
          buyerName: input.buyerName,
          buyerPhone: customersService.normalizePhone(input.buyerPhone),
          paymentStatus: status,
          paidAmount: initialPaid,
          dueAmount,
          dueDate: input.dueDate,
          note: input.note,
          internalNote: input.internalNote,
          soldAt: input.soldAt ?? new Date(),
          offlineOperationId: offlineOperationId ?? null,
        });

        if (pos) {
          // Acquire product row locks in a stable order. Two carts containing the
          // same products in different UI orders would otherwise lock rows in
          // opposite orders and could deadlock under concurrent checkout.
          const itemsForStockMutation = [...pos.items].sort((a, b) =>
            a.productId.localeCompare(b.productId)
          );
          for (const item of itemsForStockMutation) {
            const product = await lockProduct(tx, item.productId);
            if (product.storeId !== item.storeId)
              throw new ConflictError(
                'Product store changed during sale.',
                'PRODUCT_STORE_CHANGED'
              );
            const previous = product.stockQuantity;
            if (previous !== null && item.quantity > previous)
              throw new BadRequestError(
                `Insufficient stock for ${item.title}.`,
                'INSUFFICIENT_STOCK'
              );
            const next = previous === null ? null : previous - item.quantity;
            const movement = await tx.stockMovement.create({
              data: {
                productId: product.id,
                storeId: product.storeId,
                changedByUserId: userId,
                previousQuantity: previous,
                newQuantity: next,
                delta: -item.quantity,
                reason: `SALE:${sale.id}:${item.productId}`,
              },
            });
            await tx.saleItem.create({
              data: {
                saleId: sale.id,
                productId: item.productId,
                entityType: 'PRODUCT',
                entityId: item.productId,
                title: item.title,
                imageUrl: item.imageUrl,
                quantity: item.quantity,
                unitPrice: item.unitPrice,
                costPrice: costTracking.enabled ? item.costPrice : null,
                lineTotal: item.lineTotal,
                stockMovementId: movement.id,
              },
            });
            if (next !== null)
              await tx.product.update({
                where: { id: product.id },
                data: {
                  stockQuantity: next,
                  availability: availabilityForStock(next),
                },
              });
          }
        } else if (manualItems) {
          await tx.saleItem.createMany({
            data: manualItems.map(item => ({
              saleId: sale.id,
              productId: null,
              entityType: 'FREE' as const,
              entityId: null,
              title: item.title,
              imageUrl: null,
              quantity: item.quantity,
              unitPrice: item.unitPrice,
              costPrice: null,
              lineTotal: item.lineTotal,
              stockMovementId: null,
            })),
          });
        } else {
          await tx.saleItem.create({
            data: {
              saleId: sale.id,
              productId: input.entityType === 'PRODUCT' ? (input.entityId ?? null) : null,
              entityType: input.entityType,
              entityId: input.entityId ?? null,
              title: input.entityTitle,
              imageUrl: entity.imageUrl,
              quantity: input.quantity,
              unitPrice: input.unitPrice,
              costPrice: effectiveCostPrice,
              lineTotal: total,
              stockMovementId: null,
            },
          });
        }

        if (input.payments?.length) {
          const paymentTotal = roundMoney(
            input.payments.reduce((sum, payment) => sum + payment.amount, 0)
          );
          if (paymentTotal !== initialPaid)
            throw new BadRequestError(
              'Payment methods total must equal paidAmount.',
              'PAYMENTS_TOTAL_MISMATCH'
            );
          for (const payment of input.payments)
            await salesRepository.addPayment(tx, {
              sale: { connect: { id: sale.id } },
              amount: payment.amount,
              method: payment.method,
              transferRef: payment.transferRef,
              note: payment.note,
            });
        } else if (input.payment && initialPaid > 0) {
          await salesRepository.addPayment(tx, {
            sale: { connect: { id: sale.id } },
            amount: initialPaid,
            method: input.payment.method,
            transferRef: input.payment.transferRef,
            note: input.payment.note,
          });
        }

        if (input.installments?.length) {
          const seen = new Set<number>();
          for (const installment of input.installments) {
            if (seen.has(installment.installmentNo))
              throw new BadRequestError(
                'Duplicate installment number.',
                'DUPLICATE_INSTALLMENT_NO'
              );
            seen.add(installment.installmentNo);
          }
          await tx.saleInstallment.createMany({
            data: input.installments.map(i => ({
              saleId: sale.id,
              installmentNo: i.installmentNo,
              amount: i.amount,
              dueDate: i.dueDate,
              note: i.note,
            })),
          });
        }

        if (!pos && input.entityType === 'PRODUCT' && input.entityId) {
          const product = await lockProduct(tx, input.entityId);
          if (product.storeId !== entity.storeId)
            throw new ConflictError('Product store changed during sale.', 'PRODUCT_STORE_CHANGED');
          const previous = product.stockQuantity;
          if (previous !== null && input.quantity > previous) {
            throw new BadRequestError('Insufficient stock for this product.', 'INSUFFICIENT_STOCK');
          }
          const next = previous === null ? null : previous - input.quantity;
          const movement = await tx.stockMovement.create({
            data: {
              productId: product.id,
              storeId: product.storeId,
              changedByUserId: userId,
              previousQuantity: previous,
              newQuantity: next,
              delta: -input.quantity,
              reason: `SALE:${sale.id}`,
            },
          });
          await tx.saleRecord.update({
            where: { id: sale.id },
            data: { stockMovementId: movement.id },
          });
          await tx.saleItem.updateMany({
            where: { saleId: sale.id },
            data: { stockMovementId: movement.id },
          });
          if (next !== null)
            await tx.product.update({
              where: { id: product.id },
              data: {
                stockQuantity: next,
                availability: availabilityForStock(next),
              },
            });
        }

        if (customer) await recomputeCustomer(tx, userId, customer.id);
        return salesRepository.findByIdTx(tx, sale.id);
      })
      .catch(async error => {
        if (
          offlineOperationId &&
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002'
        ) {
          const existing = await prisma.saleRecord.findFirst({
            where: { sellerId: userId, offlineOperationId },
          });
          if (existing) return salesRepository.findById(existing.id);
        }
        throw error;
      });
  },
  list: (userId: string, query: ListSalesQuery) => salesRepository.findForSeller(userId, query),

  getById: async (userId: string, id: string) => {
    const sale = await salesRepository.findById(id);
    if (!sale || sale.sellerId !== userId)
      throw new NotFoundError('Sale not found.', 'SALE_NOT_FOUND');
    return sale;
  },

  update: async (userId: string, id: string, input: UpdateSaleInput) => {
    // Serialize edits with payments, returns and deletion. Computing derived
    // payment fields from a pre-transaction snapshot could otherwise overwrite
    // a payment/return committed while this edit was waiting to write.
    await salesService.getById(userId, id); // preserve the usual not-found path
    const { reason, customerId, unitPrice, quantity, ...plain } = input;
    return prisma.$transaction(async tx => {
      const sale = await lockSaleForUpdate(tx, id);
      if (sale.sellerId !== userId) throw new NotFoundError('Sale not found.', 'SALE_NOT_FOUND');
      const data: Prisma.SaleRecordUncheckedUpdateInput = { ...plain };
      const dueDate = input.dueDate === undefined ? sale.dueDate : input.dueDate;
      const paid = roundMoney(Number(sale.paidAmount));
      let totalPrice = roundMoney(Number(sale.totalPrice));

      // Re-link the sale to another customer (or detach it).
      let newCustomerId: string | null | undefined;
      if (customerId !== undefined) {
        if (customerId !== null) {
          const customer = await tx.customer.findFirst({
            where: { id: customerId, sellerId: userId },
          });
          if (!customer) throw new NotFoundError('Customer not found.', 'CUSTOMER_NOT_FOUND');
          if (plain.buyerName === undefined) data.buyerName = customer.name;
          if (plain.buyerPhone === undefined && customer.phone) data.buyerPhone = customer.phone;
        }
        newCustomerId = customerId;
        data.customerId = customerId;
      }

      // Price / quantity: only for a plain single-line sale, so no line total, return or discount can drift.
      if (unitPrice !== undefined || quantity !== undefined) {
        if (sale.items.length !== 1)
          throw new BadRequestError(
            'Price and quantity can only be edited on a single-item sale.',
            'SALE_EDIT_MULTI_ITEM'
          );
        const item = sale.items[0];
        if (Number(sale.refundedAmount) > 0 || item.returnedQuantity > 0)
          throw new BadRequestError(
            'Cancel the returns before editing price or quantity.',
            'SALE_EDIT_HAS_RETURNS'
          );
        if (
          roundMoney(Number(item.unitPrice) * item.quantity) !== roundMoney(Number(item.lineTotal)) ||
          roundMoney(Number(item.lineTotal)) !== totalPrice
        )
          throw new BadRequestError(
            'This sale has a discount, so its price cannot be edited.',
            'SALE_EDIT_HAS_DISCOUNT'
          );
        const nextQty = quantity ?? item.quantity;
        const nextPrice = roundMoney(unitPrice ?? Number(item.unitPrice));
        const nextTotal = roundMoney(nextPrice * nextQty);
        if (nextTotal < paid)
          throw new BadRequestError(
            'The new total is lower than the amount already collected.',
            'SALE_TOTAL_BELOW_PAID'
          );
        const nextDue = roundMoney(nextTotal - paid);
        const openInstallments = await tx.saleInstallment.findMany({
          where: { saleId: sale.id, status: { not: 'PAID' } },
        });
        const openAmount = roundMoney(
          openInstallments.reduce(
            (sum, row) => sum + Math.max(Number(row.amount) - Number(row.paidAmount ?? 0), 0),
            0
          )
        );
        if (openAmount > nextDue)
          throw new BadRequestError(
            'The remaining installments exceed the new balance. Edit the installments first.',
            'SALE_TOTAL_BELOW_INSTALLMENTS'
          );

        const delta = nextQty - item.quantity;
        if (delta !== 0 && item.entityType === 'PRODUCT' && item.productId) {
          const product = await lockProduct(tx, item.productId, { allowDeleted: true });
          if (product.stockQuantity !== null) {
            const next = product.stockQuantity - delta;
            if (next < 0)
              throw new BadRequestError('Insufficient stock for this product.', 'INSUFFICIENT_STOCK');
            await tx.stockMovement.create({
              data: {
                productId: product.id,
                storeId: product.storeId,
                changedByUserId: userId,
                previousQuantity: product.stockQuantity,
                newQuantity: next,
                delta: -delta,
                reason: `SALE_EDIT:${sale.id}:${item.id}`,
              },
            });
            await tx.product.update({
              where: { id: product.id },
              data: { stockQuantity: next, availability: availabilityForStock(next) },
            });
          }
        }
        await tx.saleItem.update({
          where: { id: item.id },
          data: { quantity: nextQty, unitPrice: nextPrice, lineTotal: nextTotal },
        });
        data.quantity = nextQty;
        data.unitPrice = nextPrice;
        data.totalPrice = nextTotal;
        totalPrice = nextTotal;
      }

      const netTotal = roundMoney(totalPrice - Number(sale.refundedAmount));
      data.paymentStatus = computeStatus(netTotal, paid, dueDate);
      data.dueAmount = roundMoney(Math.max(netTotal - paid, 0));
      const updated = await tx.saleRecord.update({ where: { id: sale.id }, data });

      // Audit what was really stored (read from the updated row), not what was requested.
      const changedKeys = Object.keys(data) as Array<keyof typeof updated>;
      await salesAuditService.record(tx, {
        sellerId: userId,
        actorId: userId,
        action: 'SALE_UPDATED',
        entityType: 'SALE',
        entityId: sale.id,
        saleId: sale.id,
        customerId: updated.customerId,
        reason: reason ?? null,
        before: Object.fromEntries(changedKeys.map(k => [k, sale[k as keyof typeof sale]])),
        after: Object.fromEntries(changedKeys.map(k => [k, updated[k]])),
      });

      // Customer aggregates depend on totals, due amounts and soldAt.
      const affected = new Set<string>();
      if (sale.customerId) affected.add(sale.customerId);
      if (newCustomerId) affected.add(newCustomerId);
      const aggregatesChanged =
        input.soldAt !== undefined ||
        unitPrice !== undefined ||
        quantity !== undefined ||
        newCustomerId !== undefined;
      if (aggregatesChanged) for (const cid of affected) await recomputeCustomer(tx, userId, cid);
      return salesRepository.findByIdTx(tx, sale.id);
    });
  },

  remove: async (userId: string, id: string, reason?: string) => {
    // Keep the pre-transaction lookup for the usual authorization/error path,
    // then re-read under the sale row lock to serialize deletion with payments
    // and returns. All these operations lock the sale before any product row.
    await salesService.getById(userId, id);
    await prisma.$transaction(async tx => {
      const sale = await lockSaleForUpdate(tx, id);
      if (sale.sellerId !== userId) throw new NotFoundError('Sale not found.', 'SALE_NOT_FOUND');
      for (const item of sale.items) {
        if (item.entityType !== 'PRODUCT' || !item.productId) continue;
        const product = await lockProduct(tx, item.productId, { allowDeleted: true });
        // A returned quantity may already have been added back to inventory, but
        // returns marked restockedToInventory=false were never restored. On sale
        // deletion, restore every sold unit except units already restocked by a
        // return, rather than subtracting all returned quantities blindly.
        const alreadyRestocked = (item.returns ?? []).reduce(
          (sum, returned) => sum + (returned.restockedToInventory ? returned.quantity : 0),
          0
        );
        const restoreQty = Math.max(item.quantity - alreadyRestocked, 0);
        if (product.stockQuantity !== null && restoreQty > 0) {
          const next = product.stockQuantity + restoreQty;
          await tx.stockMovement.create({
            data: {
              productId: product.id,
              storeId: product.storeId,
              changedByUserId: userId,
              previousQuantity: product.stockQuantity,
              newQuantity: next,
              delta: restoreQty,
              reason: `SALE_DELETE:${sale.id}:${item.id}`,
            },
          });
          await tx.product.update({
            where: { id: product.id },
            data: {
              stockQuantity: next,
              availability: availabilityForStock(next),
            },
          });
        }
      }
      // Full snapshot (payments, installments, items) is written in the same transaction
      // as the delete: a deleted sale can never silently erase a debt or collected money.
      const fullSale = await salesRepository.findByIdTx(tx, sale.id);
      await salesAuditService.record(tx, {
        sellerId: userId,
        actorId: userId,
        action: 'SALE_DELETED',
        entityType: 'SALE',
        entityId: sale.id,
        saleId: sale.id,
        customerId: sale.customerId,
        reason: reason ?? null,
        before: fullSale,
      });
      if (sale.couponId) await couponsService.release(tx, sale.couponId);
      await salesRepository.delete(tx, sale.id);
      if (sale.customerId) await recomputeCustomer(tx, userId, sale.customerId);
    });
  },

  updatePayment: async (
    userId: string,
    saleId: string,
    paymentId: string,
    input: UpdatePaymentInput
  ) => {
    await salesService.getById(userId, saleId); // authorization before entering the transaction
    return prisma.$transaction(async tx => {
      const sale = await lockSaleForUpdate(tx, saleId);
      if (sale.sellerId !== userId) throw new NotFoundError('Sale not found.', 'SALE_NOT_FOUND');
      const payment = await tx.salePayment.findFirst({ where: { id: paymentId, saleId } });
      if (!payment) throw new NotFoundError('Payment not found.', 'PAYMENT_NOT_FOUND');

      const oldAmount = roundMoney(Number(payment.amount));
      const newAmount = input.amount === undefined ? oldAmount : roundMoney(input.amount);
      const netTotal = roundMoney(Number(sale.totalPrice) - Number(sale.refundedAmount));
      const paidBefore = roundMoney(Number(sale.paidAmount));
      const paidAfter = roundMoney(paidBefore - oldAmount + newAmount);
      if (paidAfter > netTotal) {
        throw new BadRequestError(
          'Corrected payment would exceed the sale total.',
          'PAYMENT_EXCEEDS_SALE_TOTAL'
        );
      }
      const dueBefore = roundMoney(Math.max(netTotal - paidBefore, 0));
      const dueAfter = roundMoney(Math.max(netTotal - paidAfter, 0));

      const updated = await tx.salePayment.update({
        where: { id: payment.id },
        data: {
          ...(input.amount !== undefined ? { amount: newAmount } : {}),
          ...(input.method !== undefined ? { method: input.method } : {}),
          ...(input.transferRef !== undefined ? { transferRef: input.transferRef } : {}),
          ...(input.paidAt !== undefined ? { paidAt: input.paidAt } : {}),
        },
      });
      await tx.saleRecord.update({
        where: { id: sale.id },
        data: {
          paidAmount: paidAfter,
          dueAmount: dueAfter,
          paymentStatus: computeStatus(netTotal, paidAfter, sale.dueDate),
        },
      });
      await reconcileInstallmentsAfterPaymentChange(
        tx,
        sale.id,
        payment.note,
        roundMoney(newAmount - oldAmount),
        dueBefore,
        dueAfter
      );
      await salesAuditService.record(tx, {
        sellerId: userId,
        actorId: userId,
        action: 'PAYMENT_UPDATED',
        entityType: 'PAYMENT',
        entityId: payment.id,
        saleId: sale.id,
        customerId: sale.customerId,
        reason: input.reason,
        before: { payment, saleDueAmount: dueBefore, salePaidAmount: paidBefore },
        after: { payment: updated, saleDueAmount: dueAfter, salePaidAmount: paidAfter },
      });
      if (sale.customerId) await recomputeCustomer(tx, userId, sale.customerId);
      return salesRepository.findByIdTx(tx, sale.id);
    });
  },

  voidPayment: async (
    userId: string,
    saleId: string,
    paymentId: string,
    input: VoidPaymentInput
  ) => {
    await salesService.getById(userId, saleId); // authorization before entering the transaction
    return prisma.$transaction(async tx => {
      const sale = await lockSaleForUpdate(tx, saleId);
      if (sale.sellerId !== userId) throw new NotFoundError('Sale not found.', 'SALE_NOT_FOUND');
      const payment = await tx.salePayment.findFirst({ where: { id: paymentId, saleId } });
      if (!payment) throw new NotFoundError('Payment not found.', 'PAYMENT_NOT_FOUND');

      const amount = roundMoney(Number(payment.amount));
      const netTotal = roundMoney(Number(sale.totalPrice) - Number(sale.refundedAmount));
      const paidBefore = roundMoney(Number(sale.paidAmount));
      const paidAfter = roundMoney(Math.max(paidBefore - amount, 0));
      const dueBefore = roundMoney(Math.max(netTotal - paidBefore, 0));
      const dueAfter = roundMoney(Math.max(netTotal - paidAfter, 0));

      await tx.salePayment.delete({ where: { id: payment.id } });
      await tx.saleRecord.update({
        where: { id: sale.id },
        data: {
          paidAmount: paidAfter,
          dueAmount: dueAfter,
          paymentStatus: computeStatus(netTotal, paidAfter, sale.dueDate),
        },
      });
      await reconcileInstallmentsAfterPaymentChange(
        tx,
        sale.id,
        payment.note,
        -amount,
        dueBefore,
        dueAfter
      );
      await salesAuditService.record(tx, {
        sellerId: userId,
        actorId: userId,
        action: 'PAYMENT_VOIDED',
        entityType: 'PAYMENT',
        entityId: payment.id,
        saleId: sale.id,
        customerId: sale.customerId,
        reason: input.reason,
        before: { payment, saleDueAmount: dueBefore, salePaidAmount: paidBefore },
        after: { saleDueAmount: dueAfter, salePaidAmount: paidAfter },
      });
      if (sale.customerId) await recomputeCustomer(tx, userId, sale.customerId);
      return salesRepository.findByIdTx(tx, sale.id);
    });
  },

  addPayment: async (userId: string, id: string, input: AddPaymentInput) => {
    await salesService.getById(userId, id); // authorization check before entering the transaction
    try {
      return await prisma.$transaction(async tx => {
        const sale = await lockSaleForUpdate(tx, id);
        if (sale.sellerId !== userId) throw new NotFoundError('Sale not found.', 'SALE_NOT_FOUND');

        // The sale lock serializes retries for this sale. Check the operation ID
        // before validating the now-reduced balance, otherwise a legitimate
        // replay would be rejected as an overpayment instead of being idempotent.
        if (input.offlineOperationId) {
          const existing = await tx.salePayment.findUnique({
            where: { offlineOperationId: input.offlineOperationId },
          });
          if (existing) {
            if (!paymentOperationMatches(existing, id, input)) {
              throw new ConflictError(
                'This operation ID was already used for a different payment.',
                'PAYMENT_OPERATION_CONFLICT'
              );
            }
            return salesRepository.findByIdTx(tx, id);
          }
        }

        if (input.amount > Number(sale.dueAmount))
          throw new BadRequestError(
            'Payment exceeds the remaining due amount.',
            'PAYMENT_EXCEEDS_DUE'
          );
        await salesRepository.addPayment(tx, {
          ...(input.offlineOperationId ? { offlineOperationId: input.offlineOperationId } : {}),
          sale: { connect: { id } },
          amount: input.amount,
          method: input.method,
          transferRef: input.transferRef,
          paidAt: input.paidAt,
          note: input.note,
        });
        const paid = roundMoney(Number(sale.paidAmount) + input.amount);
        const due = roundMoney(
          Math.max(Number(sale.totalPrice) - Number(sale.refundedAmount) - paid, 0)
        );
        const status = computeStatus(
          Number(sale.totalPrice) - Number(sale.refundedAmount),
          paid,
          sale.dueDate
        );
        await tx.saleRecord.update({
          where: { id },
          data: { paidAmount: paid, dueAmount: due, paymentStatus: status },
        });
        if (sale.customerId) await recomputeCustomer(tx, userId, sale.customerId);
        return salesRepository.findByIdTx(tx, id);
      });
    } catch (error) {
      // The unique operation ID is global across SalePayment rows. A concurrent
      // request on another sale may win the insert; resolve that race explicitly.
      if (input.offlineOperationId && (error as { code?: string } | null)?.code === 'P2002') {
        const existing = await prisma.salePayment.findUnique({
          where: { offlineOperationId: input.offlineOperationId },
        });
        if (existing) {
          if (!paymentOperationMatches(existing, id, input)) {
            throw new ConflictError(
              'This operation ID was already used for a different payment.',
              'PAYMENT_OPERATION_CONFLICT'
            );
          }
          return salesRepository.findById(id);
        }
      }
      throw error;
    }
  },

  addReturn: async (userId: string, id: string, input: ReturnSaleInput) => {
    await salesService.getById(userId, id); // authorization check before entering the transaction
    try {
      return await prisma.$transaction(async tx => {
        const sale = await lockSaleForUpdate(tx, id);
        if (sale.sellerId !== userId) throw new NotFoundError('Sale not found.', 'SALE_NOT_FOUND');
        const item = input.itemId
          ? sale.items.find(i => i.id === input.itemId)
          : sale.items.length === 1
            ? sale.items[0]
            : null;
        if (!item)
          throw new BadRequestError(
            'itemId is required when returning from a multi-item sale.',
            'RETURN_ITEM_REQUIRED'
          );

        // Resolve a replay before checking cumulative returned quantity or
        // refundable balance: both have already changed after the first commit.
        if (input.offlineOperationId) {
          const existing = await tx.saleReturn.findUnique({
            where: { offlineOperationId: input.offlineOperationId },
          });
          if (existing) {
            if (!returnOperationMatches(existing, id, item.id, input)) {
              throw new ConflictError(
                'This operation ID was already used for a different return.',
                'RETURN_OPERATION_CONFLICT'
              );
            }
            return salesRepository.findByIdTx(tx, id);
          }
        }

        if (item.returnedQuantity + input.quantity > item.quantity)
          throw new BadRequestError(
            'Returned quantity exceeds sold quantity.',
            'RETURN_QUANTITY_EXCEEDED'
          );
        const remainingRefundable = roundMoney(
          Number(sale.totalPrice) - Number(sale.refundedAmount)
        );
        if (input.refundAmount > remainingRefundable) {
          throw new BadRequestError(
            'Refund exceeds the remaining sale value.',
            'REFUND_EXCEEDS_SALE'
          );
        }

        // Bound refunds by the sold value of the quantity being returned, not
        // only by the remaining total sale value. Use lineTotal so POS discounts
        // are respected and a partial return cannot refund the full line value.
        const priorItemRefunds = roundMoney(
          (item.returns ?? []).reduce(
            (sum, returned) => sum + Number(returned.refundAmount ?? 0),
            0
          )
        );
        const cumulativeReturnedQuantity = item.returnedQuantity + input.quantity;
        const cumulativeItemRefundCeiling = roundMoney(
          (Number(item.lineTotal) * cumulativeReturnedQuantity) / item.quantity
        );
        const remainingItemRefundable = roundMoney(
          Math.max(cumulativeItemRefundCeiling - priorItemRefunds, 0)
        );
        if (input.refundAmount > remainingItemRefundable) {
          throw new BadRequestError(
            'Refund exceeds the refundable value of the returned item quantity.',
            'REFUND_EXCEEDS_ITEM_VALUE'
          );
        }

        let movementId: string | undefined;
        if (input.restockedToInventory && item.entityType === 'PRODUCT' && item.productId) {
          const product = await lockProduct(tx, item.productId, { allowDeleted: true });
          if (product.stockQuantity !== null) {
            const next = product.stockQuantity + input.quantity;
            const movement = await tx.stockMovement.create({
              data: {
                productId: product.id,
                storeId: product.storeId,
                changedByUserId: userId,
                previousQuantity: product.stockQuantity,
                newQuantity: next,
                delta: input.quantity,
                reason: `RETURN:${sale.id}:${item.id}`,
              },
            });
            movementId = movement.id;
            await tx.product.update({
              where: { id: product.id },
              data: {
                stockQuantity: next,
                availability: availabilityForStock(next),
              },
            });
          }
        }
        await salesRepository.addReturn(tx, {
          ...(input.offlineOperationId ? { offlineOperationId: input.offlineOperationId } : {}),
          sale: { connect: { id } },
          item: { connect: { id: item.id } },
          quantity: input.quantity,
          refundAmount: input.refundAmount,
          reason: input.reason,
          reasonNote: input.reasonNote,
          restockedToInventory: input.restockedToInventory,
          ...(movementId ? { stockMovement: { connect: { id: movementId } } } : {}),
        });
        await tx.saleItem.update({
          where: { id: item.id },
          data: { returnedQuantity: { increment: input.quantity } },
        });
        const refunded = roundMoney(Number(sale.refundedAmount) + input.refundAmount);
        const due = roundMoney(
          Math.max(Number(sale.totalPrice) - Number(sale.paidAmount) - refunded, 0)
        );
        const status = computeStatus(
          Number(sale.totalPrice) - refunded,
          Number(sale.paidAmount),
          sale.dueDate
        );
        await tx.saleRecord.update({
          where: { id },
          data: { refundedAmount: refunded, dueAmount: due, paymentStatus: status },
        });
        if (sale.customerId) await recomputeCustomer(tx, userId, sale.customerId);
        return salesRepository.findByIdTx(tx, id);
      });
    } catch (error) {
      if (input.offlineOperationId && (error as { code?: string } | null)?.code === 'P2002') {
        const existing = await prisma.saleReturn.findUnique({
          where: { offlineOperationId: input.offlineOperationId },
        });
        if (existing) {
          const saleSnapshot = await prisma.saleRecord.findUnique({
            where: { id },
            select: { items: { select: { id: true } } },
          });
          const resolvedItemId =
            input.itemId ?? (saleSnapshot?.items.length === 1 ? saleSnapshot.items[0].id : '');
          if (!returnOperationMatches(existing, id, resolvedItemId, input)) {
            throw new ConflictError(
              'This operation ID was already used for a different return.',
              'RETURN_OPERATION_CONFLICT'
            );
          }
          return salesRepository.findById(id);
        }
      }
      throw error;
    }
  },
  removeReturn: async (userId: string, saleId: string, returnId: string, input: RemoveReturnInput) => {
    await salesService.getById(userId, saleId); // authorization before entering the transaction
    return prisma.$transaction(async tx => {
      const sale = await lockSaleForUpdate(tx, saleId);
      if (sale.sellerId !== userId) throw new NotFoundError('Sale not found.', 'SALE_NOT_FOUND');
      const ret = await tx.saleReturn.findFirst({ where: { id: returnId, saleId } });
      if (!ret) throw new NotFoundError('Return not found.', 'RETURN_NOT_FOUND');
      const item = ret.itemId ? sale.items.find(i => i.id === ret.itemId) : undefined;

      // A restocked return added units back: take them out again, unless they were already sold.
      if (ret.restockedToInventory && item?.entityType === 'PRODUCT' && item.productId) {
        const product = await lockProduct(tx, item.productId, { allowDeleted: true });
        if (product.stockQuantity !== null) {
          const next = product.stockQuantity - ret.quantity;
          if (next < 0)
            throw new ConflictError(
              'The returned units were already sold again.',
              'RETURN_STOCK_ALREADY_SOLD'
            );
          await tx.stockMovement.create({
            data: {
              productId: product.id,
              storeId: product.storeId,
              changedByUserId: userId,
              previousQuantity: product.stockQuantity,
              newQuantity: next,
              delta: -ret.quantity,
              reason: `RETURN_VOID:${sale.id}:${ret.id}`,
            },
          });
          await tx.product.update({
            where: { id: product.id },
            data: { stockQuantity: next, availability: availabilityForStock(next) },
          });
        }
      }
      if (item)
        await tx.saleItem.update({
          where: { id: item.id },
          data: { returnedQuantity: { decrement: ret.quantity } },
        });
      await tx.saleReturn.delete({ where: { id: ret.id } });

      const total = roundMoney(Number(sale.totalPrice));
      const paid = roundMoney(Number(sale.paidAmount));
      const refundedBefore = roundMoney(Number(sale.refundedAmount));
      const refundedAfter = roundMoney(Math.max(refundedBefore - Number(ret.refundAmount), 0));
      const dueBefore = roundMoney(Math.max(total - refundedBefore - paid, 0));
      const dueAfter = roundMoney(Math.max(total - refundedAfter - paid, 0));
      await tx.saleRecord.update({
        where: { id: sale.id },
        data: {
          refundedAmount: refundedAfter,
          dueAmount: dueAfter,
          paymentStatus: computeStatus(total - refundedAfter, paid, sale.dueDate),
        },
      });
      await reconcileInstallmentsAfterPaymentChange(tx, sale.id, null, 0, dueBefore, dueAfter);
      await salesAuditService.record(tx, {
        sellerId: userId,
        actorId: userId,
        action: 'RETURN_VOIDED',
        entityType: 'RETURN',
        entityId: ret.id,
        saleId: sale.id,
        customerId: sale.customerId,
        reason: input.reason,
        before: { return: ret, saleRefundedAmount: refundedBefore, saleDueAmount: dueBefore },
        after: { saleRefundedAmount: refundedAfter, saleDueAmount: dueAfter },
      });
      if (sale.customerId) await recomputeCustomer(tx, userId, sale.customerId);
      return salesRepository.findByIdTx(tx, sale.id);
    });
  },

  scheduleInstallments: async (userId: string, saleId: string, input: ScheduleInstallmentsInput) => {
    await salesService.getById(userId, saleId); // authorization before entering the transaction
    return prisma.$transaction(async tx => {
      const sale = await lockSaleForUpdate(tx, saleId);
      if (sale.sellerId !== userId) throw new NotFoundError('Sale not found.', 'SALE_NOT_FOUND');
      const due = roundMoney(
        Math.max(Number(sale.totalPrice) - Number(sale.refundedAmount) - Number(sale.paidAmount), 0)
      );
      if (due <= 0) throw new BadRequestError('This sale has nothing due.', 'SALE_NOTHING_DUE');
      const existing = await tx.saleInstallment.findMany({
        where: { saleId },
        orderBy: { installmentNo: 'asc' },
      });
      const openExisting = roundMoney(
        existing.reduce(
          (sum, row) => sum + Math.max(Number(row.amount) - Number(row.paidAmount ?? 0), 0),
          0
        )
      );
      const added = roundMoney(input.installments.reduce((sum, row) => sum + row.amount, 0));
      if (roundMoney(openExisting + added) > due)
        throw new BadRequestError(
          'Installments exceed the amount due on this sale.',
          'INSTALLMENTS_EXCEED_DUE'
        );
      const startNo = existing.length ? existing[existing.length - 1].installmentNo : 0;
      await tx.saleInstallment.createMany({
        data: input.installments.map((row, index) => ({
          saleId,
          installmentNo: startNo + index + 1,
          amount: row.amount,
          dueDate: row.dueDate,
          note: row.note,
        })),
      });
      await salesAuditService.record(tx, {
        sellerId: userId,
        actorId: userId,
        action: 'INSTALLMENTS_SCHEDULED',
        entityType: 'INSTALLMENT',
        entityId: saleId,
        saleId,
        customerId: sale.customerId,
        after: { added: input.installments, saleDueAmount: due },
      });
      return salesRepository.findByIdTx(tx, saleId);
    });
  },

  summary: async (userId: string, period: 'day' | 'week' | 'month' | 'year') => {
    const end = new Date();
    const start = getPeriodStart(end, period);
    return salesRepository.summary(userId, start, end);
  },

  chart: async (
    userId: string,
    from: Date,
    to: Date,
    period: 'day' | 'week' | 'month' | 'year' = 'day'
  ) => {
    const rows = await salesRepository.chart(userId, from, to, period);
    // The repository returns one row per UTC bucket, with totals computed by PostgreSQL.
    return rows.slice(-30).map(row => ({
      date:
        period === 'year'
          ? String(row.date.getUTCFullYear())
          : period === 'month'
            ? `${row.date.getUTCFullYear()}-${String(row.date.getUTCMonth() + 1).padStart(2, '0')}`
            : row.date.toISOString().slice(0, 10),
      revenue: roundMoney(Number(row.revenue)),
      paid: roundMoney(Number(row.paid)),
      due: roundMoney(Number(row.due)),
      count: Number(row.count),
    }));
  },

  compare: async (userId: string, period: 'week' | 'month' | 'year') => {
    const end = new Date();
    const currentStart = getPeriodStart(end, period);
    const previousStart = getPreviousPeriodStart(end, currentStart);
    const [current, previous] = await Promise.all([
      salesRepository.summary(userId, currentStart, end),
      salesRepository.summary(userId, previousStart, currentStart),
    ]);
    return buildComparison(period, current, previous);
  },

  top: (userId: string, limit: number) =>
    Promise.all([
      salesRepository.topProducts(userId, limit),
      salesRepository.topCustomers(userId, limit),
    ]),
  dashboard: async (userId: string) => {
    const end = new Date();
    const currentStart = getPeriodStart(end, 'month');
    const previousStart = getPreviousPeriodStart(end, currentStart);
    // The previous implementation calculated the current-month summary once
    // for `summary` and a second time inside `compare`. Reuse the same result so
    // both dashboard fields are consistent and the duplicate two-operation
    // aggregate is avoided.
    const [summary, previousSummary, debt, top, lowStock] = await Promise.all([
      salesRepository.summary(userId, currentStart, end),
      salesRepository.summary(userId, previousStart, currentStart),
      salesService.debtSummary(userId),
      salesService.top(userId, 5),
      prisma.product.findMany({
        where: {
          status: { not: 'DELETED' },
          stockQuantity: { lte: 5 },
          store: { sellerProfile: { userId } },
        },
        select: {
          id: true,
          name: true,
          stockQuantity: true,
          price: true,
          store: { select: { id: true, name: true } },
        },
        orderBy: { stockQuantity: 'asc' },
        take: 10,
      }),
    ]);
    const compare = buildComparison('month', summary, previousSummary);
    return { summary, compare, debt, topProducts: top[0], topCustomers: top[1], lowStock };
  },
  report: async (userId: string, query: ReportQuery) => {
    const where = buildSalesReportWhere(userId, query);
    const [sales, reportTotals] = await Promise.all([
      prisma.saleRecord.findMany({
        where,
        orderBy: [{ soldAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        select: salesReportSelect,
      }),
      // Count and totals cover every matching sale, not only the capped rows.
      salesRepository.reportTotals(userId, query),
    ]);
    const { count: totalCount, ...totals } = reportTotals;
    const rows = mapSalesReportRows(sales);
    return {
      rows,
      count: rows.length,
      totalCount,
      page: query.page,
      limit: query.limit,
      hasMore: totalCount > query.page * query.limit,
      totals,
    };
  },

  /** Count the complete CSV scope once; export pages must not repeat expensive report aggregates. */
  reportExportCount: (userId: string, query: ReportQuery) =>
    prisma.saleRecord.count({ where: buildSalesReportWhere(userId, query) }),

  /** Fetch one bounded CSV page without recomputing dashboard/report totals. */
  reportExportRows: async (userId: string, query: ReportQuery) => {
    const sales = await prisma.saleRecord.findMany({
      where: buildSalesReportWhere(userId, query),
      orderBy: [{ soldAt: 'desc' }, { id: 'desc' }],
      skip: (query.page - 1) * query.limit,
      take: query.limit,
      select: salesReportSelect,
    });
    return mapSalesReportRows(sales);
  },
  debtSummary: async (userId: string) => {
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const tomorrowStart = new Date(todayStart);
    tomorrowStart.setDate(tomorrowStart.getDate() + 1);
    const baseWhere: Prisma.SaleRecordWhereInput = {
      sellerId: userId,
      dueAmount: { gt: 0 },
      paymentStatus: { in: ['PARTIAL', 'UNPAID', 'OVERDUE'] },
    };
    // Compute all debt KPIs in one database round-trip instead of three aggregates.
    // Keep the same base filters and date boundaries as the Prisma aggregates above.
    const [summary] = await prisma.$queryRaw<
      Array<{
        totalDue: Prisma.Decimal | number | string | null;
        overdueDue: Prisma.Decimal | number | string | null;
        dueToday: Prisma.Decimal | number | string | null;
        debtorCount: bigint;
      }>
    >`
      SELECT
        COALESCE(SUM("dueAmount"), 0) AS "totalDue",
        COALESCE(SUM("dueAmount") FILTER (WHERE "dueDate" < ${now}), 0) AS "overdueDue",
        COALESCE(SUM("dueAmount") FILTER (
          WHERE "dueDate" >= ${todayStart} AND "dueDate" < ${tomorrowStart}
        ), 0) AS "dueToday",
        COUNT(*) AS "debtorCount"
      FROM "sale_records"
      WHERE "sellerId" = ${userId}
        AND "dueAmount" > 0
        AND "paymentStatus"::text IN ('PARTIAL', 'UNPAID', 'OVERDUE')
    `;
    return {
      totalDue: roundMoney(Number(summary?.totalDue ?? 0)),
      overdueDue: roundMoney(Number(summary?.overdueDue ?? 0)),
      dueToday: roundMoney(Number(summary?.dueToday ?? 0)),
      debtorCount: Number(summary?.debtorCount ?? 0),
    };
  },
  debts: (userId: string, page = 1, limit = 20) => salesRepository.debts(userId, page, limit),
  debtOverview: async (userId: string, page = 1, limit = 20) => {
    const [summaryResult, debtsResult] = await Promise.allSettled([
      salesService.debtSummary(userId),
      salesRepository.debts(userId, page, limit),
    ]);
    return {
      summary: summaryResult.status === 'fulfilled' ? summaryResult.value : null,
      debts: debtsResult.status === 'fulfilled' ? debtsResult.value : null,
      failures: {
        summary: summaryResult.status === 'rejected',
        debts: debtsResult.status === 'rejected',
      },
    };
  },
};
