/**
 * marketplace-orders.service unit coverage (coverage batch 3).
 */
import { marketplaceOrdersService } from '../../src/modules/commerce/marketplace-orders/marketplace-orders.service';
import { marketplaceOrdersRepository } from '../../src/modules/commerce/marketplace-orders/marketplace-orders.repository';
import { prisma } from '../../src/config/prisma';

jest.mock('../../src/config/prisma', () => ({
  prisma: { $transaction: jest.fn() },
}));
jest.mock('../../src/modules/commerce/marketplace-orders/marketplace-orders.repository', () => ({
  marketplaceOrdersRepository: {
    findByIdempotencyKey: jest.fn(),
    create: jest.fn(),
    findById: jest.fn(),
    listForBuyer: jest.fn(),
    listForSeller: jest.fn(),
  },
}));

const repo = marketplaceOrdersRepository as unknown as {
  findByIdempotencyKey: jest.Mock;
  create: jest.Mock;
  findById: jest.Mock;
  listForBuyer: jest.Mock;
  listForSeller: jest.Mock;
};
const $transaction = prisma.$transaction as jest.Mock;

const store = (over: Record<string, unknown> = {}) => ({
  id: 'st1',
  name: 'متجر',
  status: 'ACTIVE',
  sellerProfileId: 'sp1',
  sellerProfile: { userId: 'seller1', suspended: false, user: { isActive: true } },
  ...over,
});

const product = (over: Record<string, unknown> = {}) => ({
  id: 'p1',
  name: 'منتج',
  storeId: 'st1',
  store: store(),
  status: 'ACTIVE',
  availability: 'AVAILABLE',
  price: 100,
  discountPrice: null,
  stockQuantity: 10,
  images: ['img.jpg'],
  promotions: [],
  ...over,
});

const input = (over: Record<string, unknown> = {}) => ({
  items: [{ productId: 'p1', quantity: 2 }],
  recipientName: 'اسم',
  recipientPhone: '0599000000',
  shippingCity: 'غزة',
  shippingAddress: 'شارع',
  ...over,
});

/** A tx stub for create(); each section is overridable per test. */
const createTx = (over: Record<string, unknown> = {}) => ({
  user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
  $queryRaw: jest.fn().mockResolvedValue([{ id: 'p1' }]),
  product: {
    findMany: jest.fn().mockResolvedValue([product()]),
    updateMany: jest.fn().mockResolvedValue({ count: 1 }),
  },
  promotion: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
  stockMovement: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },
  outboxEvent: { create: jest.fn().mockResolvedValue({}) },
  ...over,
});

