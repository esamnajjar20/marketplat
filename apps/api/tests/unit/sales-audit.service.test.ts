/**
 * sales-audit.service unit coverage (coverage batch 2).
 */
import { salesAuditService } from '../../src/modules/commerce/sales/sales-audit.service';
import { prisma } from '../../src/config/prisma';

jest.mock('../../src/config/prisma', () => ({
  prisma: {
    salesAuditEntry: {
      create: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
    },
    $transaction: jest.fn(),
  },
}));

const salesAuditEntry = prisma.salesAuditEntry as unknown as {
  create: jest.Mock;
  findMany: jest.Mock;
  count: jest.Mock;
};
const $transaction = prisma.$transaction as jest.Mock;

describe('salesAuditService.record', () => {
  beforeEach(() => jest.clearAllMocks());

  it('writes the audit row through the given transaction client', async () => {
    const txCreate = jest.fn().mockResolvedValue({ id: 'a1' });
    const tx = { salesAuditEntry: { create: txCreate } };
    await salesAuditService.record(tx as never, {
      sellerId: 's1',
      actorId: 'u1',
      action: 'SALE_UPDATED',
      entityType: 'SALE',
      entityId: 'sale-1',
    });
    const data = txCreate.mock.calls[0][0].data;
    expect(data).toMatchObject({
      sellerId: 's1',
      actorId: 'u1',
      action: 'SALE_UPDATED',
      entityType: 'SALE',
      entityId: 'sale-1',
      saleId: null,
      customerId: null,
      reason: null,
    });
    expect(salesAuditEntry.create).not.toHaveBeenCalled();
  });

  it('snapshots Decimals as numbers and Dates as ISO strings', async () => {
    const txCreate = jest.fn().mockResolvedValue({});
    const tx = { salesAuditEntry: { create: txCreate } };
    await salesAuditService.record(tx as never, {
      sellerId: 's1',
      actorId: 'u1',
      action: 'PAYMENT_UPDATED',
      entityType: 'PAYMENT',
      entityId: 'p1',
      before: { amount: { toFixed: () => '10.50', toString: () => '10.5' } },
      after: { when: new Date('2026-01-01T00:00:00Z') },
    });
    const data = txCreate.mock.calls[0][0].data;
    expect(data.before).toEqual({ amount: 10.5 });
    expect(data.after).toEqual({ when: '2026-01-01T00:00:00.000Z' });
  });

  it('stores JsonNull for missing before/after', async () => {
    const txCreate = jest.fn().mockResolvedValue({});
    const tx = { salesAuditEntry: { create: txCreate } };
    await salesAuditService.record(tx as never, {
      sellerId: 's1',
      actorId: 'u1',
      action: 'SALE_DELETED',
      entityType: 'SALE',
      entityId: 'sale-1',
    });
    const data = txCreate.mock.calls[0][0].data;
    // Prisma.JsonNull sentinel, not SQL NULL
    expect(data.before).toEqual(expect.objectContaining({}));
    expect(String(data.before)).not.toBe('null');
  });
});

describe('salesAuditService.list', () => {
  beforeEach(() => jest.clearAllMocks());

  it('filters by seller and optional sale/customer, newest first, paginated', async () => {
    salesAuditEntry.findMany.mockResolvedValue([{ id: 'a1' }]);
    salesAuditEntry.count.mockResolvedValue(1);
    $transaction.mockResolvedValue([[{ id: 'a1' }], 1]);

    const result = await salesAuditService.list('s1', { saleId: 'sale-9', page: 1, limit: 20 });
    expect(result.items).toEqual([{ id: 'a1' }]);
    expect(result.meta).toMatchObject({ total: 1, page: 1, limit: 20 });
    const where = salesAuditEntry.findMany.mock.calls[0][0].where;
    expect(where).toEqual({ sellerId: 's1', saleId: 'sale-9' });
    expect(salesAuditEntry.findMany.mock.calls[0][0].orderBy).toEqual([
      { createdAt: 'desc' },
      { id: 'desc' },
    ]);
  });

  it('omits unset filters from the where clause', async () => {
    salesAuditEntry.findMany.mockResolvedValue([]);
    salesAuditEntry.count.mockResolvedValue(0);
    $transaction.mockResolvedValue([[], 0]);
    await salesAuditService.list('s1', {});
    expect(salesAuditEntry.findMany.mock.calls[0][0].where).toEqual({ sellerId: 's1' });
  });
});
