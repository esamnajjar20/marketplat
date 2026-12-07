import { requestsController as C } from '../../src/modules/classifieds/requests/requests.controller';
import { requestsService } from '../../src/modules/classifieds/requests/requests.service';
import { resolveDirectImageUploads } from '../../src/shared/media/directImageUpload';
import { publicSalesStatsController as S } from '../../src/modules/commerce/sales/public-stats.controller';
import { prisma } from '../../src/config/prisma';
import { mkRes } from './_ctrl-helper';

jest.mock('../../src/modules/classifieds/requests/requests.validation', () => require('./_ctrl-helper').schemaMock());
jest.mock('../../src/modules/classifieds/requests/requests.service', () => ({
  requestsService: new Proxy({}, { get: (t: any, k: any) => (t[k] ??= jest.fn()) }),
}));
jest.mock('../../src/shared/media/directImageUpload', () => ({ resolveDirectImageUploads: jest.fn() }));
jest.mock('../../src/config/prisma', () => {
  const m = () => new Proxy({}, { get: (t: any, k: any) => (t[k] ??= jest.fn()) });
  return { prisma: { storeDetails: m(), salesStatsCache: m(), $queryRaw: jest.fn() } };
});

const svc: any = requestsService;
const P: any = prisma;
const U = { userId: 'u1' };
const mk = (o: any = {}) => ({ user: U, body: {}, query: {}, params: { id: 'r1', offerId: 'o1' }, headers: {}, ...o }) as any;

beforeEach(() => {
  jest.clearAllMocks();
  Object.values(svc).forEach((f: any) => f.mockReset());
  (resolveDirectImageUploads as jest.Mock).mockReset();
  for (const t of [P.storeDetails, P.salesStatsCache]) Object.values(t).forEach((f: any) => f.mockReset());
  P.$queryRaw.mockReset();
});

describe('requestsController', () => {
  it('create: 201, no direct images, offline op header (lowercase)', async () => {
    svc.create.mockResolvedValue({ id: 'n' });
    const res = mkRes(); const next = jest.fn();
    await C.create(mk({ body: { a: 1 }, headers: { 'x-offline-op-id': 'op' } }), res, next);
    expect(svc.create).toHaveBeenCalledWith('u1', { a: 1 }, 'op', undefined, []);
    expect(res.status).toHaveBeenCalledWith(201);
    expect(resolveDirectImageUploads).not.toHaveBeenCalled();
  });
  it('create: capitalised header fallback and null when absent', async () => {
    svc.create.mockResolvedValue({});
    await C.create(mk({ headers: { 'X-Offline-Op-Id': 'OP' } }), mkRes(), jest.fn());
    expect(svc.create.mock.calls[0][2]).toBe('OP');
    await C.create(mk(), mkRes(), jest.fn());
    expect(svc.create.mock.calls[1][2]).toBeNull();
  });
  it('create: resolves direct image uploads', async () => {
    (resolveDirectImageUploads as jest.Mock).mockResolvedValue([{ url: 'U' }]);
    svc.create.mockResolvedValue({});
    await C.create(mk({ body: { directImagePublicIds: ['p'] } }), mkRes(), jest.fn());
    expect(resolveDirectImageUploads).toHaveBeenCalledWith('u1', 'requests', ['p']);
    expect(svc.create.mock.calls[0][3]).toEqual([{ url: 'U' }]);
    expect(svc.create.mock.calls[0][4]).toEqual(['p']);
  });
  it.each([
    ['getOpenFeed', 'getOpenFeed', 200, 'Open requests fetched', true],
    ['getMyRequests', 'getMyRequests', 200, 'My requests fetched', true],
    ['getMyOffers', 'getMyOffers', 200, 'My offers fetched', true],
  ])('%s paginates', async (h, fn, status, msg) => {
    svc[fn].mockResolvedValue({ items: [1], meta: { total: 1 } });
    const res = mkRes();
    await (C as any)[h](mk(), res, jest.fn());
    expect(res.status).toHaveBeenCalledWith(status);
    expect(res.json.mock.calls[0][0]).toMatchObject({ message: msg, data: [1], meta: { pagination: { total: 1 } } });
  });
  it('getById passes the viewer id, anonymous gets undefined', async () => {
    svc.getById.mockResolvedValue({ id: 'r1' });
    await C.getById(mk(), mkRes(), jest.fn());
    expect(svc.getById).toHaveBeenCalledWith('r1', 'u1');
    await C.getById(mk({ user: undefined }), mkRes(), jest.fn());
    expect(svc.getById).toHaveBeenLastCalledWith('r1', undefined);
  });
  it.each([
    ['cancel', 'cancel', 200, 'Request cancelled', ['u1', 'r1']],
    ['submitOffer', 'submitOffer', 201, 'Offer submitted', ['u1', 'r1', {}, null]],
    ['withdrawOffer', 'withdrawOffer', 200, 'Offer withdrawn', ['u1', 'r1', 'o1']],
    ['acceptOffer', 'acceptOffer', 200, 'Offer accepted', ['u1', 'r1', 'o1']],
  ])('%s', async (h, fn, status, msg, args) => {
    svc[fn].mockResolvedValue({ ok: 1 });
    const res = mkRes();
    await (C as any)[h](mk(), res, jest.fn());
    expect(svc[fn]).toHaveBeenCalledWith(...args);
    expect(res.status).toHaveBeenCalledWith(status);
    expect(res.json.mock.calls[0][0]).toMatchObject({ success: true, message: msg });
  });
  it('submitOffer forwards the offline op id headers', async () => {
    svc.submitOffer.mockResolvedValue({});
    await C.submitOffer(mk({ headers: { 'x-offline-op-id': 'a' } }), mkRes(), jest.fn());
    await C.submitOffer(mk({ headers: { 'X-Offline-Op-Id': 'b' } }), mkRes(), jest.fn());
    expect(svc.submitOffer.mock.calls.map((c: any) => c[3])).toEqual(['a', 'b']);
  });
  it.each(['create', 'getMyRequests', 'getMyOffers', 'cancel', 'submitOffer', 'withdrawOffer', 'acceptOffer'])('%s forwards 401 when unauthenticated', async h => {
    const next = jest.fn();
    await (C as any)[h](mk({ user: undefined }), mkRes(), next);
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 401 }));
  });
  it.each(['create', 'getOpenFeed', 'getMyRequests', 'getMyOffers', 'getById', 'cancel', 'submitOffer', 'withdrawOffer', 'acceptOffer'])('%s forwards service errors', async h => {
    const err = new Error('boom');
    Object.values(svc).forEach((f: any) => f.mockRejectedValue(err));
    const next = jest.fn(); const res = mkRes();
    await (C as any)[h](mk(), res, next);
    expect(next).toHaveBeenCalledWith(err);
    expect(res.json).not.toHaveBeenCalled();
  });
});

