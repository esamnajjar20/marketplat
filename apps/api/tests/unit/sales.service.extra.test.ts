import { salesService as svc } from '../../src/modules/commerce/sales/sales.service';
import { salesRepository } from '../../src/modules/commerce/sales/sales.repository';
import { requireStoreAccess } from '../../src/modules/commerce/stores/store-members.service';
import { userCache } from '../../src/shared/cache/userCache';
import { prisma } from '../../src/config/prisma';

jest.mock('../../src/modules/commerce/sales/sales.repository');
jest.mock('../../src/modules/commerce/sales/invoices.service');
jest.mock('../../src/modules/commerce/stores/store-members.service');
jest.mock('../../src/shared/cache/userCache', () => ({ userCache: { invalidate: jest.fn() } }));
jest.mock('../../src/config/prisma', () => ({
  prisma: {
    saleRecord: { findFirst: jest.fn(), findMany: jest.fn(), count: jest.fn() },
    product: { findUnique: jest.fn(), findMany: jest.fn(), update: jest.fn(), count: jest.fn() },
    ad: { findUnique: jest.fn() },
    serviceListing: { findUnique: jest.fn() },
    serviceRequest: { findUnique: jest.fn() },
    user: { findUnique: jest.fn(), update: jest.fn() },
    storeDetails: { findFirst: jest.fn() },
    $transaction: jest.fn(),
    $queryRaw: jest.fn(),
  },
}));
const P: any = prisma;
const R: any = salesRepository;
const access: any = requireStoreAccess;
const STOP = new Error('STOP');

beforeEach(() => {
  jest.resetAllMocks();
  access.mockImplementation(async (_u: string, id: string) => ({ store: { id: `canon-${id}` } }));
  P.$transaction.mockRejectedValue(STOP);
});

const free = (o: any = {}) => ({ entityType: 'FREE', entityTitle: 't', quantity: 1, unitPrice: 5, buyerName: 'b', paidAmount: 5, currency: 'ILS', ...o });

describe('cost settings', () => {
  it.each([[{ salesCostTrackingEnabled: false }, false], [{ salesCostTrackingEnabled: true }, true], [null, true], [{}, true]])(
    'getCostSettings %j -> %p', async (row, expected) => {
      P.user.findUnique.mockResolvedValue(row);
      expect(await svc.getCostSettings('u')).toEqual({ enabled: expected });
    });
  it.each([true, false])('updateCostSettings(%p) writes, invalidates the cache and returns', async (enabled) => {
    P.user.update.mockResolvedValue({ salesCostTrackingEnabled: enabled });
    expect(await svc.updateCostSettings('u', { enabled } as any)).toEqual({ enabled });
    expect(P.user.update.mock.calls[0][0].data).toEqual({ salesCostTrackingEnabled: enabled });
    expect(userCache.invalidate).toHaveBeenCalledWith('u');
  });
});

describe('listCostProducts', () => {
  beforeEach(() => { P.product.findMany.mockResolvedValue([{ id: 'p' }]); P.product.count.mockResolvedValue(120); });
  it('defaults page 1 / limit 50 and scopes to the seller, hiding deleted', async () => {
    const out: any = await svc.listCostProducts('u');
    const w = P.product.findMany.mock.calls[0][0];
    expect(w.where).toEqual({ status: { not: 'DELETED' }, store: { sellerProfile: { userId: 'u' } } });
    expect(w.skip).toBe(0); expect(w.take).toBe(50);
    expect(out.items).toEqual([{ id: 'p' }]);
    expect(out.pagination).toBeDefined();
  });
  it('pages', async () => {
    await svc.listCostProducts('u', { page: 3, limit: 10 });
    const w = P.product.findMany.mock.calls[0][0];
    expect(w.skip).toBe(20); expect(w.take).toBe(10);
  });
  it('adds a trimmed case-insensitive search over name and store name', async () => {
    await svc.listCostProducts('u', { q: '  shoe  ' });
    const or = P.product.findMany.mock.calls[0][0].where.OR;
    expect(or).toEqual([
      { name: { contains: 'shoe', mode: 'insensitive' } },
      { store: { name: { contains: 'shoe', mode: 'insensitive' } } },
    ]);
  });
  it.each(['', '   '])('ignores blank search %p', async (q) => {
    await svc.listCostProducts('u', { q });
    expect(P.product.findMany.mock.calls[0][0].where.OR).toBeUndefined();
  });
  it('counts with the same where', async () => {
    await svc.listCostProducts('u', { q: 'a' });
    expect(P.product.count.mock.calls[0][0].where).toEqual(P.product.findMany.mock.calls[0][0].where);
  });
});

