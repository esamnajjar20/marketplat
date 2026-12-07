import { requestsRepository as R, requestOffersRepository as O } from '../../src/modules/classifieds/requests/requests.repository';
import { prisma } from '../../src/config/prisma';
import { Prisma } from '@prisma/client';

jest.mock('../../src/config/prisma', () => {
  const m = () => new Proxy({}, { get: (t: any, k: any) => (t[k] ??= jest.fn()) });
  return { prisma: { request: m(), requestOffer: m(), user: m() } };
});

const P: any = prisma;
const tx = (): any => ({
  request: { create: jest.fn(), updateMany: jest.fn() },
  requestOffer: { updateMany: jest.fn() },
});

beforeEach(() => {
  jest.clearAllMocks();
  for (const t of [P.request, P.requestOffer, P.user]) Object.values(t).forEach((f: any) => f.mockReset());
  P.request.findMany.mockResolvedValue([]); P.request.count.mockResolvedValue(0);
  P.requestOffer.findMany.mockResolvedValue([]); P.requestOffer.count.mockResolvedValue(0);
});

describe('create', () => {
  const base = { type: 'PRODUCT' as const, categoryId: 'c', title: 't', description: 'd' };
  it('fills defaults: null service type/expiry, empty images, JsonNull attributes, no op id', async () => {
    P.request.create.mockResolvedValue({ id: 'n' });
    await R.create('u1', base);
    const data = P.request.create.mock.calls[0][0].data;
    expect(data).toMatchObject({ customerId: 'u1', serviceTypeId: null, attachedImages: [], expiresAt: null, attributes: Prisma.JsonNull });
    expect('offlineOperationId' in data).toBe(false);
  });
  it('passes through provided fields and the offline operation id', async () => {
    const d = new Date();
    await R.create('u1', { ...base, serviceTypeId: 'st', attachedImages: ['a'], attributes: { k: 1 }, expiresAt: d, offlineOperationId: 'op', city: 'X', budgetMin: 1, budgetMax: 2 });
    expect(P.request.create.mock.calls[0][0].data).toMatchObject({ serviceTypeId: 'st', attachedImages: ['a'], attributes: { k: 1 }, expiresAt: d, offlineOperationId: 'op', city: 'X', budgetMin: 1, budgetMax: 2 });
  });
  it('uses the transaction client when given and never the global one', async () => {
    const t = tx();
    await R.create('u1', base, t);
    expect(t.request.create).toHaveBeenCalledTimes(1);
    expect(P.request.create).not.toHaveBeenCalled();
  });
});

describe('simple reads and conditional writes', () => {
  it('countOpenByCustomer only counts unexpired OPEN rows', async () => {
    P.request.count.mockResolvedValue(3);
    const now = new Date('2026-01-01');
    await expect(R.countOpenByCustomer('u1', now)).resolves.toBe(3);
    expect(P.request.count).toHaveBeenCalledWith({ where: { customerId: 'u1', status: 'OPEN', OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] } });
    await R.countOpenByCustomer('u1');
    expect(P.request.count.mock.calls[1][0].where.OR[1].expiresAt.gt).toBeInstanceOf(Date);
  });
  it('findById includes relations; findRowById is bare', async () => {
    await R.findById('r1');
    expect(P.request.findUnique.mock.calls[0][0]).toMatchObject({ where: { id: 'r1' }, include: expect.any(Object) });
    await R.findRowById('r1');
    expect(P.request.findUnique).toHaveBeenLastCalledWith({ where: { id: 'r1' } });
  });
  it('findPublicOwnerState selects only visibility fields', async () => {
    await R.findPublicOwnerState('u1');
    expect(P.user.findUnique).toHaveBeenCalledWith({ where: { id: 'u1' }, select: { isActive: true, sellerProfile: { select: { suspended: true } } } });
  });
  it('cancelIfOpen enforces owner + OPEN in the WHERE', async () => {
    await R.cancelIfOpen('r1', 'u1');
    expect(P.request.updateMany).toHaveBeenCalledWith({ where: { id: 'r1', customerId: 'u1', status: 'OPEN' }, data: { status: 'CANCELLED' } });
  });
  it('markAccepted is conditional on OPEN and unexpired, inside the tx', async () => {
    const t = tx(); const now = new Date();
    await R.markAccepted(t, 'r1', 'o1', now);
    expect(t.request.updateMany).toHaveBeenCalledWith({
      where: { id: 'r1', status: 'OPEN', OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
      data: { status: 'ACCEPTED', acceptedOfferId: 'o1' },
    });
    await R.markAccepted(t, 'r1', 'o1');
    expect(t.request.updateMany).toHaveBeenCalledTimes(2);
  });
  it('expireDue flips only OPEN rows past expiry', async () => {
    const now = new Date();
    await R.expireDue(now);
    expect(P.request.updateMany).toHaveBeenCalledWith({ where: { status: 'OPEN', expiresAt: { lte: now } }, data: { status: 'EXPIRED' } });
  });
});

