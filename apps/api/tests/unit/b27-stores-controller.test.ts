/** Coverage batch 27: stores.controller table tests (pass-through schemas, mocked service). */
jest.mock('../../src/modules/commerce/stores/stores.validation', () => require('./_ctrl-helper').schemaMock());
jest.mock('../../src/shared/http/pagination', () => require('./_ctrl-helper').schemaMock());
jest.mock('../../src/shared/jobs/bulkRunner', () => ({ runBulk: jest.fn() }));
jest.mock('../../src/modules/commerce/stores/stores.service', () => ({
  storesService: new Proxy({}, { get: (t: any, k: string) => (t[k] ??= jest.fn()) }),
}));

import { storesController as c } from '../../src/modules/commerce/stores/stores.controller';
import { storesService as svc } from '../../src/modules/commerce/stores/stores.service';
import { runBulk } from '../../src/shared/jobs/bulkRunner';
import { mkRes } from './_ctrl-helper';

const S = svc as any;
const user = { userId: 'u1', role: 'USER' };
const file = { originalname: 'a.png' };
const run = async (h: any, req: any) => { const res = mkRes(); const next = jest.fn(); await h(req, res, next); return { res, next }; };

beforeEach(() => { jest.clearAllMocks(); });

// [handler, service fn, request, expected service args, status, message]
const table: Array<[string, string, any, any[], number, string]> = [
  ['createStore', 'createStore', { user, body: { name: 'n' } }, ['u1', { name: 'n' }], 201, 'Store created'],
  ['getMyStore', 'getMyStore', { user }, ['u1'], 200, 'Store fetched'],
  ['getManagedStoreSettings', 'getManagedStoreSettings', { user, params: { id: 's1' } }, ['u1', 's1'], 200, 'Store settings fetched'],
  ['updateManagedStoreSettings', 'updateManagedStoreSettings', { user, params: { id: 's1' }, body: { x: 1 } }, ['u1', 's1', { x: 1 }], 200, 'Store settings updated'],
  ['uploadManagedLogo', 'uploadManagedLogo', { user, params: { id: 's1' }, file }, ['u1', 's1', file], 200, 'Store logo updated'],
  ['uploadManagedCover', 'uploadManagedCover', { user, params: { id: 's1' }, file }, ['u1', 's1', file], 200, 'Store cover updated'],
  ['updateMyStore', 'updateMyStore', { user, body: { name: 'z' } }, ['u1', { name: 'z' }], 200, 'Store updated'],
  ['uploadLogo', 'uploadLogo', { user, file }, ['u1', file], 200, 'Store logo updated'],
  ['uploadCover', 'uploadCover', { user, file }, ['u1', file], 200, 'Store cover updated'],
  ['getPublicStore', 'getPublicStore', { params: { id: 's1' } }, ['s1'], 200, 'Store fetched'],
  ['updateStoreStatus', 'updateStoreStatus', { user, params: { id: 's1' }, body: { status: 'ACTIVE' } }, ['s1', { status: 'ACTIVE' }, 'u1'], 200, 'Store status updated'],
  ['updateStoreType', 'updateStoreType', { user, params: { id: 's1' }, body: { type: 't' } }, ['s1', { type: 't' }, 'u1'], 200, 'Store type updated'],
  ['requestFeature', 'requestFeature', { user }, ['u1'], 200, 'Feature request submitted'],
  ['updateStorePlan', 'updateStorePlan', { user, params: { id: 's1' }, body: { plan: 'FEATURED' } }, ['s1', { plan: 'FEATURED' }, 'u1'], 200, 'Store plan updated'],
  ['toggleFollow', 'toggleFollow', { user, params: { id: 's1' } }, ['u1', 's1'], 200, 'Follow status updated'],
  ['createReview', 'createReview', { user, params: { id: 's1' }, body: { rating: 5 } }, ['u1', 's1', { rating: 5 }], 201, 'Review submitted'],
  ['getMyStoreAnalytics', 'getMyStoreAnalytics', { user }, ['u1'], 200, 'Store analytics fetched'],
];

