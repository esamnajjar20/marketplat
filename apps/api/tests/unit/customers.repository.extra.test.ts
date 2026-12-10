const prismaMock: any = {
  customer: { findUnique: jest.fn(), findFirst: jest.fn(), create: jest.fn(), update: jest.fn(), findMany: jest.fn(), count: jest.fn() },
  $transaction: jest.fn(),
  $queryRaw: jest.fn(),
};
jest.mock('../../src/config/prisma', () => ({ prisma: prismaMock }));

import { customersRepository as repo } from '../../src/modules/commerce/customers/customers.repository';

beforeEach(() => {
  jest.resetAllMocks();
  prismaMock.$transaction.mockImplementation(async (ops: any[]) => Promise.all(ops));
  prismaMock.customer.findMany.mockResolvedValue([{ id: 'c' }]);
  prismaMock.customer.count.mockResolvedValue(0);
});

describe('simple lookups', () => {
  it('findById includes latest 100 sales', async () => {
    await repo.findById('c1');
    expect(prismaMock.customer.findUnique).toHaveBeenCalledWith({ where: { id: 'c1' }, include: { sales: { orderBy: { soldAt: 'desc' }, take: 100 } } });
  });
  it('findBySellerAndId scopes to the seller (no cross-seller reads)', async () => {
    await repo.findBySellerAndId('s1', 'c1');
    expect(prismaMock.customer.findFirst).toHaveBeenCalledWith({ where: { id: 'c1', sellerId: 's1' }, include: { sales: { orderBy: { soldAt: 'desc' }, take: 100 } } });
  });
  it('findByPhone scopes to the seller', async () => {
    await repo.findByPhone('s1', '059');
    expect(prismaMock.customer.findFirst).toHaveBeenCalledWith({ where: { sellerId: 's1', phone: '059' } });
  });
  it('create and update pass through', async () => {
    await repo.create({ name: 'n' } as any);
    expect(prismaMock.customer.create).toHaveBeenCalledWith({ data: { name: 'n' } });
    await repo.update('c1', { name: 'm' });
    expect(prismaMock.customer.update).toHaveBeenCalledWith({ where: { id: 'c1' }, data: { name: 'm' } });
  });
});

describe('search', () => {
  it('matches name (insensitive) or phone, scoped to seller, top 10 by recency', async () => {
    await repo.search('s1', 'ali');
    expect(prismaMock.customer.findMany).toHaveBeenCalledWith({
      where: { sellerId: 's1', OR: [{ name: { contains: 'ali', mode: 'insensitive' } }, { phone: { contains: 'ali' } }] },
      orderBy: [{ lastPurchaseAt: 'desc' }, { name: 'asc' }],
      take: 10,
    });
  });
});

describe('list', () => {
  const where = () => prismaMock.customer.findMany.mock.calls[0][0].where;
  it('scopes to the seller with no filters', async () => {
    await repo.list('s1', {});
    expect(where()).toEqual({ sellerId: 's1' });
    expect(prismaMock.customer.count).toHaveBeenCalledWith({ where: { sellerId: 's1' } });
  });
  it('dueOnly filters debtors', async () => {
    await repo.list('s1', { dueOnly: true });
    expect(where()).toEqual({ sellerId: 's1', totalDue: { gt: 0 } });
  });
  it('q adds name/phone OR', async () => {
    await repo.list('s1', { q: 'x' });
    expect(where().OR).toEqual([{ name: { contains: 'x', mode: 'insensitive' } }, { phone: { contains: 'x' } }]);
  });
  it('dueOnly and q combine', async () => {
    await repo.list('s1', { q: 'x', dueOnly: true });
    expect(where()).toMatchObject({ sellerId: 's1', totalDue: { gt: 0 }, OR: expect.any(Array) });
  });
  it('empty q and dueOnly=false add nothing', async () => {
    await repo.list('s1', { q: '', dueOnly: false });
    expect(where()).toEqual({ sellerId: 's1' });
  });
  it('orders by recent purchase then name and applies skip/take', async () => {
    await repo.list('s1', { page: 3, limit: 10 });
    const args = prismaMock.customer.findMany.mock.calls[0][0];
    expect(args.orderBy).toEqual([{ lastPurchaseAt: 'desc' }, { name: 'asc' }, { id: 'asc' }]);
    expect(args.skip).toBe(20);
    expect(args.take).toBe(10);
  });
  it.each([
    [0, 1, 10, 0, false, false],
    [25, 1, 10, 3, true, false],
    [25, 3, 10, 3, false, true],
    [25, 2, 10, 3, true, true],
    [20, 2, 10, 2, false, true],
  ])('meta for total=%i page=%i limit=%i', async (total, page, limit, pages, next, prev) => {
    prismaMock.customer.count.mockResolvedValue(total);
    const r = await repo.list('s1', { page, limit });
    expect(r.meta).toEqual({ total, page, limit, totalPages: pages, hasNextPage: next, hasPrevPage: prev });
    expect(r.items).toEqual([{ id: 'c' }]);
  });
});

describe('summary', () => {
  it('converts bigint counts and numeric sums to numbers', async () => {
    prismaMock.$queryRaw.mockResolvedValue([{ totalCustomers: 10n, vipCustomers: 2n, debtors: 3n, inactiveCustomers: 4n, totalSpent: '1500.5', averageCustomerSpend: 150.05 }]);
    await expect(repo.summary('s1')).resolves.toEqual({ totalCustomers: 10, vipCustomers: 2, debtors: 3, inactiveCustomers: 4, totalSpent: 1500.5, averageCustomerSpend: 150.05 });
  });
  it('zeros when there are no rows', async () => {
    prismaMock.$queryRaw.mockResolvedValue([]);
    await expect(repo.summary('s1')).resolves.toEqual({ totalCustomers: 0, vipCustomers: 0, debtors: 0, inactiveCustomers: 0, totalSpent: 0, averageCustomerSpend: 0 });
  });
  it('zeros when values are null', async () => {
    prismaMock.$queryRaw.mockResolvedValue([{ totalCustomers: null, vipCustomers: null, debtors: null, inactiveCustomers: null, totalSpent: null, averageCustomerSpend: null }]);
    const r = await repo.summary('s1');
    expect(Object.values(r).every(x => x === 0)).toBe(true);
  });
  it('queries with the seller id and a 60-day inactivity cutoff', async () => {
    prismaMock.$queryRaw.mockResolvedValue([]);
    const before = Date.now();
    await repo.summary('seller-9');
    const call = prismaMock.$queryRaw.mock.calls[0];
    const values = call.slice(1);
    expect(values).toContain('seller-9');
    const cutoff = values.find((x: any) => x instanceof Date) as Date;
    const days = (before - cutoff.getTime()) / 86_400_000;
    expect(days).toBeGreaterThan(59.99);
    expect(days).toBeLessThan(60.1);
    expect(call[0].join('?')).toContain('"sales_customers"');
  });
});
