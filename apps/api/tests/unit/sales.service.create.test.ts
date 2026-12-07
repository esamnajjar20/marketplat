import { Prisma } from '@prisma/client';
import { salesService as svc } from '../../src/modules/commerce/sales/sales.service';
import { salesRepository } from '../../src/modules/commerce/sales/sales.repository';
import { invoicesService } from '../../src/modules/commerce/sales/invoices.service';
import { couponsService } from '../../src/modules/commerce/coupons/coupons';
import { requireStoreAccess } from '../../src/modules/commerce/stores/store-members.service';
import { prisma } from '../../src/config/prisma';

jest.mock('../../src/modules/commerce/sales/sales.repository');
jest.mock('../../src/modules/commerce/sales/invoices.service');
jest.mock('../../src/modules/commerce/coupons/coupons', () => ({ couponsService: { resolve: jest.fn(), consume: jest.fn() } }));
jest.mock('../../src/modules/commerce/stores/store-members.service');
jest.mock('../../src/shared/cache/userCache', () => ({ userCache: { invalidate: jest.fn() } }));
jest.mock('../../src/config/prisma', () => ({
  prisma: { saleRecord: { findFirst: jest.fn() }, product: { findMany: jest.fn(), findUnique: jest.fn() }, user: { findUnique: jest.fn() }, $transaction: jest.fn() },
}));
const P: any = prisma, R: any = salesRepository, C: any = couponsService;

const tx: any = {
  $queryRaw: jest.fn(),
  customer: { findFirst: jest.fn(), create: jest.fn(), update: jest.fn() },
  saleRecord: { update: jest.fn(), aggregate: jest.fn() },
  saleItem: { create: jest.fn(), createMany: jest.fn(), updateMany: jest.fn() },
  saleInstallment: { createMany: jest.fn() },
  stockMovement: { create: jest.fn() },
  product: { update: jest.fn() },
};
let sql: (t: string) => any[];
const prod = (id: string, o: any = {}) => ({ id, name: `P-${id}`, images: ['i.png'], price: 10, costPrice: 4, storeId: 'st', status: 'ACTIVE', ...o });
const free = (o: any = {}) => ({ entityType: 'FREE', entityTitle: 'Item', quantity: 2, unitPrice: 25, buyerName: 'Buyer', paidAmount: 0, currency: 'ILS', ...o });
const pos = (items: any[], o: any = {}) => free({ items, ...o });
const cart = (id: string, q = 1, price = 10, d = 0) => ({ productId: id, quantity: q, unitPrice: price, discount: d });

beforeEach(() => {
  jest.resetAllMocks();
  (requireStoreAccess as jest.Mock).mockImplementation(async (_u: string, id: string) => ({ store: { id } }));
  P.$transaction.mockImplementation(async (cb: any) => cb(tx));
  P.user.findUnique.mockResolvedValue({ salesCostTrackingEnabled: true });
  P.product.findMany.mockResolvedValue([prod('a'), prod('b')]);
  sql = (t) => (t.includes('"products"') ? [{ id: 'a', storeId: 'st', stockQuantity: 10, status: 'ACTIVE' }] : t.includes('loyaltyPoints') ? [{ loyaltyPoints: 100 }] : t.includes('sales_customers') ? [{ id: 'c1' }] : []);
  tx.$queryRaw.mockImplementation(async (q: any) => sql(String(q.sql ?? q.strings?.join('') ?? q)));
  (invoicesService.nextInvoiceNumber as jest.Mock).mockResolvedValue('INV-1');
  R.create.mockResolvedValue({ id: 'sale1' });
  R.findByIdTx.mockResolvedValue({ id: 'sale1', done: true });
  tx.stockMovement.create.mockResolvedValue({ id: 'mv' });
  tx.customer.findFirst.mockResolvedValue(null);
  tx.customer.create.mockResolvedValue({ id: 'c1' });
  tx.saleRecord.aggregate.mockResolvedValue({ _sum: {}, _count: { _all: 1 }, _min: {}, _max: {} });
  C.resolve.mockResolvedValue({ discount: 5, coupon: { id: 'cp', code: 'SAVE' } });
});
const created = () => R.create.mock.calls[0][1];

