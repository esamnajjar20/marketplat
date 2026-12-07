import { installmentsService as svc } from '../../src/modules/commerce/sales/installments.service';
import { prisma } from '../../src/config/prisma';
import { salesAuditService } from '../../src/modules/commerce/sales/sales-audit.service';

jest.mock('../../src/config/prisma', () => ({
  prisma: {
    saleInstallment: { findUnique: jest.fn(), findMany: jest.fn() },
    salePayment: { findUnique: jest.fn() },
    $transaction: jest.fn(),
  },
}));
jest.mock('../../src/modules/commerce/sales/sales-audit.service', () => ({
  salesAuditService: { record: jest.fn() },
}));

const tx: any = {
  $queryRaw: jest.fn(),
  saleRecord: { findUnique: jest.fn(), update: jest.fn(), aggregate: jest.fn() },
  saleInstallment: { findUnique: jest.fn(), findMany: jest.fn(), update: jest.fn(), updateMany: jest.fn(), delete: jest.fn() },
  salePayment: { create: jest.fn(), findUnique: jest.fn() },
  customer: { update: jest.fn() },
};
const P: any = prisma;
const day = 86400000;
const future = new Date(Date.now() + 10 * day);
const past = new Date(Date.now() - 10 * day);
const sale = { id: 's1', sellerId: 'sel', customerId: null, totalPrice: 100, refundedAmount: 0, paidAmount: 0, dueAmount: 100, dueDate: null };
const inst = (o: any = {}) => ({ id: 'i1', saleId: 's1', installmentNo: 2, amount: 50, paidAmount: 0, status: 'PENDING', dueDate: future, ...o });

beforeEach(() => {
  jest.resetAllMocks();
  P.$transaction.mockImplementation(async (cb: any) => cb(tx));
  P.saleInstallment.findUnique.mockResolvedValue({ id: 'i1', saleId: 's1' });
  tx.$queryRaw.mockResolvedValue([{ id: 's1' }]);
  tx.saleRecord.findUnique.mockResolvedValue(sale);
  tx.saleInstallment.findUnique.mockResolvedValue(inst());
  tx.saleInstallment.findMany.mockResolvedValue([]);
  tx.saleInstallment.update.mockImplementation(async ({ data }: any) => ({ ...inst(), ...data }));
  tx.saleRecord.update.mockResolvedValue({});
  tx.salePayment.create.mockResolvedValue({});
  tx.salePayment.findUnique.mockResolvedValue(null);
});