describe('updateProductCost', () => {
  it('404 for unknown product', async () => {
    P.product.findUnique.mockResolvedValue(null);
    await expect(svc.updateProductCost('u', 'p', { costPrice: 1 } as any)).rejects.toMatchObject({ code: 'PRODUCT_NOT_FOUND' });
  });
  it('403 when the store is not the seller\'s', async () => {
    P.product.findUnique.mockResolvedValue({ id: 'p', storeId: 's' });
    P.storeDetails.findFirst.mockResolvedValue(null);
    await expect(svc.updateProductCost('u', 'p', { costPrice: 1 } as any)).rejects.toMatchObject({ code: 'NOT_YOUR_PRODUCT' });
    expect(P.product.update).not.toHaveBeenCalled();
  });
  it('updates cost price for the owner', async () => {
    P.product.findUnique.mockResolvedValue({ id: 'p', storeId: 's' });
    P.storeDetails.findFirst.mockResolvedValue({ id: 's' });
    P.product.update.mockResolvedValue({ id: 'p', costPrice: 7 });
    await expect(svc.updateProductCost('u', 'p', { costPrice: 7 } as any)).resolves.toEqual({ id: 'p', costPrice: 7 });
    expect(P.storeDetails.findFirst.mock.calls[0][0].where).toEqual({ id: 's', sellerProfile: { userId: 'u' } });
    expect(P.product.update.mock.calls[0][0].data).toEqual({ costPrice: 7 });
  });
  it('allows clearing the cost price', async () => {
    P.product.findUnique.mockResolvedValue({ id: 'p', storeId: 's' });
    P.storeDetails.findFirst.mockResolvedValue({ id: 's' });
    P.product.update.mockResolvedValue({});
    await svc.updateProductCost('u', 'p', { costPrice: null } as any);
    expect(P.product.update.mock.calls[0][0].data).toEqual({ costPrice: null });
  });
});