describe.each(table)('%s', (handler, fn, req, args, status, message) => {
  it('success', async () => {
    S[fn].mockResolvedValue({ ok: 1 });
    const { res, next } = await run((c as any)[handler], req);
    expect(S[fn]).toHaveBeenCalledWith(...args);
    expect(res.status).toHaveBeenCalledWith(status);
    expect(res.json.mock.calls[0][0]).toMatchObject({ success: true, message });
    expect(next).not.toHaveBeenCalled();
  });
  it('forwards service errors to next', async () => {
    const err = new Error('boom'); S[fn].mockRejectedValue(err);
    const { res, next } = await run((c as any)[handler], req);
    expect(next).toHaveBeenCalledWith(err); expect(res.json).not.toHaveBeenCalled();
  });
  if (req.user) {
    it('unauthenticated -> next(error), service untouched', async () => {
      const { user: _u, ...anon } = req;
      const { next } = await run((c as any)[handler], anon);
      expect(next).toHaveBeenCalledTimes(1); expect(S[fn]).not.toHaveBeenCalled();
    });
  }
});

describe.each(['uploadManagedLogo', 'uploadManagedCover', 'uploadLogo', 'uploadCover'])('%s without a file', h => {
  it('NO_FILE_ATTACHED', async () => {
    const { next } = await run((c as any)[h], { user, params: { id: 's1' } });
    expect(next.mock.calls[0][0]).toMatchObject({ code: 'NO_FILE_ATTACHED' });
    Object.values(S).forEach((f: any) => expect(f).not.toHaveBeenCalled());
  });
});

describe('validation failures are forwarded', () => {
  it.each([['createStore', 'createStoreSchema'], ['updateMyStore', 'updateStoreSchema'], ['getPublicStore', 'storeIdSchema'], ['getStores', 'getStoresSchema'], ['getAllStores', 'adminGetStoresSchema'], ['bulkUpdateStoreStatus', 'bulkUpdateStoreStatusSchema'], ['getStoreReviews', 'getStoreReviewsSchema'], ['getPublicStorePageData', 'storeIdSchema']])('%s', async (h, schema) => {
    const v = require('../../src/modules/commerce/stores/stores.validation');
    const err = new Error('invalid'); v[schema].parse.mockImplementationOnce(() => { throw err; });
    const { next } = await run((c as any)[h], { user, params: {}, body: {}, query: {} });
    expect(next).toHaveBeenCalledWith(err);
  });
});

describe('getPublicStorePageData', () => {
  it.each([['true', true], ['false', false], [undefined, false], ['1', false]])('trackView=%s -> %s', async (tv, expected) => {
    S.getPublicStorePageData.mockResolvedValue({ p: 1 });
    const { res } = await run(c.getPublicStorePageData, { params: { id: 's1' }, query: { trackView: tv }, user });
    expect(S.getPublicStorePageData).toHaveBeenCalledWith('s1', 'u1', expected);
    expect(res.json.mock.calls[0][0]).toMatchObject({ message: 'Store page data fetched' });
  });
  it('anonymous visitor passes undefined user id', async () => {
    S.getPublicStorePageData.mockResolvedValue({});
    await run(c.getPublicStorePageData, { params: { id: 's1' }, query: {} });
    expect(S.getPublicStorePageData).toHaveBeenCalledWith('s1', undefined, false);
  });
  it('error forwarded', async () => {
    const e = new Error('x'); S.getPublicStorePageData.mockRejectedValue(e);
    expect((await run(c.getPublicStorePageData, { params: { id: 's' }, query: {} })).next).toHaveBeenCalledWith(e);
  });
});