describe('upcoming / overdue status refresh', () => {
  const rows: Array<[string, any, string]> = [
    ['fully paid', { paidAmount: 50, amount: 50, status: 'PENDING', dueDate: future }, 'PAID'],
    ['over paid', { paidAmount: 60, amount: 50, status: 'PENDING', dueDate: future }, 'PAID'],
    ['partially paid', { paidAmount: 10, amount: 50, status: 'PENDING', dueDate: future }, 'PARTIAL'],
    ['partially paid and late', { paidAmount: 10, amount: 50, status: 'OVERDUE', dueDate: past }, 'PARTIAL'],
    ['unpaid and late', { paidAmount: 0, amount: 50, status: 'PENDING', dueDate: past }, 'OVERDUE'],
    ['unpaid future pending', { paidAmount: 0, amount: 50, status: 'PENDING', dueDate: future }, 'PENDING'],
    ['unpaid future but flagged overdue', { paidAmount: 0, amount: 50, status: 'OVERDUE', dueDate: future }, 'OVERDUE'],
    ['null paid amount, late', { paidAmount: null, amount: 50, status: 'PENDING', dueDate: past }, 'OVERDUE'],
    ['null paid amount, future', { paidAmount: null, amount: 50, status: 'PARTIAL', dueDate: future }, 'PENDING'],
  ];
  it.each(rows)('upcoming: %s -> %s', async (_n, row, expected) => {
    P.saleInstallment.findMany.mockResolvedValue([{ id: 'x', ...row }]);
    const out = await svc.upcoming('sel');
    expect(out[0].status).toBe(expected);
    expect(out[0].id).toBe('x');
  });
  it.each(rows)('overdue: %s -> %s', async (_n, row, expected) => {
    P.saleInstallment.findMany.mockResolvedValue([{ id: 'y', ...row }]);
    const out = await svc.overdue('sel');
    expect(out[0].status).toBe(expected);
  });
  it('upcoming query is scoped to the seller, due in future, limited to 200', async () => {
    P.saleInstallment.findMany.mockResolvedValue([]);
    expect(await svc.upcoming('sel')).toEqual([]);
    const arg = P.saleInstallment.findMany.mock.calls[0][0];
    expect(arg.where.sale).toEqual({ sellerId: 'sel' });
    expect(arg.where.status).toEqual({ in: ['PENDING', 'PARTIAL'] });
    expect(arg.take).toBe(200);
    expect(arg.orderBy).toEqual({ dueDate: 'asc' });
  });
  it('overdue query is scoped to the seller, includes OVERDUE status', async () => {
    P.saleInstallment.findMany.mockResolvedValue([]);
    await svc.overdue('sel');
    const arg = P.saleInstallment.findMany.mock.calls[0][0];
    expect(arg.where.status).toEqual({ in: ['PENDING', 'PARTIAL', 'OVERDUE'] });
    expect(arg.where.dueDate.lt).toBeInstanceOf(Date);
  });
});