describe('create: entity ownership', () => {
  it('FREE sale with storeId authorizes the store', async () => {
    await expect(svc.create('u', free({ storeId: 's1' }) as any)).rejects.toBe(STOP);
    expect(access).toHaveBeenCalledWith('u', 's1', 'manageProducts');
  });
  it('FREE sale without storeId does not hit the access gate', async () => {
    await expect(svc.create('u', free() as any)).rejects.toBe(STOP);
    expect(access).not.toHaveBeenCalled();
  });
  it('FREE sale propagates an access denial', async () => {
    const denied = new Error('denied');
    access.mockRejectedValue(denied);
    await expect(svc.create('u', free({ storeId: 's1' }) as any)).rejects.toBe(denied);
  });
  it.each(['PRODUCT', 'AD', 'SERVICE'])('%s requires entityId', async (entityType) => {
    await expect(svc.create('u', free({ entityType }) as any)).rejects.toMatchObject({ code: 'SALE_ENTITY_ID_REQUIRED' });
  });

  describe('PRODUCT', () => {
    const prod = (o: any = {}) => ({ id: 'p', name: 'n', images: ['i.png'], price: 5, wholesalePrice: null, costPrice: 3, storeId: 's', status: 'ACTIVE', ...o });
    it('404 when missing', async () => {
      P.product.findUnique.mockResolvedValue(null);
      await expect(svc.create('u', free({ entityType: 'PRODUCT', entityId: 'p' }) as any)).rejects.toMatchObject({ code: 'PRODUCT_NOT_FOUND' });
    });
    it('404 when deleted', async () => {
      P.product.findUnique.mockResolvedValue(prod({ status: 'DELETED' }));
      await expect(svc.create('u', free({ entityType: 'PRODUCT', entityId: 'p' }) as any)).rejects.toMatchObject({ code: 'PRODUCT_NOT_FOUND' });
    });
    it('rejects a mismatching storeId', async () => {
      P.product.findUnique.mockResolvedValue(prod());
      await expect(svc.create('u', free({ entityType: 'PRODUCT', entityId: 'p', storeId: 'other' }) as any)).rejects.toMatchObject({ code: 'STORE_PRODUCT_MISMATCH' });
    });
    it('authorizes the product store before reporting a mismatch', async () => {
      P.product.findUnique.mockResolvedValue(prod());
      access.mockRejectedValue(new Error('forbidden'));
      await expect(svc.create('u', free({ entityType: 'PRODUCT', entityId: 'p', storeId: 'other' }) as any)).rejects.toThrow('forbidden');
    });
    it.each([
      ['matching storeId', { storeId: 's' }],
      ['no storeId', {}],
      ['custom cost', { costPrice: 1 }],
      ['custom image', { entityImageUrl: 'x.png' }],
    ])('accepts %s', async (_n, extra: any) => {
      P.product.findUnique.mockResolvedValue(prod());
      await expect(svc.create('u', free({ entityType: 'PRODUCT', entityId: 'p', ...extra }) as any)).rejects.toBe(STOP);
      expect(access).toHaveBeenCalledWith('u', 's', 'manageProducts');
    });
    it('handles null cost and no images', async () => {
      P.product.findUnique.mockResolvedValue(prod({ costPrice: null, images: [] }));
      await expect(svc.create('u', free({ entityType: 'PRODUCT', entityId: 'p' }) as any)).rejects.toBe(STOP);
    });
  });

  describe('AD', () => {
    const ad = (o: any = {}) => ({ id: 'a', userId: 'u', storeId: 's', title: 't', images: ['a.png'], status: 'ACTIVE', ...o });
    const input = (o: any = {}) => free({ entityType: 'AD', entityId: 'a', ...o }) as any;
    it('404 missing', async () => {
      P.ad.findUnique.mockResolvedValue(null);
      await expect(svc.create('u', input())).rejects.toMatchObject({ code: 'AD_NOT_FOUND' });
    });
    it('403 foreign ad', async () => {
      P.ad.findUnique.mockResolvedValue(ad({ userId: 'x' }));
      await expect(svc.create('u', input())).rejects.toMatchObject({ code: 'NOT_YOUR_AD' });
    });
    it('rejects storeId mismatch', async () => {
      P.ad.findUnique.mockResolvedValue(ad());
      await expect(svc.create('u', input({ storeId: 'zzz' }))).rejects.toMatchObject({ code: 'STORE_AD_MISMATCH' });
    });
    it('checks manageAds for ads inside a store', async () => {
      P.ad.findUnique.mockResolvedValue(ad());
      await expect(svc.create('u', input())).rejects.toBe(STOP);
      expect(access).toHaveBeenCalledWith('u', 's', 'manageAds');
    });
    it('skips store checks for a personal ad', async () => {
      P.ad.findUnique.mockResolvedValue(ad({ storeId: null, images: [] }));
      await expect(svc.create('u', input({ costPrice: 2, entityImageUrl: 'x' }))).rejects.toBe(STOP);
      expect(access).not.toHaveBeenCalled();
    });
  });

  describe('SERVICE', () => {
    const listing = (o: any = {}) => ({ id: 'l', images: ['l.png'], provider: { sellerProfile: { userId: 'u' } }, ...o });
    const input = (o: any = {}) => free({ entityType: 'SERVICE', entityId: 'l', ...o }) as any;
    it('404 missing', async () => {
      P.serviceListing.findUnique.mockResolvedValue(null);
      await expect(svc.create('u', input())).rejects.toMatchObject({ code: 'SERVICE_NOT_FOUND' });
    });
    it('403 foreign', async () => {
      P.serviceListing.findUnique.mockResolvedValue(listing({ provider: { sellerProfile: { userId: 'x' } } }));
      await expect(svc.create('u', input())).rejects.toMatchObject({ code: 'NOT_YOUR_SERVICE' });
    });
    it.each([[null], [{ listingId: 'other' }]])('rejects request mismatch %j', async (reqRow) => {
      P.serviceListing.findUnique.mockResolvedValue(listing());
      P.serviceRequest.findUnique.mockResolvedValue(reqRow);
      await expect(svc.create('u', input({ serviceRequestId: 'r' }))).rejects.toMatchObject({ code: 'SERVICE_REQUEST_MISMATCH' });
    });
    it('accepts a matching request and store', async () => {
      P.serviceListing.findUnique.mockResolvedValue(listing());
      P.serviceRequest.findUnique.mockResolvedValue({ listingId: 'l' });
      await expect(svc.create('u', input({ serviceRequestId: 'r', storeId: 's1' }))).rejects.toBe(STOP);
      expect(access).toHaveBeenCalledWith('u', 's1', 'manageProducts');
    });
    it('accepts a bare service sale', async () => {
      P.serviceListing.findUnique.mockResolvedValue(listing({ images: [] }));
      await expect(svc.create('u', input({ costPrice: 1, entityImageUrl: 'q' }))).rejects.toBe(STOP);
      expect(access).not.toHaveBeenCalled();
    });
  });
});