describe('publicSalesStatsController', () => {
  const store = (o: any = {}) => ({ id: 's1', name: 'N', slug: 'sl', status: 'ACTIVE', sellerProfile: { verified: true, averageRating: '4.5', totalRatings: 7, suspended: false, user: { isActive: true } }, ...o });
  const run = async () => { const res = mkRes(); const next = jest.fn(); await S.getStoreStats(mk({ params: { slug: ' sl ' } }), res, next); return { res, next }; };
  it('404 for missing or inactive store', async () => {
    P.storeDetails.findUnique.mockResolvedValue(null);
    expect((await run()).next).toHaveBeenCalledWith(expect.objectContaining({ code: 'STORE_NOT_FOUND' }));
    P.storeDetails.findUnique.mockResolvedValue(store({ status: 'SUSPENDED' }));
    expect((await run()).next).toHaveBeenCalledWith(expect.objectContaining({ code: 'STORE_NOT_FOUND' }));
  });
  it('trims the slug from params; tolerates missing slug', async () => {
    P.storeDetails.findUnique.mockResolvedValue(null);
    await run();
    expect(P.storeDetails.findUnique.mock.calls[0][0].where).toEqual({ slug: 'sl' });
    await S.getStoreStats(mk({ params: {} }), mkRes(), jest.fn());
    expect(P.storeDetails.findUnique.mock.calls[1][0].where).toEqual({ slug: '' });
  });
  it.each([{ suspended: true, user: { isActive: true } }, { suspended: false, user: { isActive: false } }])('blocked publisher %#', async o => {
    P.storeDetails.findUnique.mockResolvedValue(store({ sellerProfile: { ...store().sellerProfile, ...o } }));
    expect((await run()).next).toHaveBeenCalledWith(expect.objectContaining({ code: 'PUBLIC_ACCOUNT_BLOCKED' }));
  });
  it('uses a fresh stats cache without touching raw SQL', async () => {
    P.storeDetails.findUnique.mockResolvedValue(store());
    const last = new Date('2026-01-01');
    P.salesStatsCache.findUnique.mockResolvedValue({ totalSales: 12n, lastSaleAt: last, updatedAt: new Date() });
    const { res } = await run();
    expect(P.$queryRaw).not.toHaveBeenCalled();
    expect(res.json.mock.calls[0][0].data).toMatchObject({ totalSales: 12, averageRating: 4.5, reviewCount: 7, verifiedSeller: true, lastSaleAt: last, storeId: 's1' });
  });
  it('stale or missing cache falls back to the aggregate query', async () => {
    P.storeDetails.findUnique.mockResolvedValue(store());
    P.salesStatsCache.findUnique.mockResolvedValue({ totalSales: 1, lastSaleAt: null, updatedAt: new Date(Date.now() - 6 * 60 * 1000) });
    P.$queryRaw.mockResolvedValue([{ totalSales: 99n, lastSaleAt: null }]);
    expect((await run()).res.json.mock.calls[0][0].data.totalSales).toBe(99);
    P.salesStatsCache.findUnique.mockResolvedValue(null);
    P.$queryRaw.mockResolvedValue([]);
    expect((await run()).res.json.mock.calls[0][0].data.totalSales).toBe(0);
    expect(P.$queryRaw).toHaveBeenCalledTimes(2);
  });
  it('forwards database errors', async () => {
    const e = new Error('db');
    P.storeDetails.findUnique.mockRejectedValue(e);
    expect((await run()).next).toHaveBeenCalledWith(e);
  });
});