describe('marketplaceOrdersService.create', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    repo.create.mockResolvedValue({
      id: 'o1',
      buyerId: 'b1',
      sellerId: 'seller1',
      store: { name: 'متجر' },
      total: 200,
      currency: 'ILS',
    });
  });

  const runCreate = (tx: unknown, inp = input()) => {
    $transaction.mockImplementation(async (cb: (t: unknown) => unknown) => cb(tx));
    return marketplaceOrdersService.create('b1', inp as never);
  };

  it('replays an existing order for the same idempotency key', async () => {
    repo.findByIdempotencyKey.mockResolvedValue({ id: 'o0' });
    const result = await marketplaceOrdersService.create('b1', input({ idempotencyKey: 'k1' }) as never);
    expect(result).toEqual({ id: 'o0' });
    expect($transaction).not.toHaveBeenCalled();
  });

  it('rejects inactive buyers before touching products', async () => {
    const tx = createTx({ user: { findUnique: jest.fn().mockResolvedValue({ isActive: false }) } });
    await expect(runCreate(tx)).rejects.toMatchObject({ code: 'ACCOUNT_INACTIVE' });
    expect(tx.product.findMany).not.toHaveBeenCalled();
  });

  it('rejects missing products and multi-store carts', async () => {
    const tx = createTx();
    (tx.product.findMany as jest.Mock).mockResolvedValue([]);
    await expect(runCreate(tx)).rejects.toMatchObject({ code: 'PRODUCT_NOT_FOUND' });

    (tx.product.findMany as jest.Mock).mockResolvedValue([
      product(),
      product({ id: 'p2', storeId: 'st2', store: store({ id: 'st2' }) }),
    ]);
    await expect(
      runCreate(tx, input({ items: [{ productId: 'p1', quantity: 1 }, { productId: 'p2', quantity: 1 }] }))
    ).rejects.toMatchObject({ code: 'ORDER_MULTIPLE_STORES' });
  });

  it('rejects unavailable stores and ordering from your own store', async () => {
    const tx = createTx();
    (tx.product.findMany as jest.Mock).mockResolvedValue([
      product({ store: store({ status: 'SUSPENDED' }) }),
    ]);
    await expect(runCreate(tx)).rejects.toMatchObject({ code: 'STORE_NOT_AVAILABLE' });

    (tx.product.findMany as jest.Mock).mockResolvedValue([
      product({ store: store({ sellerProfile: { userId: 'b1', suspended: false, user: { isActive: true } } }) }),
    ]);
    await expect(runCreate(tx)).rejects.toMatchObject({ code: 'ORDER_OWN_STORE' });
  });

  it('rejects unavailable products and insufficient stock', async () => {
    const tx = createTx();
    (tx.product.findMany as jest.Mock).mockResolvedValue([product({ availability: 'OUT_OF_STOCK' })]);
    await expect(runCreate(tx)).rejects.toMatchObject({ code: 'PRODUCT_UNAVAILABLE' });

    (tx.product.findMany as jest.Mock).mockResolvedValue([product({ stockQuantity: 1 })]);
    await expect(runCreate(tx)).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK' });
  });

  it('applies a live percentage promotion and records the usage atomically', async () => {
    const tx = createTx();
    (tx.product.findMany as jest.Mock).mockResolvedValue([
      product({
        promotions: [
          { id: 'promo1', discountType: 'PERCENTAGE', discountValue: 10, maxUses: null, usageCount: 0 },
        ],
      }),
    ]);
    await runCreate(tx);
    const data = repo.create.mock.calls[0][1];
    expect(data.subtotal).toBe(180); // 90 x 2
    expect(data.items.create[0]).toMatchObject({ unitPrice: 90, lineTotal: 180 });
    expect(tx.promotion.updateMany).toHaveBeenCalled();
    // stock reservation movement + outbox intent share the transaction
    expect(tx.stockMovement.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: [expect.objectContaining({ productId: 'p1', delta: -2, newQuantity: 8 })],
      })
    );
    expect(tx.outboxEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ eventType: 'MARKETPLACE_ORDER_NOTIFICATION' }),
      })
    );
  });

  it('fails the order when the promotion is exhausted mid-checkout', async () => {
    const tx = createTx();
    (tx.product.findMany as jest.Mock).mockResolvedValue([
      product({
        promotions: [
          { id: 'promo1', discountType: 'FIXED', discountValue: 20, maxUses: 5, usageCount: 4 },
        ],
      }),
    ]);
    (tx.promotion.updateMany as jest.Mock).mockResolvedValue({ count: 0 });
    await expect(runCreate(tx)).rejects.toMatchObject({ code: 'PROMOTION_EXHAUSTED' });
  });

  it('ignores a promotion already at its usage cap and uses the discount price', async () => {
    const tx = createTx();
    (tx.product.findMany as jest.Mock).mockResolvedValue([
      product({
        discountPrice: 80,
        promotions: [
          { id: 'promo1', discountType: 'PERCENTAGE', discountValue: 50, maxUses: 2, usageCount: 2 },
        ],
      }),
    ]);
    await runCreate(tx);
    expect(tx.promotion.updateMany).not.toHaveBeenCalled();
    expect(repo.create.mock.calls[0][1].subtotal).toBe(160); // 80 x 2
  });

  it('rethrows the conditional stock decrement failure as INSUFFICIENT_STOCK', async () => {
    const tx = createTx();
    (tx.product.updateMany as jest.Mock).mockResolvedValue({ count: 0 });
    await expect(runCreate(tx)).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK' });
  });

  it('replays on a P2002 idempotency collision', async () => {
    repo.findByIdempotencyKey
      .mockResolvedValueOnce(null) // pre-check
      .mockResolvedValueOnce({ id: 'o-race' }); // after P2002
    $transaction.mockRejectedValue({ code: 'P2002' });
    const result = await marketplaceOrdersService.create('b1', input({ idempotencyKey: 'k1' }) as never);
    expect(result).toEqual({ id: 'o-race' });
  });
});

