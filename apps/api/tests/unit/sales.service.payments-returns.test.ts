import { salesService as svc } from '../../src/modules/commerce/sales/sales.service';
import { salesRepository } from '../../src/modules/commerce/sales/sales.repository';
import { prisma } from '../../src/config/prisma';

jest.mock('../../src/modules/commerce/sales/sales.repository');
jest.mock('../../src/modules/commerce/sales/invoices.service');
jest.mock('../../src/modules/commerce/stores/store-members.service');
jest.mock('../../src/shared/cache/userCache', () => ({ userCache: { invalidate: jest.fn() } }));
jest.mock('../../src/config/prisma', () => ({
  prisma: { saleRecord: { findUnique: jest.fn() }, salePayment: { findUnique: jest.fn() }, saleReturn: { findUnique: jest.fn() }, $transaction: jest.fn() },
}));
const P: any = prisma, R: any = salesRepository;
const future = new Date(Date.now() + 864e5 * 5), past = new Date(Date.now() - 864e5 * 5);

const tx: any = {
  $queryRaw: jest.fn(),
  saleRecord: { findUnique: jest.fn(), update: jest.fn(), aggregate: jest.fn() },
  salePayment: { findUnique: jest.fn() },
  saleReturn: { findUnique: jest.fn() },
  saleItem: { update: jest.fn() },
  stockMovement: { create: jest.fn() },
  product: { update: jest.fn() },
  customer: { update: jest.fn() },
};
const item = (o: any = {}) => ({ id: 'it1', entityType: 'PRODUCT', productId: 'p1', quantity: 4, returnedQuantity: 0, lineTotal: 40, returns: [], ...o });
const sale = (o: any = {}) => ({ id: 's1', sellerId: 'u', customerId: null, totalPrice: 100, refundedAmount: 0, paidAmount: 40, dueAmount: 60, dueDate: null, items: [item()], ...o });
let sql: (text: string) => any[];

beforeEach(() => {
  jest.resetAllMocks();
  P.$transaction.mockImplementation(async (cb: any) => cb(tx));
  R.findById.mockResolvedValue({ id: 's1', sellerId: 'u' });
  R.findByIdTx.mockResolvedValue({ id: 's1', fresh: true });
  sql = (t) => (t.includes('sale_records') ? [{ id: 's1' }] : t.includes('sales_customers') ? [{ id: 'c1' }] : t.includes('products') ? [{ id: 'p1', storeId: 'st', stockQuantity: 10, status: 'ACTIVE' }] : []);
  tx.$queryRaw.mockImplementation(async (q: any) => sql(String(q.sql ?? q.strings?.join('') ?? q)));
  tx.saleRecord.findUnique.mockResolvedValue(sale());
  tx.salePayment.findUnique.mockResolvedValue(null);
  tx.saleReturn.findUnique.mockResolvedValue(null);
  tx.saleRecord.aggregate.mockResolvedValue({ _sum: { totalPrice: 100, refundedAmount: 10, dueAmount: 20, loyaltyPointsRedeemed: 0 }, _count: { _all: 2 }, _min: { soldAt: past }, _max: { soldAt: future } });
  tx.stockMovement.create.mockResolvedValue({ id: 'mv1' });
});

const pay = (o: any = {}) => ({ amount: 10, method: 'CASH', ...o });