describe('create: single-line FREE sale', () => {
  it('computes total, due and status; creates an item row', async () => {
    const out = await svc.create('u', free({ paidAmount: 20 }) as any);
    expect(out).toEqual({ id: 'sale1', done: true });
    expect(created()).toMatchObject({ totalPrice: 50, paidAmount: 20, dueAmount: 30, paymentStatus: 'PARTIAL', invoiceNumber: 'INV-1', quantity: 2, unitPrice: 25, entityTitle: 'Item', offlineOperationId: null });
    expect(tx.saleItem.create.mock.calls[0][0].data).toMatchObject({ entityType: 'FREE', productId: null, lineTotal: 50, quantity: 2 });
  });
  it('unpaid sale is UNPAID', async () => {
    await svc.create('u', free() as any);
    expect(created().paymentStatus).toBe('UNPAID');
  });
  it('fully paid is PAID', async () => {
    await svc.create('u', free({ paidAmount: 50 }) as any);
    expect(created()).toMatchObject({ paymentStatus: 'PAID', dueAmount: 0 });
  });
  it('past due date marks OVERDUE', async () => {
    await svc.create('u', free({ dueDate: new Date(Date.now() - 864e5) }) as any);
    expect(created().paymentStatus).toBe('OVERDUE');
  });
  it('rejects paying more than the total', async () => {
    await expect(svc.create('u', free({ paidAmount: 50.01 }) as any)).rejects.toMatchObject({ code: 'PAYMENT_EXCEEDS_TOTAL' });
    expect(P.$transaction).not.toHaveBeenCalled();
  });
  it('payment.amount takes precedence over paidAmount', async () => {
    await svc.create('u', free({ paidAmount: 5, payment: { amount: 30, method: 'CASH' } }) as any);
    expect(created().paidAmount).toBe(30);
  });
  it('records the single payment row', async () => {
    await svc.create('u', free({ payment: { amount: 30, method: 'CARD', transferRef: 'r', note: 'n' } }) as any);
    expect(R.addPayment).toHaveBeenCalledWith(tx, { sale: { connect: { id: 'sale1' } }, amount: 30, method: 'CARD', transferRef: 'r', note: 'n' });
  });
  it('writes no payment row for a zero payment', async () => {
    await svc.create('u', free({ payment: { amount: 0, method: 'CASH' } }) as any);
    expect(R.addPayment).not.toHaveBeenCalled();
  });
  it('records split payments that add up', async () => {
    await svc.create('u', free({ paidAmount: 50, payments: [{ amount: 20, method: 'CASH' }, { amount: 30, method: 'CARD' }] }) as any);
    expect(R.addPayment).toHaveBeenCalledTimes(2);
  });
  it('rejects split payments that do not add up', async () => {
    await expect(svc.create('u', free({ paidAmount: 50, payments: [{ amount: 20, method: 'CASH' }, { amount: 20, method: 'CARD' }] }) as any)).rejects.toMatchObject({ code: 'PAYMENTS_TOTAL_MISMATCH' });
  });
  it('sets the offline operation id and the soldAt', async () => {
    const soldAt = new Date('2026-01-01');
    await svc.create('u', free({ soldAt }) as any, 'op');
    expect(created()).toMatchObject({ offlineOperationId: 'op', soldAt });
  });
  it('defaults soldAt to now', async () => {
    await svc.create('u', free() as any);
    expect(created().soldAt).toBeInstanceOf(Date);
  });
  it('stores the normalized buyer phone', async () => {
    await svc.create('u', free({ buyerPhone: '+972 (59) 123-45' }) as any);
    expect(created().buyerPhone).toBe('+9725912345');
  });
  it('connects a service request', async () => {
    await svc.create('u', free({ serviceRequestId: 'sr' }) as any).catch(() => {});
    // FREE sales ignore ownership checks but still link the request
    expect(created().serviceRequest).toEqual({ connect: { id: 'sr' } });
  });
  it('connects the store for a FREE sale with storeId', async () => {
    await svc.create('u', free({ storeId: 's9' }) as any);
    expect(created().store).toEqual({ connect: { id: 's9' } });
  });
  it('hides cost price when cost tracking is off', async () => {
    P.user.findUnique.mockResolvedValue({ salesCostTrackingEnabled: false });
    await svc.create('u', free({ costPrice: 7 }) as any);
    expect(created().costPrice).toBeNull();
    expect(tx.saleItem.create.mock.calls[0][0].data.costPrice).toBeNull();
  });
  it('keeps cost price when tracking is on', async () => {
    await svc.create('u', free({ costPrice: 7 }) as any);
    expect(created().costPrice).toBe(7);
  });
  it('rejects duplicate installment numbers', async () => {
    await expect(svc.create('u', free({ installments: [{ installmentNo: 1, amount: 10, dueDate: new Date() }, { installmentNo: 1, amount: 10, dueDate: new Date() }] }) as any)).rejects.toMatchObject({ code: 'DUPLICATE_INSTALLMENT_NO' });
  });
  it('creates installments', async () => {
    const d = new Date();
    await svc.create('u', free({ installments: [{ installmentNo: 1, amount: 10, dueDate: d, note: 'a' }, { installmentNo: 2, amount: 15, dueDate: d }] }) as any);
    expect(tx.saleInstallment.createMany.mock.calls[0][0].data).toEqual([
      { saleId: 'sale1', installmentNo: 1, amount: 10, dueDate: d, note: 'a' },
      { saleId: 'sale1', installmentNo: 2, amount: 15, dueDate: d, note: undefined },
    ]);
  });
});