describe('create: offline replay and POS cart rules', () => {
  it('replays the stored sale for a repeated operation id', async () => {
    P.saleRecord.findFirst.mockResolvedValue({ id: 'old' });
    R.findById.mockResolvedValue({ id: 'old', quantity: 1, unitPrice: 5 });
    await expect(svc.create('u', free() as any, 'op')).resolves.toMatchObject({ id: 'old' });
  });
  it('conflicts when the payload differs (quantity)', async () => {
    P.saleRecord.findFirst.mockResolvedValue({ id: 'old' });
    R.findById.mockResolvedValue({ id: 'old', quantity: 2, unitPrice: 5 });
    await expect(svc.create('u', free() as any, 'op')).rejects.toMatchObject({ code: 'SALE_OPERATION_CONFLICT' });
  });
  it('conflicts when the payload differs (unit price)', async () => {
    P.saleRecord.findFirst.mockResolvedValue({ id: 'old' });
    R.findById.mockResolvedValue({ id: 'old', quantity: 1, unitPrice: 9 });
    await expect(svc.create('u', free() as any, 'op')).rejects.toMatchObject({ code: 'SALE_OPERATION_CONFLICT' });
  });
  it('does not conflict for multi-line payloads', async () => {
    P.saleRecord.findFirst.mockResolvedValue({ id: 'old' });
    R.findById.mockResolvedValue({ id: 'old', quantity: 9, unitPrice: 9 });
    await expect(svc.create('u', free({ manualItems: [{ title: 'a', quantity: 1, unitPrice: 1 }] }) as any, 'op')).resolves.toMatchObject({ id: 'old' });
    await expect(svc.create('u', free({ items: [{ productId: 'p', quantity: 1, unitPrice: 1 }] }) as any, 'op')).resolves.toMatchObject({ id: 'old' });
  });
  it('returns null replay when the stored sale vanished', async () => {
    P.saleRecord.findFirst.mockResolvedValue({ id: 'old' });
    R.findById.mockResolvedValue(null);
    await expect(svc.create('u', free() as any, 'op')).resolves.toBeNull();
  });
  it('rejects duplicate products in a POS cart', async () => {
    await expect(svc.create('u', free({ items: [{ productId: 'p', quantity: 1, unitPrice: 1 }, { productId: 'p', quantity: 2, unitPrice: 1 }] }) as any)).rejects.toMatchObject({ code: 'DUPLICATE_POS_PRODUCT' });
    expect(P.product.findMany).not.toHaveBeenCalled();
  });
  it.each([[[]], [[{ id: 'p1', status: 'DELETED', storeId: 's', images: [], name: 'n' }]]])('404 for unknown or deleted POS product %#', async (rows) => {
    P.product.findMany.mockResolvedValue(rows);
    await expect(svc.create('u', free({ items: [{ productId: 'p1', quantity: 1, unitPrice: 1 }] }) as any)).rejects.toMatchObject({ code: 'PRODUCT_NOT_FOUND' });
  });
  it('rejects a multi-store cart after authorizing the second store', async () => {
    P.product.findMany.mockResolvedValue([
      { id: 'a', name: 'A', images: [], storeId: 's1', status: 'ACTIVE', costPrice: null },
      { id: 'b', name: 'B', images: [], storeId: 's2', status: 'ACTIVE', costPrice: null },
    ]);
    await expect(svc.create('u', free({ items: [{ productId: 'a', quantity: 1, unitPrice: 1 }, { productId: 'b', quantity: 1, unitPrice: 1 }] }) as any)).rejects.toMatchObject({ code: 'POS_MULTI_STORE_NOT_SUPPORTED' });
    expect(access).toHaveBeenCalledWith('u', 's2', 'manageProducts');
  });
  it('authorizes a valid single-store cart once', async () => {
    P.product.findMany.mockResolvedValue([
      { id: 'a', name: 'A', images: ['x'], storeId: 's1', status: 'ACTIVE', costPrice: 2 },
      { id: 'b', name: 'B', images: [], storeId: 's1', status: 'ACTIVE', costPrice: null },
    ]);
    await expect(svc.create('u', free({ items: [{ productId: 'a', quantity: 2, unitPrice: 10.005, discount: 1 }, { productId: 'b', quantity: 1, unitPrice: 4 }] }) as any)).rejects.toBe(STOP);
    expect(access).toHaveBeenCalledTimes(1);
  });
  it('coupons are rejected for non-POS sales', async () => {
    await expect(svc.create('u', free({ couponCode: 'X' }) as any)).rejects.toMatchObject({ code: 'COUPON_POS_ONLY' });
  });
});