describe('addPayment', () => {
  it('404 for a sale of another seller before any transaction', async () => {
    R.findById.mockResolvedValue({ id: 's1', sellerId: 'x' });
    await expect(svc.addPayment('u', 's1', pay() as any)).rejects.toMatchObject({ code: 'SALE_NOT_FOUND' });
    expect(P.$transaction).not.toHaveBeenCalled();
  });
  it('404 when the row lock finds nothing', async () => {
    sql = () => [];
    await expect(svc.addPayment('u', 's1', pay() as any)).rejects.toMatchObject({ code: 'SALE_NOT_FOUND' });
  });
  it('404 when the sale row vanished after locking', async () => {
    tx.saleRecord.findUnique.mockResolvedValue(null);
    await expect(svc.addPayment('u', 's1', pay() as any)).rejects.toMatchObject({ code: 'SALE_NOT_FOUND' });
  });
  it('404 when the locked sale belongs to someone else', async () => {
    tx.saleRecord.findUnique.mockResolvedValue(sale({ sellerId: 'x' }));
    await expect(svc.addPayment('u', 's1', pay() as any)).rejects.toMatchObject({ code: 'SALE_NOT_FOUND' });
  });
  it('rejects overpayment', async () => {
    await expect(svc.addPayment('u', 's1', pay({ amount: 60.01 }) as any)).rejects.toMatchObject({ code: 'PAYMENT_EXCEEDS_DUE' });
    expect(R.addPayment).not.toHaveBeenCalled();
  });
  it('accepts a payment of exactly the due amount and marks PAID', async () => {
    await svc.addPayment('u', 's1', pay({ amount: 60 }) as any);
    expect(tx.saleRecord.update).toHaveBeenCalledWith({ where: { id: 's1' }, data: { paidAmount: 100, dueAmount: 0, paymentStatus: 'PAID' } });
  });
  it('partial payment keeps PARTIAL', async () => {
    await svc.addPayment('u', 's1', pay() as any);
    expect(tx.saleRecord.update.mock.calls[0][0].data).toEqual({ paidAmount: 50, dueAmount: 50, paymentStatus: 'PARTIAL' });
  });
  it('first payment on an unpaid sale gives PARTIAL', async () => {
    tx.saleRecord.findUnique.mockResolvedValue(sale({ paidAmount: 0, dueAmount: 100 }));
    await svc.addPayment('u', 's1', pay() as any);
    expect(tx.saleRecord.update.mock.calls[0][0].data.paymentStatus).toBe('PARTIAL');
  });
  it('past due date yields OVERDUE', async () => {
    tx.saleRecord.findUnique.mockResolvedValue(sale({ dueDate: past }));
    await svc.addPayment('u', 's1', pay() as any);
    expect(tx.saleRecord.update.mock.calls[0][0].data.paymentStatus).toBe('OVERDUE');
  });
  it('refunds reduce the amount owed', async () => {
    tx.saleRecord.findUnique.mockResolvedValue(sale({ refundedAmount: 20, paidAmount: 40, dueAmount: 40 }));
    await svc.addPayment('u', 's1', pay({ amount: 40 }) as any);
    expect(tx.saleRecord.update.mock.calls[0][0].data).toEqual({ paidAmount: 80, dueAmount: 0, paymentStatus: 'PAID' });
  });
  it('writes the payment row with all fields and connects the sale', async () => {
    const paidAt = new Date('2026-02-01');
    await svc.addPayment('u', 's1', pay({ transferRef: 'r', note: 'n', paidAt }) as any);
    expect(R.addPayment).toHaveBeenCalledWith(tx, { sale: { connect: { id: 's1' } }, amount: 10, method: 'CASH', transferRef: 'r', paidAt, note: 'n' });
  });
  it('includes the offline operation id when given', async () => {
    await svc.addPayment('u', 's1', pay({ offlineOperationId: 'op' }) as any);
    expect(R.addPayment.mock.calls[0][1].offlineOperationId).toBe('op');
  });
  it('replays an identical operation without a second write', async () => {
    tx.salePayment.findUnique.mockResolvedValue({ saleId: 's1', amount: 10, method: 'CASH', transferRef: null, note: null, paidAt: new Date() });
    const out = await svc.addPayment('u', 's1', pay({ offlineOperationId: 'op' }) as any);
    expect(out).toEqual({ id: 's1', fresh: true });
    expect(R.addPayment).not.toHaveBeenCalled();
  });
  it('replay is checked before the balance (full payment replay is not an overpayment)', async () => {
    tx.saleRecord.findUnique.mockResolvedValue(sale({ dueAmount: 0, paidAmount: 100 }));
    tx.salePayment.findUnique.mockResolvedValue({ saleId: 's1', amount: 60, method: 'CASH', transferRef: null, note: null, paidAt: new Date() });
    await expect(svc.addPayment('u', 's1', pay({ amount: 60, offlineOperationId: 'op' }) as any)).resolves.toBeDefined();
  });
  const base = { saleId: 's1', amount: 10, method: 'CASH', transferRef: null, note: null, paidAt: new Date('2026-01-01') };
  it.each([
    ['sale', { saleId: 'z' }], ['amount', { amount: 11 }], ['method', { method: 'CARD' }],
    ['transferRef', { transferRef: 'q' }], ['note', { note: 'q' }], ['paidAt', { paidAt: new Date('2026-03-03') }],
  ])('conflict when %s differs', async (_n, diff: any) => {
    tx.salePayment.findUnique.mockResolvedValue({ ...base, ...diff });
    await expect(svc.addPayment('u', 's1', pay({ offlineOperationId: 'op', paidAt: new Date('2026-01-01') }) as any)).rejects.toMatchObject({ code: 'PAYMENT_OPERATION_CONFLICT' });
  });
  it('paidAt is ignored in the comparison when the input has none', async () => {
    tx.salePayment.findUnique.mockResolvedValue({ ...base, paidAt: new Date('2030-01-01') });
    await expect(svc.addPayment('u', 's1', pay({ offlineOperationId: 'op' }) as any)).resolves.toBeDefined();
  });
  it('recomputes the customer aggregates when the sale has a customer', async () => {
    tx.saleRecord.findUnique.mockResolvedValue(sale({ customerId: 'c1' }));
    await svc.addPayment('u', 's1', pay() as any);
    const data = tx.customer.update.mock.calls[0][0].data;
    expect(data).toMatchObject({ totalSpent: 90, totalDue: 20, purchaseCount: 2, firstPurchaseAt: past, lastPurchaseAt: future });
    expect(data.loyaltyPoints).toEqual(expect.any(Number));
  });
  it('skips the customer update when the customer row cannot be locked', async () => {
    tx.saleRecord.findUnique.mockResolvedValue(sale({ customerId: 'c1' }));
    sql = (t) => (t.includes('sale_records') ? [{ id: 's1' }] : []);
    await svc.addPayment('u', 's1', pay() as any);
    expect(tx.customer.update).not.toHaveBeenCalled();
  });
  it('handles null aggregate sums', async () => {
    tx.saleRecord.findUnique.mockResolvedValue(sale({ customerId: 'c1' }));
    tx.saleRecord.aggregate.mockResolvedValue({ _sum: {}, _count: { _all: 0 }, _min: {}, _max: {} });
    await svc.addPayment('u', 's1', pay() as any);
    expect(tx.customer.update.mock.calls[0][0].data).toMatchObject({ totalSpent: 0, totalDue: 0, purchaseCount: 0 });
  });
  describe('P2002 race', () => {
    const dup = Object.assign(new Error('dup'), { code: 'P2002' });
    beforeEach(() => P.$transaction.mockRejectedValue(dup));
    it('returns the existing sale on an identical payment', async () => {
      P.salePayment.findUnique.mockResolvedValue({ saleId: 's1', amount: 10, method: 'CASH', transferRef: null, note: null, paidAt: new Date() });
      await expect(svc.addPayment('u', 's1', pay({ offlineOperationId: 'op' }) as any)).resolves.toMatchObject({ id: 's1' });
    });
    it('conflicts when different', async () => {
      P.salePayment.findUnique.mockResolvedValue({ saleId: 'other', amount: 10, method: 'CASH', transferRef: null, note: null, paidAt: new Date() });
      await expect(svc.addPayment('u', 's1', pay({ offlineOperationId: 'op' }) as any)).rejects.toMatchObject({ code: 'PAYMENT_OPERATION_CONFLICT' });
    });
    it('rethrows when nothing found', async () => {
      P.salePayment.findUnique.mockResolvedValue(null);
      await expect(svc.addPayment('u', 's1', pay({ offlineOperationId: 'op' }) as any)).rejects.toBe(dup);
    });
    it('rethrows without an operation id', async () => {
      await expect(svc.addPayment('u', 's1', pay() as any)).rejects.toBe(dup);
    });
  });
  it('rethrows unrelated errors', async () => {
    const e = new Error('x'); P.$transaction.mockRejectedValue(e);
    await expect(svc.addPayment('u', 's1', pay({ offlineOperationId: 'op' }) as any)).rejects.toBe(e);
  });
});