describe('create: customers', () => {
  it('uses an explicit customerId', async () => {
    tx.customer.findFirst.mockResolvedValue({ id: 'c7' });
    await svc.create('u', free({ customerId: 'c7' }) as any);
    expect(tx.customer.findFirst).toHaveBeenCalledWith({ where: { id: 'c7', sellerId: 'u' } });
    expect(created().customer).toEqual({ connect: { id: 'c7' } });
    expect(tx.customer.update).toHaveBeenCalled();
  });
  it('404 for an unknown customerId', async () => {
    await expect(svc.create('u', free({ customerId: 'zz' }) as any)).rejects.toMatchObject({ code: 'CUSTOMER_NOT_FOUND' });
  });
  it('reuses a customer found by phone', async () => {
    tx.customer.findFirst.mockResolvedValue({ id: 'c8' });
    await svc.create('u', free({ buyerPhone: '0599-123' }) as any);
    expect(tx.customer.findFirst).toHaveBeenCalledWith({ where: { sellerId: 'u', phone: '0599123' } });
    expect(tx.customer.create).not.toHaveBeenCalled();
    expect(created().customer).toEqual({ connect: { id: 'c8' } });
  });
  it('creates a customer for a new phone', async () => {
    await svc.create('u', free({ buyerPhone: '0599123' }) as any);
    expect(tx.customer.create.mock.calls[0][0].data).toEqual({ seller: { connect: { id: 'u' } }, name: 'Buyer', phone: '0599123', tags: [] });
  });
  it('no phone and no id means no customer', async () => {
    await svc.create('u', free() as any);
    expect(created().customer).toBeUndefined();
    expect(tx.customer.update).not.toHaveBeenCalled();
  });
});

describe('create: PRODUCT sale stock handling', () => {
  const product = (o: any = {}) => free({ entityType: 'PRODUCT', entityId: 'a', storeId: 'st', quantity: 3, unitPrice: 10, ...o });
  beforeEach(() => P.product.findUnique.mockResolvedValue(prod('a')));
  it('decrements stock and logs a movement', async () => {
    await svc.create('u', product() as any);
    expect(tx.stockMovement.create.mock.calls[0][0].data).toMatchObject({ productId: 'a', previousQuantity: 10, newQuantity: 7, delta: -3, reason: 'SALE:sale1', changedByUserId: 'u' });
    expect(tx.saleRecord.update).toHaveBeenCalledWith({ where: { id: 'sale1' }, data: { stockMovementId: 'mv' } });
    expect(tx.saleItem.updateMany).toHaveBeenCalled();
    expect(tx.product.update).toHaveBeenCalledWith({ where: { id: 'a' }, data: { stockQuantity: 7, availability: expect.anything() } });
  });
  it('rejects insufficient stock', async () => {
    await expect(svc.create('u', product({ quantity: 11 }) as any)).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK' });
  });
  it('allows selling exactly the stock', async () => {
    await expect(svc.create('u', product({ quantity: 10 }) as any)).resolves.toBeDefined();
  });
  it('untracked stock logs a movement but updates no quantity', async () => {
    sql = (t) => (t.includes('"products"') ? [{ id: 'a', storeId: 'st', stockQuantity: null, status: 'ACTIVE' }] : []);
    await svc.create('u', product() as any);
    expect(tx.stockMovement.create.mock.calls[0][0].data.newQuantity).toBeNull();
    expect(tx.product.update).not.toHaveBeenCalled();
  });
  it('conflicts when the product moved stores', async () => {
    sql = (t) => (t.includes('"products"') ? [{ id: 'a', storeId: 'other', stockQuantity: 10, status: 'ACTIVE' }] : []);
    await expect(svc.create('u', product() as any)).rejects.toMatchObject({ code: 'PRODUCT_STORE_CHANGED' });
  });
  it('404 when the product vanished under lock', async () => {
    sql = () => [];
    await expect(svc.create('u', product() as any)).rejects.toMatchObject({ code: 'PRODUCT_NOT_FOUND' });
  });
  it('links the item row to the product', async () => {
    await svc.create('u', product() as any);
    expect(tx.saleItem.create.mock.calls[0][0].data).toMatchObject({ productId: 'a', entityType: 'PRODUCT' });
  });
});