describe('marketplaceOrdersService read paths', () => {
  beforeEach(() => jest.clearAllMocks());

  it('listMine and listForStore delegate with pagination and status', async () => {
    repo.listForBuyer.mockResolvedValue({ items: [], meta: {} });
    await marketplaceOrdersService.listMine('b1', { page: 1, limit: 10, status: 'PENDING' as never });
    expect(repo.listForBuyer).toHaveBeenCalledWith('b1', 1, 10, 'PENDING');

    repo.listForSeller.mockResolvedValue({ items: [], meta: {} });
    await marketplaceOrdersService.listForStore('s1', { page: 2, limit: 5 });
    expect(repo.listForSeller).toHaveBeenCalledWith('s1', 2, 5, undefined);
  });

  it('getById enforces buyer/seller visibility', async () => {
    repo.findById.mockResolvedValue(null);
    await expect(marketplaceOrdersService.getById('b1', 'o1')).rejects.toMatchObject({
      code: 'ORDER_NOT_FOUND',
    });
    repo.findById.mockResolvedValue({ id: 'o1', buyerId: 'b1', sellerId: 's1' });
    await expect(marketplaceOrdersService.getById('stranger', 'o1')).rejects.toMatchObject({
      code: 'ORDER_FORBIDDEN',
    });
    expect(await marketplaceOrdersService.getById('b1', 'o1')).toMatchObject({ id: 'o1' });
  });
});