describe('getById', () => {
  it('404 when missing', async () => {
    R.findById.mockResolvedValue(null);
    await expect(svc.getById('u', 's')).rejects.toMatchObject({ code: 'SALE_NOT_FOUND' });
  });
  it('404 for another seller', async () => {
    R.findById.mockResolvedValue({ id: 's', sellerId: 'x' });
    await expect(svc.getById('u', 's')).rejects.toMatchObject({ code: 'SALE_NOT_FOUND' });
  });
  it('returns own sale', async () => {
    R.findById.mockResolvedValue({ id: 's', sellerId: 'u' });
    await expect(svc.getById('u', 's')).resolves.toMatchObject({ id: 's' });
  });
});

describe('summary / compare / chart / top', () => {
  const sum = (rev: number) => ({ totalRevenue: rev });
  it.each([['day', 1], ['week', 7]] as const)('summary(%s) spans about %i day(s)', async (period, days) => {
    R.summary.mockResolvedValue(sum(1));
    await svc.summary('u', period);
    const [, start, end] = R.summary.mock.calls[0];
    const diff = (end.getTime() - start.getTime()) / 86400000;
    expect(Math.round(diff)).toBe(days);
  });
  it.each(['month', 'year'] as const)('summary(%s) starts earlier than now', async (period) => {
    R.summary.mockResolvedValue(sum(1));
    await svc.summary('u', period);
    const [, start, end] = R.summary.mock.calls[0];
    expect(start.getTime()).toBeLessThan(end.getTime());
    expect((end.getTime() - start.getTime()) / 86400000).toBeGreaterThanOrEqual(period === 'month' ? 28 : 365);
  });
  it.each([
    [100, 50, 100], [50, 100, -50], [0, 0, 0], [10, 0, null], [0, 10, -100], [33.333, 100, -66.67],
  ])('compare current=%p previous=%p -> %p%%', async (cur, prev, pct) => {
    R.summary.mockResolvedValueOnce(sum(cur)).mockResolvedValueOnce(sum(prev));
    const out: any = await svc.compare('u', 'month');
    expect(out.revenueChangePercentage).toBe(pct);
    expect(out.period).toBe('month');
  });
  it('compare asks for contiguous windows', async () => {
    R.summary.mockResolvedValue(sum(1));
    await svc.compare('u', 'week');
    const [, curStart, end] = R.summary.mock.calls[0];
    const [, prevStart, prevEnd] = R.summary.mock.calls[1];
    expect(prevEnd).toEqual(curStart);
    expect(curStart.getTime() - prevStart.getTime()).toBeCloseTo(end.getTime() - curStart.getTime(), -2);
  });
  const d = (s: string) => new Date(s);
  it('chart formats day, month, year buckets and rounds money', async () => {
    R.chart.mockResolvedValue([{ date: d('2026-03-05T00:00:00Z'), revenue: '10.005', paid: 5.555, due: '1', count: '3' }]);
    expect(await svc.chart('u', d('2026-01-01'), d('2026-04-01'))).toEqual([{ date: '2026-03-05', revenue: 10.01, paid: 5.56, due: 1, count: 3 }]);
    expect(R.chart).toHaveBeenCalledWith('u', expect.any(Date), expect.any(Date), 'day');
    const out1 = await svc.chart('u', d('2026-01-01'), d('2026-04-01'), 'month');
    expect(out1[0].date).toBe('2026-03');
    const out2 = await svc.chart('u', d('2026-01-01'), d('2026-04-01'), 'year');
    expect(out2[0].date).toBe('2026');
    const out3 = await svc.chart('u', d('2026-01-01'), d('2026-04-01'), 'week');
    expect(out3[0].date).toBe('2026-03-05');
  });
  it('chart keeps only the latest 30 buckets', async () => {
    R.chart.mockResolvedValue(Array.from({ length: 45 }, (_v, i) => ({ date: new Date(Date.UTC(2026, 0, i + 1)), revenue: i, paid: 0, due: 0, count: 1 })));
    const out = await svc.chart('u', d('2026-01-01'), d('2026-03-01'));
    expect(out).toHaveLength(30);
    expect(out[0].revenue).toBe(15);
    expect(out[29].revenue).toBe(44);
  });
  it('chart of nothing is empty', async () => {
    R.chart.mockResolvedValue([]);
    expect(await svc.chart('u', d('2026-01-01'), d('2026-02-01'))).toEqual([]);
  });
  it('top fetches products and customers with the limit', async () => {
    R.topProducts.mockResolvedValue(['p']); R.topCustomers.mockResolvedValue(['c']);
    expect(await svc.top('u', 3)).toEqual([['p'], ['c']]);
    expect(R.topProducts).toHaveBeenCalledWith('u', 3);
    expect(R.topCustomers).toHaveBeenCalledWith('u', 3);
  });
});