describe('create: manual items', () => {
  const manual = (o: any = {}) => free({ manualItems: [{ title: ' A ', quantity: 2, unitPrice: 10.25 }, { title: 'B', quantity: 1, unitPrice: 5 }], ...o });
  it('totals the lines and builds a summary title', async () => {
    await svc.create('u', manual() as any);
    expect(created()).toMatchObject({ totalPrice: 25.5, quantity: 3, entityTitle: 'A + 1 أصناف' });
    expect(tx.saleItem.createMany.mock.calls[0][0].data).toHaveLength(2);
    expect(tx.saleItem.createMany.mock.calls[0][0].data[0]).toMatchObject({ title: 'A', entityType: 'FREE', lineTotal: 20.5 });
  });
  it('unit price is the average', async () => {
    await svc.create('u', manual() as any);
    expect(created().unitPrice).toBeCloseTo(8.5, 2);
  });
});

describe('create: POS carts', () => {
  beforeEach(() => {
    sql = (t) => (t.includes('"products"') ? [{ id: 'x', storeId: 'st', stockQuantity: 10, status: 'ACTIVE' }] : t.includes('loyaltyPoints') ? [{ loyaltyPoints: 100 }] : t.includes('sales_customers') ? [{ id: 'c1' }] : []);
  });
  it('single product cart: title, entity id, store and totals', async () => {
    await svc.create('u', pos([cart('a', 2, 10, 1)]) as any);
    expect(created()).toMatchObject({ entityTitle: 'P-a', entityId: 'a', totalPrice: 18, quantity: 2, costPrice: 4 });
    expect(created().store).toEqual({ connect: { id: 'st' } });
    expect(tx.saleItem.create.mock.calls[0][0].data).toMatchObject({ productId: 'a', lineTotal: 18, unitPrice: 10, costPrice: 4, stockMovementId: 'mv' });
    expect(tx.stockMovement.create.mock.calls[0][0].data.reason).toBe('SALE:sale1:a');
  });
  it('multi product cart: summary title, null entity id', async () => {
    await svc.create('u', pos([cart('a'), cart('b', 3, 20)]) as any);
    expect(created().entityTitle).toBe('P-a + 1 منتجات');
    expect(created().entityId).toBeNull();
    expect(created().totalPrice).toBe(70);
  });
  it('locks product rows in id order', async () => {
    const order: string[] = [];
    tx.$queryRaw.mockImplementation(async (q: any) => {
      const t = String(q.sql ?? q.strings?.join('') ?? q);
      if (t.includes('"products"')) { const id = q.values?.[0]; order.push(id); return [{ id, storeId: 'st', stockQuantity: 10, status: 'ACTIVE' }]; }
      return [];
    });
    await svc.create('u', pos([cart('b'), cart('a')]) as any);
    expect(order).toEqual(['a', 'b']);
  });
  it('rejects insufficient stock', async () => {
    sql = () => [{ id: 'x', storeId: 'st', stockQuantity: 1, status: 'ACTIVE' }];
    await expect(svc.create('u', pos([cart('a', 2)]) as any)).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK' });
  });
  it('conflicts when the store changed', async () => {
    sql = () => [{ id: 'x', storeId: 'other', stockQuantity: 10, status: 'ACTIVE' }];
    await expect(svc.create('u', pos([cart('a')]) as any)).rejects.toMatchObject({ code: 'PRODUCT_STORE_CHANGED' });
  });
  it('untracked stock products do not update quantity', async () => {
    sql = () => [{ id: 'x', storeId: 'st', stockQuantity: null, status: 'ACTIVE' }];
    await svc.create('u', pos([cart('a')]) as any);
    expect(tx.product.update).not.toHaveBeenCalled();
  });
  it('cost is omitted from item rows when tracking is off', async () => {
    P.user.findUnique.mockResolvedValue({ salesCostTrackingEnabled: false });
    await svc.create('u', pos([cart('a')]) as any);
    expect(tx.saleItem.create.mock.calls[0][0].data.costPrice).toBeNull();
    expect(created().costPrice).toBeNull();
  });
  it('average cost is computed from the lines', async () => {
    P.product.findMany.mockResolvedValue([prod('a', { costPrice: 2 }), prod('b', { costPrice: null })]);
    await svc.create('u', pos([cart('a', 2), cart('b', 2)]) as any);
    expect(created().costPrice).toBe(1);
  });

  describe('coupons', () => {
    it('applies the discount and consumes the coupon', async () => {
      await svc.create('u', pos([cart('a', 1, 40), cart('b', 1, 60)], { couponCode: 'SAVE' }) as any);
      expect(C.resolve).toHaveBeenCalledWith('st', 'SAVE', 100);
      expect(C.consume).toHaveBeenCalledWith(tx, 'cp');
      expect(created()).toMatchObject({ totalPrice: 95, couponCode: 'SAVE', couponDiscount: 5, coupon: { connect: { id: 'cp' } } });
      const sum = tx.saleItem.create.mock.calls.reduce((s: number, c: any) => s + c[0].data.lineTotal, 0);
      expect(Math.round(sum * 100) / 100).toBe(95);
    });
    it('propagates resolve errors', async () => {
      C.resolve.mockRejectedValue(new Error('bad coupon'));
      await expect(svc.create('u', pos([cart('a')], { couponCode: 'X' }) as any)).rejects.toThrow('bad coupon');
    });
  });
  describe('loyalty points', () => {
    const redeem = (n: number, o: any = {}) => pos([cart('a', 1, 100)], { redeemPoints: n, customerId: 'c1', ...o });
    beforeEach(() => tx.customer.findFirst.mockResolvedValue({ id: 'c1' }));
    it('POS only', async () => {
      await expect(svc.create('u', free({ redeemPoints: 10 }) as any)).rejects.toMatchObject({ code: 'LOYALTY_POS_ONLY' });
    });
    it('cannot exceed the cart total', async () => {
      await expect(svc.create('u', redeem(500) as any)).rejects.toMatchObject({ code: 'LOYALTY_EXCEEDS_TOTAL' });
    });
    it('needs a customer', async () => {
      await expect(svc.create('u', pos([cart('a', 1, 100)], { redeemPoints: 10 }) as any)).rejects.toMatchObject({ code: 'LOYALTY_CUSTOMER_REQUIRED' });
    });
    it('needs enough points', async () => {
      sql = (t) => (t.includes('loyaltyPoints') ? [{ loyaltyPoints: 5 }] : t.includes('"products"') ? [{ id: 'x', storeId: 'st', stockQuantity: 10, status: 'ACTIVE' }] : []);
      await expect(svc.create('u', redeem(10) as any)).rejects.toMatchObject({ code: 'INSUFFICIENT_LOYALTY_POINTS' });
    });
    it('fails when the customer row cannot be locked', async () => {
      sql = (t) => (t.includes('"products"') ? [{ id: 'x', storeId: 'st', stockQuantity: 10, status: 'ACTIVE' }] : []);
      await expect(svc.create('u', redeem(10) as any)).rejects.toMatchObject({ code: 'INSUFFICIENT_LOYALTY_POINTS' });
    });
    it('redeems points as a discount', async () => {
      await svc.create('u', redeem(20) as any);
      expect(created()).toMatchObject({ loyaltyPointsRedeemed: 20, loyaltyDiscount: 10, totalPrice: 90 });
    });
  });
});