describe('paged endpoints', () => {
  it('getStores', async () => {
    S.getStores.mockResolvedValue({ stores: [{ id: 1 }], meta: { total: 1 } });
    const { res } = await run(c.getStores, { query: { city: 'x' } });
    expect(S.getStores).toHaveBeenCalledWith({ city: 'x' });
    expect(res.json.mock.calls[0][0]).toMatchObject({ data: [{ id: 1 }], meta: { pagination: { total: 1 } } });
  });
  it('getAllStores', async () => {
    S.getAllStores.mockResolvedValue({ stores: [{ id: 2 }], meta: { total: 9 } });
    const { res } = await run(c.getAllStores, { query: { status: 'PENDING' } });
    expect(S.getAllStores).toHaveBeenCalledWith({ status: 'PENDING' });
    expect(res.json.mock.calls[0][0]).toMatchObject({ message: 'Stores fetched', data: [{ id: 2 }], meta: { pagination: { total: 9 } } });
  });
  it('getMyFollowedStores', async () => {
    S.getMyFollowedStores.mockResolvedValue({ items: [3], meta: { page: 1 } });
    const { res } = await run(c.getMyFollowedStores, { user, query: { page: '1' } });
    expect(S.getMyFollowedStores).toHaveBeenCalledWith('u1', { page: '1' });
    expect(res.json.mock.calls[0][0]).toMatchObject({ message: 'Followed stores fetched', data: [3], meta: { pagination: { page: 1 } } });
  });
  it('getMyFollowedStores unauthenticated / error', async () => {
    expect((await run(c.getMyFollowedStores, { query: {} })).next).toHaveBeenCalledTimes(1);
    const e = new Error('x'); S.getMyFollowedStores.mockRejectedValue(e);
    expect((await run(c.getMyFollowedStores, { user, query: {} })).next).toHaveBeenCalledWith(e);
  });
  it('getStoreReviews', async () => {
    S.getStoreReviews.mockResolvedValue({ items: [4], meta: { total: 4 } });
    const { res } = await run(c.getStoreReviews, { params: { id: 's1' }, query: { page: 2 } });
    expect(S.getStoreReviews).toHaveBeenCalledWith('s1', { page: 2 });
    expect(res.json.mock.calls[0][0]).toMatchObject({ message: 'Store reviews fetched', data: [4] });
  });
  it.each(['getStores', 'getAllStores', 'getStoreReviews'])('%s forwards service error', async h => {
    const fn = { getStores: 'getStores', getAllStores: 'getAllStores', getStoreReviews: 'getStoreReviews' }[h]!;
    const e = new Error('x'); S[fn].mockRejectedValue(e);
    expect((await run((c as any)[h], { params: { id: 's' }, query: {} })).next).toHaveBeenCalledWith(e);
  });
});

describe('bulkUpdateStoreStatus', () => {
  const body = { storeIds: ['a', 'b'], status: 'BLOCKED', reason: 'spam' };
  it('runs the service per id with status AND reason, reports updated/failed', async () => {
    (runBulk as jest.Mock).mockImplementation(async (ids: string[], fn: (id: string) => Promise<unknown>) => {
      for (const id of ids) await fn(id);
      return { updated: [{ id: 'a' }], failed: [{ id: 'b', error: 'nf' }] };
    });
    S.updateStoreStatus.mockResolvedValue({});
    const { res } = await run(c.bulkUpdateStoreStatus, { user: { userId: 'adm' }, body });
    expect(S.updateStoreStatus).toHaveBeenCalledWith('a', { status: 'BLOCKED', reason: 'spam' }, 'adm');
    expect(S.updateStoreStatus).toHaveBeenCalledWith('b', { status: 'BLOCKED', reason: 'spam' }, 'adm');
    expect(res.json.mock.calls[0][0]).toMatchObject({ message: 'Bulk store status update processed', data: [{ id: 'a' }], meta: { updatedCount: 1, failed: [{ id: 'b', error: 'nf' }] } });
  });
  it('unauthenticated / runBulk error', async () => {
    expect((await run(c.bulkUpdateStoreStatus, { body })).next).toHaveBeenCalledTimes(1);
    const e = new Error('x'); (runBulk as jest.Mock).mockRejectedValue(e);
    expect((await run(c.bulkUpdateStoreStatus, { user, body })).next).toHaveBeenCalledWith(e);
  });
});