describe('dashboard', () => {
  it('assembles summary, comparison, debt, tops and low stock', async () => {
    R.summary.mockResolvedValueOnce({ totalRevenue: 200 }).mockResolvedValueOnce({ totalRevenue: 100 });
    P.$queryRaw.mockResolvedValue([{ totalDue: 5, overdueDue: 1, dueToday: 0, debtorCount: 2n }]);
    R.topProducts.mockResolvedValue(['tp']); R.topCustomers.mockResolvedValue(['tc']);
    P.product.findMany.mockResolvedValue([{ id: 'low' }]);
    const out: any = await svc.dashboard('u');
    expect(out.compare.revenueChangePercentage).toBe(100);
    expect(out.debt).toEqual({ totalDue: 5, overdueDue: 1, dueToday: 0, debtorCount: 2 });
    expect(out.topProducts).toEqual(['tp']);
    expect(out.topCustomers).toEqual(['tc']);
    expect(out.lowStock).toEqual([{ id: 'low' }]);
    const w = P.product.findMany.mock.calls[0][0];
    expect(w.where.stockQuantity).toEqual({ lte: 5 });
    expect(w.take).toBe(10);
  });
});

describe('debts', () => {
  it('debtSummary rounds and coerces', async () => {
    P.$queryRaw.mockResolvedValue([{ totalDue: '10.005', overdueDue: '2.5', dueToday: null, debtorCount: 3n }]);
    expect(await svc.debtSummary('u')).toEqual({ totalDue: 10.01, overdueDue: 2.5, dueToday: 0, debtorCount: 3 });
  });
  it('debtSummary with no row is zeros', async () => {
    P.$queryRaw.mockResolvedValue([]);
    expect(await svc.debtSummary('u')).toEqual({ totalDue: 0, overdueDue: 0, dueToday: 0, debtorCount: 0 });
  });
  it('debts delegates with defaults', async () => {
    R.debts.mockResolvedValue('d');
    expect(await svc.debts('u')).toBe('d');
    expect(R.debts).toHaveBeenCalledWith('u', 1, 20);
    await svc.debts('u', 4, 7);
    expect(R.debts).toHaveBeenLastCalledWith('u', 4, 7);
  });
  it('debtOverview returns both parts', async () => {
    P.$queryRaw.mockResolvedValue([{ totalDue: 1, overdueDue: 0, dueToday: 0, debtorCount: 1 }]);
    R.debts.mockResolvedValue({ items: [] });
    const out: any = await svc.debtOverview('u');
    expect(out.failures).toEqual({ summary: false, debts: false });
    expect(out.debts).toEqual({ items: [] });
    expect(out.summary.totalDue).toBe(1);
  });
  it('debtOverview tolerates a failing summary', async () => {
    P.$queryRaw.mockRejectedValue(new Error('x'));
    R.debts.mockResolvedValue({ items: [] });
    const out: any = await svc.debtOverview('u', 2, 5);
    expect(out.summary).toBeNull();
    expect(out.failures).toEqual({ summary: true, debts: false });
    expect(R.debts).toHaveBeenCalledWith('u', 2, 5);
  });
  it('debtOverview tolerates failing debts', async () => {
    P.$queryRaw.mockResolvedValue([{ totalDue: 1 }]);
    R.debts.mockRejectedValue(new Error('y'));
    const out: any = await svc.debtOverview('u');
    expect(out.debts).toBeNull();
    expect(out.failures).toEqual({ summary: false, debts: true });
  });
});