describe('create: replay & race handling', () => {
  it('P2002 on an offline sale returns the existing sale', async () => {
    const dup = new Prisma.PrismaClientKnownRequestError('d', { code: 'P2002', clientVersion: 'x' });
    P.$transaction.mockRejectedValue(dup);
    P.saleRecord.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 'old' });
    R.findById.mockResolvedValue({ id: 'old' });
    await expect(svc.create('u', free() as any, 'op')).resolves.toEqual({ id: 'old' });
  });
  it('P2002 without a stored sale rethrows', async () => {
    const dup = new Prisma.PrismaClientKnownRequestError('d', { code: 'P2002', clientVersion: 'x' });
    P.$transaction.mockRejectedValue(dup);
    P.saleRecord.findFirst.mockResolvedValue(null);
    await expect(svc.create('u', free() as any, 'op')).rejects.toBe(dup);
  });
  it('other errors are rethrown', async () => {
    const e = new Error('boom');
    P.$transaction.mockRejectedValue(e);
    await expect(svc.create('u', free() as any, 'op')).rejects.toBe(e);
  });
  it('P2002 without an op id is rethrown', async () => {
    const dup = new Prisma.PrismaClientKnownRequestError('d', { code: 'P2002', clientVersion: 'x' });
    P.$transaction.mockRejectedValue(dup);
    await expect(svc.create('u', free() as any)).rejects.toBe(dup);
  });
});