describe('update', () => {
  const run = (input: any) => svc.update('sel', 'i1', input);
  it('404 when installment id unknown', async () => {
    P.saleInstallment.findUnique.mockResolvedValue(null);
    await expect(run({ note: 'a', reason: 'r' })).rejects.toMatchObject({ code: 'INSTALLMENT_NOT_FOUND' });
  });
  it('404 when sale lock finds nothing', async () => {
    tx.$queryRaw.mockResolvedValue([]);
    await expect(run({ note: 'a', reason: 'r' })).rejects.toMatchObject({ code: 'INSTALLMENT_NOT_FOUND' });
  });
  it.each([
    ['sale missing', () => tx.saleRecord.findUnique.mockResolvedValue(null)],
    ['installment missing', () => tx.saleInstallment.findUnique.mockResolvedValue(null)],
    ['installment of another sale', () => tx.saleInstallment.findUnique.mockResolvedValue(inst({ saleId: 'other' }))],
    ['other seller', () => tx.saleRecord.findUnique.mockResolvedValue({ ...sale, sellerId: 'x' })],
  ])('404 when %s', async (_n, setup: any) => {
    setup();
    await expect(run({ note: 'a', reason: 'r' })).rejects.toMatchObject({ code: 'INSTALLMENT_NOT_FOUND' });
    expect(tx.saleInstallment.update).not.toHaveBeenCalled();
  });
  it('rejects rescheduling a paid installment (amount)', async () => {
    tx.saleInstallment.findUnique.mockResolvedValue(inst({ status: 'PAID', paidAmount: 50 }));
    await expect(run({ amount: 60, reason: 'r' })).rejects.toMatchObject({ code: 'INSTALLMENT_ALREADY_PAID' });
  });
  it('rejects rescheduling a paid installment (dueDate)', async () => {
    tx.saleInstallment.findUnique.mockResolvedValue(inst({ status: 'PAID', paidAmount: 50 }));
    await expect(run({ dueDate: future, reason: 'r' })).rejects.toMatchObject({ code: 'INSTALLMENT_ALREADY_PAID' });
  });
  it('allows a note-only edit on a paid installment', async () => {
    tx.saleInstallment.findUnique.mockResolvedValue(inst({ status: 'PAID', paidAmount: 50 }));
    await run({ note: 'thanks', reason: 'r' });
    const data = tx.saleInstallment.update.mock.calls[0][0].data;
    expect(data).toEqual({ note: 'thanks', status: 'PAID' });
  });
  it('rejects amount below collected', async () => {
    tx.saleInstallment.findUnique.mockResolvedValue(inst({ paidAmount: 30 }));
    await expect(run({ amount: 20, reason: 'r' })).rejects.toMatchObject({ code: 'INSTALLMENT_AMOUNT_BELOW_PAID' });
  });
  it('rejects installments exceeding remaining sale balance', async () => {
    tx.saleInstallment.findMany.mockResolvedValue([
      { id: 'o1', amount: 60, paidAmount: 0, status: 'PENDING' },
      { id: 'o2', amount: 40, paidAmount: 40, status: 'PAID' },
    ]);
    await expect(run({ amount: 50, reason: 'r' })).rejects.toMatchObject({ code: 'INSTALLMENTS_EXCEED_DUE' });
  });
  it('counts partially paid siblings by remaining only, and null paid as 0', async () => {
    tx.saleInstallment.findMany.mockResolvedValue([
      { id: 'o1', amount: 30, paidAmount: 10, status: 'PARTIAL' },
      { id: 'o2', amount: 10, paidAmount: null, status: 'PENDING' },
      { id: 'o3', amount: 10, paidAmount: 50, status: 'PARTIAL' },
    ]);
    await run({ amount: 70, reason: 'r' }); // 20 + 10 + 0 + 70 = 100 <= 100
    expect(tx.saleInstallment.update).toHaveBeenCalled();
  });
  it('applies amount, dueDate and note to the update data', async () => {
    const d = new Date(Date.now() + 3 * day);
    await run({ amount: 40, dueDate: d, note: 'n', reason: 'why' });
    const data = tx.saleInstallment.update.mock.calls[0][0].data;
    expect(data).toEqual({ amount: 40, dueDate: d, note: 'n', status: 'PENDING' });
  });
  it('status becomes PAID when collected covers the new amount', async () => {
    tx.saleInstallment.findUnique.mockResolvedValue(inst({ paidAmount: 30 }));
    await run({ amount: 30, reason: 'r' });
    expect(tx.saleInstallment.update.mock.calls[0][0].data.status).toBe('PAID');
  });
  it('status becomes PARTIAL when some is collected', async () => {
    tx.saleInstallment.findUnique.mockResolvedValue(inst({ paidAmount: 10 }));
    await run({ amount: 40, reason: 'r' });
    expect(tx.saleInstallment.update.mock.calls[0][0].data.status).toBe('PARTIAL');
  });
  it('status becomes OVERDUE when moved to a past date with nothing collected', async () => {
    await run({ dueDate: past, reason: 'r' });
    expect(tx.saleInstallment.update.mock.calls[0][0].data.status).toBe('OVERDUE');
  });
  it('records an audit entry with before and after and the reason', async () => {
    await run({ note: 'z', reason: 'because' });
    const rec = (salesAuditService.record as jest.Mock).mock.calls[0];
    expect(rec[0]).toBe(tx);
    expect(rec[1]).toMatchObject({ sellerId: 'sel', action: 'INSTALLMENT_UPDATED', entityType: 'INSTALLMENT', entityId: 'i1', saleId: 's1', reason: 'because' });
    expect(rec[1].before).toMatchObject({ id: 'i1' });
  });
});