const ret = (o: any = {}) => ({ quantity: 1, refundAmount: 10, reason: 'DEFECT', restockedToInventory: false, ...o });

describe('addReturn', () => {
  it('404 for another seller before transaction', async () => {
    R.findById.mockResolvedValue(null);
    await expect(svc.addReturn('u', 's1', ret() as any)).rejects.toMatchObject({ code: 'SALE_NOT_FOUND' });
    expect(P.$transaction).not.toHaveBeenCalled();
  });
  it('404 when locked sale belongs to another seller', async () => {
    tx.saleRecord.findUnique.mockResolvedValue(sale({ sellerId: 'x' }));
    await expect(svc.addReturn('u', 's1', ret() as any)).rejects.toMatchObject({ code: 'SALE_NOT_FOUND' });
  });
  it('requires itemId on a multi-item sale', async () => {
    tx.saleRecord.findUnique.mockResolvedValue(sale({ items: [item(), item({ id: 'it2' })] }));
    await expect(svc.addReturn('u', 's1', ret() as any)).rejects.toMatchObject({ code: 'RETURN_ITEM_REQUIRED' });
  });
  it('rejects an unknown itemId', async () => {
    await expect(svc.addReturn('u', 's1', ret({ itemId: 'nope' }) as any)).rejects.toMatchObject({ code: 'RETURN_ITEM_REQUIRED' });
  });
  it('accepts an explicit itemId on multi-item sales', async () => {
    tx.saleRecord.findUnique.mockResolvedValue(sale({ items: [item(), item({ id: 'it2', entityType: 'FREE', productId: null })] }));
    await svc.addReturn('u', 's1', ret({ itemId: 'it2' }) as any);
    expect(tx.saleItem.update).toHaveBeenCalledWith({ where: { id: 'it2' }, data: { returnedQuantity: { increment: 1 } } });
  });
  it('rejects returning more than sold, counting earlier returns', async () => {
    tx.saleRecord.findUnique.mockResolvedValue(sale({ items: [item({ returnedQuantity: 3 })] }));
    await expect(svc.addReturn('u', 's1', ret({ quantity: 2 }) as any)).rejects.toMatchObject({ code: 'RETURN_QUANTITY_EXCEEDED' });
  });
  it('rejects a refund above the remaining sale value', async () => {
    tx.saleRecord.findUnique.mockResolvedValue(sale({ refundedAmount: 95 }));
    await expect(svc.addReturn('u', 's1', ret({ refundAmount: 10 }) as any)).rejects.toMatchObject({ code: 'REFUND_EXCEEDS_SALE' });
  });
  it('rejects a refund above the returned quantity value (discounted line)', async () => {
    await expect(svc.addReturn('u', 's1', ret({ refundAmount: 10.01 }) as any)).rejects.toMatchObject({ code: 'REFUND_EXCEEDS_ITEM_VALUE' });
  });
  it('counts prior refunds against the item ceiling', async () => {
    tx.saleRecord.findUnique.mockResolvedValue(sale({ items: [item({ returnedQuantity: 1, returns: [{ refundAmount: 10 }, { refundAmount: null }] })] }));
    await expect(svc.addReturn('u', 's1', ret({ refundAmount: 10.5 }) as any)).rejects.toMatchObject({ code: 'REFUND_EXCEEDS_ITEM_VALUE' });
    await expect(svc.addReturn('u', 's1', ret({ refundAmount: 10 }) as any)).resolves.toBeDefined();
  });
  it('item without a returns list is treated as no prior refunds', async () => {
    tx.saleRecord.findUnique.mockResolvedValue(sale({ items: [item({ returns: undefined })] }));
    await expect(svc.addReturn('u', 's1', ret() as any)).resolves.toBeDefined();
  });
  it('writes the return and updates sale totals (still partly paid)', async () => {
    await svc.addReturn('u', 's1', ret({ reasonNote: 'n' }) as any);
    expect(R.addReturn.mock.calls[0][1]).toMatchObject({ sale: { connect: { id: 's1' } }, item: { connect: { id: 'it1' } }, quantity: 1, refundAmount: 10, reason: 'DEFECT', reasonNote: 'n', restockedToInventory: false });
    expect(R.addReturn.mock.calls[0][1].stockMovement).toBeUndefined();
    expect(tx.saleRecord.update).toHaveBeenCalledWith({ where: { id: 's1' }, data: { refundedAmount: 10, dueAmount: 50, paymentStatus: 'PARTIAL' } });
  });
  it('a refund that settles the sale marks it PAID', async () => {
    tx.saleRecord.findUnique.mockResolvedValue(sale({ totalPrice: 50, paidAmount: 40, dueAmount: 10, items: [item({ lineTotal: 50 })] }));
    await svc.addReturn('u', 's1', ret({ refundAmount: 10, quantity: 1 }) as any);
    expect(tx.saleRecord.update.mock.calls[0][0].data).toMatchObject({ dueAmount: 0, paymentStatus: 'PAID' });
  });
  it('overdue stays overdue after a partial refund', async () => {
    tx.saleRecord.findUnique.mockResolvedValue(sale({ dueDate: past }));
    await svc.addReturn('u', 's1', ret() as any);
    expect(tx.saleRecord.update.mock.calls[0][0].data.paymentStatus).toBe('OVERDUE');
  });
  describe('restocking', () => {
    it('adds stock, logs a movement and links it', async () => {
      await svc.addReturn('u', 's1', ret({ quantity: 2, refundAmount: 20, restockedToInventory: true }) as any);
      expect(tx.stockMovement.create.mock.calls[0][0].data).toMatchObject({ productId: 'p1', storeId: 'st', changedByUserId: 'u', previousQuantity: 10, newQuantity: 12, delta: 2, reason: 'RETURN:s1:it1' });
      expect(tx.product.update).toHaveBeenCalledWith({ where: { id: 'p1' }, data: { stockQuantity: 12, availability: expect.anything() } });
      expect(R.addReturn.mock.calls[0][1].stockMovement).toEqual({ connect: { id: 'mv1' } });
    });
    it('skips untracked stock (null quantity)', async () => {
      sql = (t) => (t.includes('products') ? [{ id: 'p1', storeId: 'st', stockQuantity: null, status: 'ACTIVE' }] : [{ id: 's1' }]);
      await svc.addReturn('u', 's1', ret({ restockedToInventory: true }) as any);
      expect(tx.stockMovement.create).not.toHaveBeenCalled();
      expect(R.addReturn.mock.calls[0][1].stockMovement).toBeUndefined();
    });
    it('still restocks a soft-deleted product', async () => {
      sql = (t) => (t.includes('products') ? [{ id: 'p1', storeId: 'st', stockQuantity: 1, status: 'DELETED' }] : [{ id: 's1' }]);
      await svc.addReturn('u', 's1', ret({ restockedToInventory: true }) as any);
      expect(tx.product.update).toHaveBeenCalled();
    });
    it('404 when the product row is gone', async () => {
      sql = (t) => (t.includes('products') ? [] : [{ id: 's1' }]);
      await expect(svc.addReturn('u', 's1', ret({ restockedToInventory: true }) as any)).rejects.toMatchObject({ code: 'PRODUCT_NOT_FOUND' });
    });
    it.each([
      ['non-product item', { entityType: 'FREE' }],
      ['item without productId', { productId: null }],
    ])('does not restock a %s', async (_n, o: any) => {
      tx.saleRecord.findUnique.mockResolvedValue(sale({ items: [item(o)] }));
      await svc.addReturn('u', 's1', ret({ restockedToInventory: true }) as any);
      expect(tx.stockMovement.create).not.toHaveBeenCalled();
    });
    it('does not restock unless asked', async () => {
      await svc.addReturn('u', 's1', ret() as any);
      expect(tx.stockMovement.create).not.toHaveBeenCalled();
    });
  });
  it('updates the customer aggregates', async () => {
    tx.saleRecord.findUnique.mockResolvedValue(sale({ customerId: 'c1' }));
    await svc.addReturn('u', 's1', ret() as any);
    expect(tx.customer.update).toHaveBeenCalled();
  });
  describe('idempotency', () => {
    const ex = (o: any = {}) => ({ saleId: 's1', itemId: 'it1', quantity: 1, refundAmount: 10, reason: 'DEFECT', reasonNote: null, restockedToInventory: false, ...o });
    it('replays an identical return', async () => {
      tx.saleReturn.findUnique.mockResolvedValue(ex());
      await expect(svc.addReturn('u', 's1', ret({ offlineOperationId: 'op' }) as any)).resolves.toEqual({ id: 's1', fresh: true });
      expect(R.addReturn).not.toHaveBeenCalled();
    });
    it.each([
      ['sale', { saleId: 'z' }], ['item', { itemId: 'zz' }], ['quantity', { quantity: 2 }], ['refund', { refundAmount: 11 }],
      ['reason', { reason: 'OTHER' }], ['note', { reasonNote: 'x' }], ['restock', { restockedToInventory: true }],
    ])('conflict when %s differs', async (_n, d: any) => {
      tx.saleReturn.findUnique.mockResolvedValue(ex(d));
      await expect(svc.addReturn('u', 's1', ret({ offlineOperationId: 'op' }) as any)).rejects.toMatchObject({ code: 'RETURN_OPERATION_CONFLICT' });
    });
    it('passes the operation id into the stored return', async () => {
      await svc.addReturn('u', 's1', ret({ offlineOperationId: 'op' }) as any);
      expect(R.addReturn.mock.calls[0][1].offlineOperationId).toBe('op');
    });
  });
  describe('P2002 race', () => {
    const dup = Object.assign(new Error('dup'), { code: 'P2002' });
    const ex = (o: any = {}) => ({ saleId: 's1', itemId: 'it1', quantity: 1, refundAmount: 10, reason: 'DEFECT', reasonNote: null, restockedToInventory: false, ...o });
    beforeEach(() => { P.$transaction.mockRejectedValue(dup); P.saleRecord.findUnique.mockResolvedValue({ items: [{ id: 'it1' }] }); });
    it('resolves to the sale when identical (single item sale)', async () => {
      P.saleReturn.findUnique.mockResolvedValue(ex());
      await expect(svc.addReturn('u', 's1', ret({ offlineOperationId: 'op' }) as any)).resolves.toMatchObject({ id: 's1' });
    });
    it('uses the explicit itemId when given', async () => {
      P.saleReturn.findUnique.mockResolvedValue(ex({ itemId: 'itX' }));
      await expect(svc.addReturn('u', 's1', ret({ offlineOperationId: 'op', itemId: 'itX' }) as any)).resolves.toBeDefined();
    });
    it('conflicts when different', async () => {
      P.saleReturn.findUnique.mockResolvedValue(ex({ quantity: 9 }));
      await expect(svc.addReturn('u', 's1', ret({ offlineOperationId: 'op' }) as any)).rejects.toMatchObject({ code: 'RETURN_OPERATION_CONFLICT' });
    });
    it('multi-item snapshot without itemId cannot match', async () => {
      P.saleRecord.findUnique.mockResolvedValue({ items: [{ id: 'a' }, { id: 'b' }] });
      P.saleReturn.findUnique.mockResolvedValue(ex());
      await expect(svc.addReturn('u', 's1', ret({ offlineOperationId: 'op' }) as any)).rejects.toMatchObject({ code: 'RETURN_OPERATION_CONFLICT' });
    });
    it('missing snapshot cannot match either', async () => {
      P.saleRecord.findUnique.mockResolvedValue(null);
      P.saleReturn.findUnique.mockResolvedValue(ex());
      await expect(svc.addReturn('u', 's1', ret({ offlineOperationId: 'op' }) as any)).rejects.toMatchObject({ code: 'RETURN_OPERATION_CONFLICT' });
    });
    it('rethrows when nothing found', async () => {
      P.saleReturn.findUnique.mockResolvedValue(null);
      await expect(svc.addReturn('u', 's1', ret({ offlineOperationId: 'op' }) as any)).rejects.toBe(dup);
    });
    it('rethrows without an op id', async () => {
      await expect(svc.addReturn('u', 's1', ret() as any)).rejects.toBe(dup);
    });
  });
  it('rethrows null errors', async () => {
    P.$transaction.mockRejectedValue(null);
    await expect(svc.addReturn('u', 's1', ret({ offlineOperationId: 'op' }) as any)).rejects.toBeNull();
  });
});