describe('findOpenFeed', () => {
  const call = async (q: any = {}) => { await R.findOpenFeed(q); return P.request.findMany.mock.calls.at(-1)![0]; };
  it('defaults: OPEN, visible publishers only, unexpired, newest first, page 1/20', async () => {
    const a = await call();
    expect(a.where.status).toBe('OPEN');
    expect(a.where.customer).toEqual({ isActive: true, OR: [{ sellerProfile: { is: null } }, { sellerProfile: { is: { suspended: false } } }] });
    expect(a.where.AND).toHaveLength(1);
    expect(a.where.AND[0].OR[0]).toEqual({ expiresAt: null });
    expect(a.orderBy).toEqual([{ createdAt: 'desc' }]);
    expect(a.skip).toBe(0); expect(a.take).toBe(20);
    expect('type' in a.where).toBe(false); expect('city' in a.where).toBe(false);
  });
  it('applies filters', async () => {
    const a = await call({ type: 'SERVICE', categoryId: 'c', serviceTypeId: 'st', city: 'Gaza' });
    expect(a.where).toMatchObject({ type: 'SERVICE', categoryId: 'c', serviceTypeId: 'st', city: { contains: 'Gaza', mode: 'insensitive' } });
  });
  it('search trims and matches title or description; blank search is ignored', async () => {
    const a = await call({ q: '  phone ' });
    expect(a.where.AND).toHaveLength(2);
    expect(a.where.AND[1].OR).toEqual([{ title: { contains: 'phone', mode: 'insensitive' } }, { description: { contains: 'phone', mode: 'insensitive' } }]);
    expect((await call({ q: '   ' })).where.AND).toHaveLength(1);
  });
  it.each([
    ['expiring', [{ expiresAt: 'asc' }, { createdAt: 'desc' }]],
    ['budget_high', [{ budgetMax: 'desc' }, { budgetMin: 'desc' }, { createdAt: 'desc' }]],
    ['fewest_offers', [{ offers: { _count: 'asc' } }, { createdAt: 'desc' }]],
    ['newest', [{ createdAt: 'desc' }]],
  ])('sort %s', async (sort, expected) => {
    expect((await call({ sort })).orderBy).toEqual(expected);
  });
  it('paginates and returns rows with the total from the same filter', async () => {
    P.request.findMany.mockResolvedValue([{ id: 'x' }]); P.request.count.mockResolvedValue(41);
    const res = await R.findOpenFeed({ page: 3, limit: 10 });
    expect(res).toEqual({ requests: [{ id: 'x' }], total: 41 });
    const args = P.request.findMany.mock.calls[0][0];
    expect(args.skip).toBe(20); expect(args.take).toBe(10);
    expect(P.request.count.mock.calls[0][0].where).toBe(args.where);
  });
});

describe('findManyByCustomerId', () => {
  it('scopes to the customer, optional status, newest first', async () => {
    P.request.findMany.mockResolvedValue([1]); P.request.count.mockResolvedValue(9);
    await expect(R.findManyByCustomerId('u1', {})).resolves.toEqual({ requests: [1], total: 9 });
    expect(P.request.findMany.mock.calls[0][0]).toMatchObject({ where: { customerId: 'u1' }, orderBy: { createdAt: 'desc' }, skip: 0, take: 20 });
    await R.findManyByCustomerId('u1', { status: 'OPEN', page: 2, limit: 5 });
    expect(P.request.findMany.mock.calls[1][0]).toMatchObject({ where: { customerId: 'u1', status: 'OPEN' }, skip: 5, take: 5 });
  });
});