describe('reports', () => {
  const sale = (o: any = {}) => ({
    id: 's1', invoiceNumber: 'INV1', soldAt: new Date('2026-01-01'), buyerName: 'b', buyerPhone: '1', entityTitle: 'T',
    totalPrice: 100, refundedAmount: 20, paidAmount: 50, dueAmount: 30, paymentStatus: 'PARTIAL', currency: 'ILS',
    store: { name: 'Shop' },
    items: [
      { title: 'a', quantity: 3, returnedQuantity: 1, unitPrice: 10, lineTotal: 30, costPrice: 4 },
      { title: 'b', quantity: 1, returnedQuantity: 5, unitPrice: 10, lineTotal: 10, costPrice: 100 },
      { title: 'c', quantity: 2, returnedQuantity: 0, unitPrice: 10, lineTotal: 20, costPrice: null },
    ],
    ...o,
  });
  const q = (o: any = {}) => ({ page: 2, limit: 10, ...o });
  it('maps rows: cost ignores nulls and over-returned lines, profit = revenue - cost', async () => {
    P.saleRecord.findMany.mockResolvedValue([sale()]);
    R.reportTotals.mockResolvedValue({ count: 25, revenue: 1 });
    const out: any = await svc.report('u', q() as any);
    expect(out.rows[0]).toMatchObject({ id: 's1', storeName: 'Shop', quantity: 4, revenue: 80, cost: 8, profit: 72, paid: 50, due: 30, refunded: 20, status: 'PARTIAL', title: 'T' });
    expect(out.count).toBe(1); expect(out.totalCount).toBe(25);
    expect(out.hasMore).toBe(true);
    expect(out.totals).toEqual({ revenue: 1 });
    expect(out.page).toBe(2); expect(out.limit).toBe(10);
  });
  it('hasMore is false on the last page', async () => {
    P.saleRecord.findMany.mockResolvedValue([]);
    R.reportTotals.mockResolvedValue({ count: 20 });
    expect((await svc.report('u', q() as any) as any).hasMore).toBe(false);
  });
  it('paginates with skip/take', async () => {
    P.saleRecord.findMany.mockResolvedValue([]);
    R.reportTotals.mockResolvedValue({ count: 0 });
    await svc.report('u', q({ page: 3, limit: 5 }) as any);
    const a = P.saleRecord.findMany.mock.calls[0][0];
    expect(a.skip).toBe(10); expect(a.take).toBe(5);
  });
  it('storeName is null without a store', async () => {
    P.saleRecord.findMany.mockResolvedValue([sale({ store: null })]);
    R.reportTotals.mockResolvedValue({ count: 1 });
    expect((await svc.report('u', q() as any) as any).rows[0].storeName).toBeNull();
  });
  it.each([
    [{}, { sellerId: 'u' }],
    [{ storeId: 's' }, { sellerId: 'u', storeId: 's' }],
    [{ status: 'PAID' }, { sellerId: 'u', paymentStatus: 'PAID' }],
    [{ from: new Date(1) }, { sellerId: 'u', soldAt: { gte: new Date(1) } }],
    [{ to: new Date(2) }, { sellerId: 'u', soldAt: { lte: new Date(2) } }],
    [{ from: new Date(1), to: new Date(2), storeId: 's', status: 'UNPAID' }, { sellerId: 'u', storeId: 's', paymentStatus: 'UNPAID', soldAt: { gte: new Date(1), lte: new Date(2) } }],
  ])('where for %j', async (extra, where) => {
    P.saleRecord.count.mockResolvedValue(3);
    expect(await svc.reportExportCount('u', q(extra) as any)).toBe(3);
    expect(P.saleRecord.count).toHaveBeenCalledWith({ where });
  });
  it('reportExportRows pages and maps', async () => {
    P.saleRecord.findMany.mockResolvedValue([sale()]);
    const rows: any = await svc.reportExportRows('u', q({ page: 1, limit: 500 }) as any);
    expect(rows).toHaveLength(1);
    expect(rows[0].profit).toBe(72);
    const a = P.saleRecord.findMany.mock.calls[0][0];
    expect(a.skip).toBe(0); expect(a.take).toBe(500);
  });
});