describe('remove', () => {
  it('404 unknown installment', async () => {
    P.saleInstallment.findUnique.mockResolvedValue(null);
    await expect(svc.remove('sel', 'i1', 'r')).rejects.toMatchObject({ code: 'INSTALLMENT_NOT_FOUND' });
  });
  it('404 when lock empty', async () => {
    tx.$queryRaw.mockResolvedValue([]);
    await expect(svc.remove('sel', 'i1', 'r')).rejects.toMatchObject({ code: 'INSTALLMENT_NOT_FOUND' });
  });
  it.each([
    ['sale missing', () => tx.saleRecord.findUnique.mockResolvedValue(null)],
    ['installment missing', () => tx.saleInstallment.findUnique.mockResolvedValue(null)],
    ['wrong sale', () => tx.saleInstallment.findUnique.mockResolvedValue(inst({ saleId: 'o' }))],
    ['wrong seller', () => tx.saleRecord.findUnique.mockResolvedValue({ ...sale, sellerId: 'x' })],
  ])('404 when %s', async (_n, setup: any) => {
    setup();
    await expect(svc.remove('sel', 'i1', 'r')).rejects.toMatchObject({ code: 'INSTALLMENT_NOT_FOUND' });
    expect(tx.saleInstallment.delete).not.toHaveBeenCalled();
  });
  it('refuses deleting an installment with payments', async () => {
    tx.saleInstallment.findUnique.mockResolvedValue(inst({ paidAmount: 1 }));
    await expect(svc.remove('sel', 'i1', 'r')).rejects.toMatchObject({ code: 'INSTALLMENT_HAS_PAYMENTS' });
    expect(tx.saleInstallment.delete).not.toHaveBeenCalled();
  });
  it('deletes and audits', async () => {
    await svc.remove('sel', 'i1', 'dup');
    expect(tx.saleInstallment.delete).toHaveBeenCalledWith({ where: { id: 'i1' } });
    expect((salesAuditService.record as jest.Mock).mock.calls[0][1]).toMatchObject({ action: 'INSTALLMENT_DELETED', reason: 'dup' });
  });
  it('audits before deleting', async () => {
    const order: string[] = [];
    (salesAuditService.record as jest.Mock).mockImplementation(async () => { order.push('audit'); });
    tx.saleInstallment.delete.mockImplementation(async () => { order.push('delete'); });
    await svc.remove('sel', 'i1', 'x');
    expect(order).toEqual(['audit', 'delete']);
  });
  it('null paid amount deletes fine', async () => {
    tx.saleInstallment.findUnique.mockResolvedValue(inst({ paidAmount: null }));
    await expect(svc.remove('sel', 'i1', 'x')).resolves.toBeUndefined();
  });
});