describe('requestOffersRepository', () => {
  it('create: JsonNull default meta, optional op id', async () => {
    await O.create('r1', 'u1', { price: 5 });
    expect(P.requestOffer.create.mock.calls[0][0].data).toMatchObject({ requestId: 'r1', offererUserId: 'u1', price: 5, meta: Prisma.JsonNull });
    expect('offlineOperationId' in P.requestOffer.create.mock.calls[0][0].data).toBe(false);
    await O.create('r1', 'u1', { price: 5, message: 'm', meta: { a: 1 }, offlineOperationId: 'op' });
    expect(P.requestOffer.create.mock.calls[1][0].data).toMatchObject({ message: 'm', meta: { a: 1 }, offlineOperationId: 'op' });
  });
  it('update: only sets meta / op id when provided', async () => {
    await O.update('o1', { price: 7 });
    expect(P.requestOffer.update.mock.calls[0][0]).toEqual({ where: { id: 'o1' }, data: { price: 7, message: undefined } });
    await O.update('o1', { price: 7, message: 'm', meta: { a: 1 }, offlineOperationId: 'op' });
    expect(P.requestOffer.update.mock.calls[1][0].data).toEqual({ price: 7, message: 'm', meta: { a: 1 }, offlineOperationId: 'op' });
    await O.update('o1', { price: 7, offlineOperationId: null });
    expect('offlineOperationId' in P.requestOffer.update.mock.calls[2][0].data).toBe(false);
  });
  it('findById includes offerer and request summary; findOfferById is bare', async () => {
    await O.findById('o1');
    expect(P.requestOffer.findUnique.mock.calls[0][0].include.offerer.select).toEqual({ id: true, name: true, avatarUrl: true });
    expect(P.requestOffer.findUnique.mock.calls[0][0].include.request.select).toMatchObject({ id: true, status: true, city: true });
    await O.findOfferById('o1');
    expect(P.requestOffer.findUnique).toHaveBeenLastCalledWith({ where: { id: 'o1' } });
  });
  it('findByRequestAndOfferer uses the compound unique key', async () => {
    await O.findByRequestAndOfferer('r1', 'u1');
    expect(P.requestOffer.findUnique).toHaveBeenCalledWith({ where: { requestId_offererUserId: { requestId: 'r1', offererUserId: 'u1' } } });
  });
  it('accept / declineOthers / withdrawIfPending are conditional on PENDING', async () => {
    const t = tx();
    await O.accept(t, 'o1');
    expect(t.requestOffer.updateMany).toHaveBeenCalledWith({ where: { id: 'o1', status: 'PENDING' }, data: { status: 'ACCEPTED' } });
    await O.declineOthers(t, 'r1', 'o1');
    expect(t.requestOffer.updateMany).toHaveBeenLastCalledWith({ where: { requestId: 'r1', id: { not: 'o1' }, status: 'PENDING' }, data: { status: 'DECLINED' } });
    await O.withdrawIfPending('o1', 'u1');
    expect(P.requestOffer.updateMany).toHaveBeenCalledWith({ where: { id: 'o1', offererUserId: 'u1', status: 'PENDING' }, data: { status: 'WITHDRAWN' } });
  });
  it('findManyByOfferer scopes to the offerer with optional status and paging', async () => {
    P.requestOffer.findMany.mockResolvedValue([1]); P.requestOffer.count.mockResolvedValue(4);
    await expect(O.findManyByOfferer('u1', {})).resolves.toEqual({ offers: [1], total: 4 });
    expect(P.requestOffer.findMany.mock.calls[0][0]).toMatchObject({ where: { offererUserId: 'u1' }, orderBy: { createdAt: 'desc' }, skip: 0, take: 20 });
    await O.findManyByOfferer('u1', { status: 'PENDING', page: 2, limit: 3 });
    expect(P.requestOffer.findMany.mock.calls[1][0]).toMatchObject({ where: { offererUserId: 'u1', status: 'PENDING' }, skip: 3, take: 3 });
    expect(P.requestOffer.count.mock.calls[1][0].where).toEqual({ offererUserId: 'u1', status: 'PENDING' });
  });
});