describe('marketplaceOrdersService.updateStatus', () => {
  beforeEach(() => jest.clearAllMocks());

  const orderRow = (over: Record<string, unknown> = {}) => ({
    id: 'o1',
    buyerId: 'b1',
    sellerId: 's1',
    storeId: 'st1',
    status: 'PENDING',
    items: [{ productId: 'p1', quantity: 2 }],
    ...over,
  });

  const updateTx = (order: unknown, over: Record<string, unknown> = {}) => ({
    $queryRaw: jest.fn().mockResolvedValue([{ id: 'o1' }]),
    marketplaceOrder: {
      findUnique: jest.fn().mockResolvedValue(order),
      update: jest.fn().mockResolvedValue({
        ...orderRow(),
        store: { name: 'متجر' },
        status: 'CONFIRMED',
      }),
    },
    product: {
      findUnique: jest.fn().mockResolvedValue({ stockQuantity: 8, status: 'ACTIVE' }),
      update: jest.fn().mockResolvedValue({}),
    },
    stockMovement: { create: jest.fn().mockResolvedValue({}) },
    outboxEvent: { create: jest.fn().mockResolvedValue({}) },
    ...over,
  });

  const runUpdate = (tx: unknown, userId: string, status: string, note?: string) => {
    $transaction.mockImplementation(async (cb: (t: unknown) => unknown) => cb(tx));
    return marketplaceOrdersService.updateStatus(userId, 'o1', status as never, note);
  };

  it('404s when the order is gone and 403s for third parties', async () => {
    const tx = updateTx(orderRow());
    (tx.$queryRaw as jest.Mock).mockResolvedValue([]);
    await expect(runUpdate(tx, 's1', 'CONFIRMED')).rejects.toMatchObject({
      code: 'ORDER_NOT_FOUND',
    });

    const tx2 = updateTx(orderRow());
    await expect(runUpdate(tx2, 'stranger', 'CONFIRMED')).rejects.toMatchObject({
      code: 'ORDER_FORBIDDEN',
    });
  });

  it('only the seller advances status, along the allowed chain', async () => {
    const tx = updateTx(orderRow());
    await expect(runUpdate(tx, 'b1', 'CONFIRMED')).rejects.toMatchObject({
      code: 'ORDER_SELLER_ONLY',
    });
    await expect(runUpdate(tx, 's1', 'SHIPPED')).rejects.toMatchObject({
      code: 'ORDER_INVALID_TRANSITION',
    });

    await runUpdate(tx, 's1', 'CONFIRMED');
    const updateData = (tx.marketplaceOrder.update as jest.Mock).mock.calls[0][0].data;
    expect(updateData.status).toBe('CONFIRMED');
    expect(updateData.confirmedAt).toBeInstanceOf(Date);
  });

  it('DELIVERED also marks the order paid', async () => {
    const tx = updateTx(orderRow({ status: 'SHIPPED' }));
    await runUpdate(tx, 's1', 'DELIVERED');
    const data = (tx.marketplaceOrder.update as jest.Mock).mock.calls[0][0].data;
    expect(data.paymentStatus).toBe('PAID');
    expect(data.deliveredAt).toBeInstanceOf(Date);
  });

  it('buyer cancels a PENDING order and stock is restored with a movement', async () => {
    const tx = updateTx(orderRow());
    await runUpdate(tx, 'b1', 'CANCELLED');
    expect(tx.product.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ stockQuantity: 10, availability: 'IN_STOCK' }),
      })
    );
    expect(tx.stockMovement.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ delta: 2, newQuantity: 10 }) })
    );
    const data = (tx.marketplaceOrder.update as jest.Mock).mock.calls[0][0].data;
    expect(data.cancelledAt).toBeInstanceOf(Date);
  });

  it('only the store can write the seller note; a buyer cancelling cannot', async () => {
    const buyerTx = updateTx(orderRow());
    await runUpdate(buyerTx, 'b1', 'CANCELLED', 'injected');
    expect((buyerTx.marketplaceOrder.update as jest.Mock).mock.calls[0][0].data).not.toHaveProperty('sellerNote');

    const sellerTx = updateTx(orderRow());
    await runUpdate(sellerTx, 's1', 'CANCELLED', 'out of stock');
    expect((sellerTx.marketplaceOrder.update as jest.Mock).mock.calls[0][0].data.sellerNote).toBe('out of stock');
  });

  it('restoring stock does not resurrect an archived product\'s availability', async () => {
    const tx = updateTx(orderRow());
    (tx.product.findUnique as jest.Mock).mockResolvedValue({ stockQuantity: 8, status: 'ARCHIVED' });
    await runUpdate(tx, 'b1', 'CANCELLED');
    const data = (tx.product.update as jest.Mock).mock.calls[0][0].data;
    expect(data.stockQuantity).toBe(10);
    expect('availability' in data).toBe(false);
  });

  it('seller can cancel a CONFIRMED order but nobody can cancel PROCESSING', async () => {
    const tx = updateTx(orderRow({ status: 'CONFIRMED' }));
    await runUpdate(tx, 's1', 'CANCELLED');
    expect(tx.marketplaceOrder.update).toHaveBeenCalled();

    const tx2 = updateTx(orderRow({ status: 'PROCESSING' }));
    await expect(runUpdate(tx2, 's1', 'CANCELLED')).rejects.toMatchObject({
      code: 'ORDER_CANNOT_CANCEL',
    });
    const tx3 = updateTx(orderRow({ status: 'CONFIRMED' }));
    await expect(runUpdate(tx3, 'b1', 'CANCELLED')).rejects.toMatchObject({
      code: 'ORDER_CANNOT_CANCEL',
    });
  });
});