describe('pay: validation and edge branches', () => {
  it.each([0, -5, NaN, Infinity, -Infinity])('rejects amount %p', async (a) => {
    await expect(svc.pay('sel', 'i1', a as number)).rejects.toMatchObject({ code: 'INVALID_INSTALLMENT_PAYMENT' });
    expect(P.saleInstallment.findUnique).not.toHaveBeenCalled();
  });
  it('404 unknown installment', async () => {
    P.saleInstallment.findUnique.mockResolvedValue(null);
    await expect(svc.pay('sel', 'i1', 5)).rejects.toMatchObject({ code: 'INSTALLMENT_NOT_FOUND' });
  });
  it('404 when lock empty', async () => {
    tx.$queryRaw.mockResolvedValue([]);
    await expect(svc.pay('sel', 'i1', 5)).rejects.toMatchObject({ code: 'INSTALLMENT_NOT_FOUND' });
  });
  it.each([
    ['sale missing', () => tx.saleRecord.findUnique.mockResolvedValue(null)],
    ['installment missing', () => tx.saleInstallment.findUnique.mockResolvedValue(null)],
    ['wrong sale', () => tx.saleInstallment.findUnique.mockResolvedValue(inst({ saleId: 'o' }))],
    ['wrong seller', () => tx.saleRecord.findUnique.mockResolvedValue({ ...sale, sellerId: 'x' })],
  ])('404 when %s', async (_n, setup: any) => {
    setup();
    await expect(svc.pay('sel', 'i1', 5)).rejects.toMatchObject({ code: 'INSTALLMENT_NOT_FOUND' });
  });
  it('rejects paying an already settled installment', async () => {
    tx.saleInstallment.findUnique.mockResolvedValue(inst({ paidAmount: 50 }));
    await expect(svc.pay('sel', 'i1', 1)).rejects.toMatchObject({ code: 'PAYMENT_EXCEEDS_INSTALLMENT' });
  });
  it('rejects over the installment balance', async () => {
    await expect(svc.pay('sel', 'i1', 50.01)).rejects.toMatchObject({ code: 'PAYMENT_EXCEEDS_INSTALLMENT' });
  });
  it('rejects over the sale balance', async () => {
    tx.saleRecord.findUnique.mockResolvedValue({ ...sale, paidAmount: 90 });
    await expect(svc.pay('sel', 'i1', 20)).rejects.toMatchObject({ code: 'PAYMENT_EXCEEDS_DUE' });
  });
  it('replays a matching offline operation without writing', async () => {
    tx.salePayment.findUnique.mockResolvedValue({ saleId: 's1', amount: 10, method: 'OTHER', transferRef: null, note: 'INSTALLMENT:2' });
    const out = await svc.pay('sel', 'i1', 10, 'op1');
    expect(out).toMatchObject({ id: 'i1' });
    expect(tx.salePayment.create).not.toHaveBeenCalled();
  });
  it.each([
    ['other sale', { saleId: 'z' }],
    ['other amount', { amount: 11 }],
    ['other method', { method: 'CASH' }],
    ['other transferRef', { transferRef: 'abc' }],
    ['other note', { note: 'INSTALLMENT:9' }],
  ])('conflicts when offline operation differs: %s', async (_n, diff: any) => {
    tx.salePayment.findUnique.mockResolvedValue({ saleId: 's1', amount: 10, method: 'OTHER', transferRef: null, note: 'INSTALLMENT:2', ...diff });
    await expect(svc.pay('sel', 'i1', 10, 'op1')).rejects.toMatchObject({ code: 'PAYMENT_OPERATION_CONFLICT' });
  });
  it('trims transferRef and uses given method', async () => {
    await svc.pay('sel', 'i1', 10, undefined, 'BANK_TRANSFER' as any, '  ref1  ');
    expect(tx.salePayment.create.mock.calls[0][0].data).toMatchObject({ method: 'BANK_TRANSFER', transferRef: 'ref1' });
  });
  it('blank transferRef becomes null', async () => {
    await svc.pay('sel', 'i1', 10, undefined, 'OTHER', '   ');
    expect(tx.salePayment.create.mock.calls[0][0].data.transferRef).toBeNull();
  });
  it('full payment marks installment PAID with paidAt', async () => {
    await svc.pay('sel', 'i1', 50);
    const d = tx.saleInstallment.update.mock.calls[0][0].data;
    expect(d.status).toBe('PAID');
    expect(d.paidAt).toBeInstanceOf(Date);
  });
  it('settling the whole sale closes remaining installments', async () => {
    tx.saleRecord.findUnique.mockResolvedValue({ ...sale, totalPrice: 50, paidAmount: 0 });
    const out: any = await svc.pay('sel', 'i1', 50);
    expect(tx.saleInstallment.updateMany).toHaveBeenCalled();
    expect(out.status).toBe('PAID');
    expect(tx.saleRecord.update.mock.calls[0][0].data.paymentStatus).toBe('PAID');
  });
  it('overdue sale status when due date passed', async () => {
    tx.saleRecord.findUnique.mockResolvedValue({ ...sale, dueDate: past });
    await svc.pay('sel', 'i1', 10);
    expect(tx.saleRecord.update.mock.calls[0][0].data.paymentStatus).toBe('OVERDUE');
  });
  it('partial sale status when due date in future', async () => {
    tx.saleRecord.findUnique.mockResolvedValue({ ...sale, dueDate: future });
    await svc.pay('sel', 'i1', 10);
    expect(tx.saleRecord.update.mock.calls[0][0].data.paymentStatus).toBe('PARTIAL');
  });
  describe('customer aggregates', () => {
    const agg = { _sum: { totalPrice: 300, refundedAmount: 50, dueAmount: 70 }, _count: { _all: 3 }, _min: { soldAt: past }, _max: { soldAt: future } };
    beforeEach(() => tx.saleRecord.findUnique.mockResolvedValue({ ...sale, customerId: 'c1' }));
    it('refreshes totals under a customer lock', async () => {
      tx.$queryRaw.mockResolvedValueOnce([{ id: 's1' }]).mockResolvedValueOnce([{ id: 'c1' }]);
      tx.saleRecord.aggregate.mockResolvedValue(agg);
      await svc.pay('sel', 'i1', 10);
      expect(tx.customer.update).toHaveBeenCalledWith({
        where: { id: 'c1' },
        data: { totalSpent: 250, totalDue: 70, purchaseCount: 3, firstPurchaseAt: past, lastPurchaseAt: future },
      });
    });
    it('handles null sums as zero', async () => {
      tx.$queryRaw.mockResolvedValueOnce([{ id: 's1' }]).mockResolvedValueOnce([{ id: 'c1' }]);
      tx.saleRecord.aggregate.mockResolvedValue({ _sum: {}, _count: { _all: 0 }, _min: {}, _max: {} });
      await svc.pay('sel', 'i1', 10);
      expect(tx.customer.update.mock.calls[0][0].data).toMatchObject({ totalSpent: 0, totalDue: 0, purchaseCount: 0 });
    });
    it('skips the refresh when the customer row is not lockable', async () => {
      tx.$queryRaw.mockResolvedValueOnce([{ id: 's1' }]).mockResolvedValueOnce([]);
      await svc.pay('sel', 'i1', 10);
      expect(tx.customer.update).not.toHaveBeenCalled();
    });
  });
  describe('unique constraint race (P2002)', () => {
    const dup = Object.assign(new Error('dup'), { code: 'P2002' });
    beforeEach(() => { P.$transaction.mockRejectedValue(dup); });
    it('returns the installment on a matching replay', async () => {
      P.salePayment.findUnique.mockResolvedValue({ saleId: 's1', amount: 10, method: 'OTHER', transferRef: null, note: 'INSTALLMENT:2' });
      P.saleInstallment.findUnique.mockResolvedValue(inst());
      await expect(svc.pay('sel', 'i1', 10, 'op')).resolves.toMatchObject({ id: 'i1' });
    });
    it('conflicts on a differing replay', async () => {
      P.salePayment.findUnique.mockResolvedValue({ saleId: 's1', amount: 99, method: 'OTHER', transferRef: null, note: 'INSTALLMENT:2' });
      P.saleInstallment.findUnique.mockResolvedValue(inst());
      await expect(svc.pay('sel', 'i1', 10, 'op')).rejects.toMatchObject({ code: 'PAYMENT_OPERATION_CONFLICT' });
    });
    it('rethrows when no existing payment is found', async () => {
      P.salePayment.findUnique.mockResolvedValue(null);
      P.saleInstallment.findUnique.mockResolvedValue(inst());
      await expect(svc.pay('sel', 'i1', 10, 'op')).rejects.toBe(dup);
    });
    it('rethrows P2002 without an operation id', async () => {
      await expect(svc.pay('sel', 'i1', 10)).rejects.toBe(dup);
    });
  });
  it('rethrows non-P2002 errors', async () => {
    const e = new Error('db down');
    P.$transaction.mockRejectedValue(e);
    await expect(svc.pay('sel', 'i1', 10, 'op')).rejects.toBe(e);
  });
  it('rethrows null error values', async () => {
    P.$transaction.mockRejectedValue(null);
    await expect(svc.pay('sel', 'i1', 10, 'op')).rejects.toBeNull();
  });
});
