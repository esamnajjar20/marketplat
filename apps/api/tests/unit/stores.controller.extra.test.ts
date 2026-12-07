import { schemaMock } from './_ctrl-helper';

jest.mock('../../src/modules/commerce/stores/stores.service');
jest.mock('../../src/modules/commerce/stores/stores.validation', () => schemaMock());
jest.mock('../../src/shared/http/pagination', () => ({ paginationQuerySchema: { parse: jest.fn((x: any) => ({ ...x, parsed: true })) } }));
jest.mock('../../src/shared/jobs/bulkRunner', () => ({ runBulk: jest.fn() }));
jest.mock('../../src/shared/auth/requireUser');

import { storesController as c } from '../../src/modules/commerce/stores/stores.controller';
import { storesService } from '../../src/modules/commerce/stores/stores.service';
const validation = require('../../src/modules/commerce/stores/stores.validation');
import { requireUser } from '../../src/shared/auth/requireUser';
import { runBulk } from '../../src/shared/jobs/bulkRunner';
import { mockRequest, mockResponse, mockNext } from '../helpers/httpMocks.helper';

const svc: any = storesService;
const v: any = validation;
const n = () => mockNext() as unknown as jest.Mock;

beforeEach(() => {
  jest.clearAllMocks();
  (requireUser as jest.Mock).mockReturnValue({ userId: 'u1' });
});

const file = { buffer: Buffer.from('x'), originalname: 'a.png' } as any;

// [handler, service fn, request overrides, expected service args, status, message]
const table: Array<[string, string, any, any[], number, string]> = [
  ['createStore', 'createStore', { body: { name: 'S' } }, ['u1', { name: 'S' }], 201, 'Store created'],
  ['getMyStore', 'getMyStore', {}, ['u1'], 200, 'Store fetched'],
  ['getManagedStoreSettings', 'getManagedStoreSettings', { params: { id: 's1' } }, ['u1', 's1'], 200, 'Store settings fetched'],
  ['updateManagedStoreSettings', 'updateManagedStoreSettings', { params: { id: 's1' }, body: { a: 1 } }, ['u1', 's1', { a: 1 }], 200, 'Store settings updated'],
  ['uploadManagedLogo', 'uploadManagedLogo', { params: { id: 's1' }, file }, ['u1', 's1', file], 200, 'Store logo updated'],
  ['uploadManagedCover', 'uploadManagedCover', { params: { id: 's1' }, file }, ['u1', 's1', file], 200, 'Store cover updated'],
  ['updateMyStore', 'updateMyStore', { body: { name: 'N' } }, ['u1', { name: 'N' }], 200, 'Store updated'],
  ['uploadLogo', 'uploadLogo', { file }, ['u1', file], 200, 'Store logo updated'],
  ['uploadCover', 'uploadCover', { file }, ['u1', file], 200, 'Store cover updated'],
  ['getPublicStore', 'getPublicStore', { params: { id: 's1' } }, ['s1'], 200, 'Store fetched'],
  ['updateStoreStatus', 'updateStoreStatus', { params: { id: 's1' }, body: { status: 'ACTIVE' } }, ['s1', { status: 'ACTIVE' }, 'u1'], 200, 'Store status updated'],
  ['updateStoreType', 'updateStoreType', { params: { id: 's1' }, body: { type: 'T' } }, ['s1', { type: 'T' }, 'u1'], 200, 'Store type updated'],
  ['requestFeature', 'requestFeature', {}, ['u1'], 200, 'Feature request submitted'],
  ['updateStorePlan', 'updateStorePlan', { params: { id: 's1' }, body: { plan: 'PRO' } }, ['s1', { plan: 'PRO' }, 'u1'], 200, 'Store plan updated'],
  ['toggleFollow', 'toggleFollow', { params: { id: 's1' } }, ['u1', 's1'], 200, 'Follow status updated'],
  ['createReview', 'createReview', { params: { id: 's1' }, body: { rating: 5 } }, ['u1', 's1', { rating: 5 }], 201, 'Review submitted'],
  ['getMyStoreAnalytics', 'getMyStoreAnalytics', {}, ['u1'], 200, 'Store analytics fetched'],
];

describe.each(table)('%s', (handler, svcFn, over, args, status, message) => {
  it('calls the service with the right args and responds', async () => {
    svc[svcFn].mockResolvedValue({ ok: 1 });
    const res: any = mockResponse();
    const next = n();
    await (c as any)[handler](mockRequest(over), res, next);
    expect(svc[svcFn]).toHaveBeenCalledWith(...args);
    expect(res.status).toHaveBeenCalledWith(status);
    expect(res.json.mock.calls[0][0]).toMatchObject({ success: true, message });
    expect(next).not.toHaveBeenCalled();
  });
  it('forwards service errors to next()', async () => {
    const e = new Error('boom');
    svc[svcFn].mockRejectedValue(e);
    const res: any = mockResponse();
    const next = n();
    await (c as any)[handler](mockRequest(over), res, next);
    expect(next).toHaveBeenCalledWith(e);
    expect(res.json).not.toHaveBeenCalled();
  });
  if (handler !== 'getPublicStore') {
    it('does not reach the service when unauthenticated', async () => {
      (requireUser as jest.Mock).mockImplementation(() => { throw new Error('unauth'); });
      const next = n();
      await (c as any)[handler](mockRequest(over), mockResponse(), next);
      expect(next).toHaveBeenCalled();
      expect(svc[svcFn]).not.toHaveBeenCalled();
    });
  }
});

describe.each([
  ['uploadManagedLogo', { params: { id: 's1' } }],
  ['uploadManagedCover', { params: { id: 's1' } }],
  ['uploadLogo', {}],
  ['uploadCover', {}],
])('%s without a file', (handler, over) => {
  it('is NO_FILE_ATTACHED and never calls the service', async () => {
    const next = n();
    await (c as any)[handler](mockRequest(over), mockResponse(), next);
    expect(next.mock.calls[0][0]).toMatchObject({ code: 'NO_FILE_ATTACHED' });
    for (const k of ['uploadLogo', 'uploadCover', 'uploadManagedLogo', 'uploadManagedCover']) expect(svc[k]).not.toHaveBeenCalled();
  });
});

describe('validation failures stop before the service', () => {
  it.each([
    ['createStore', 'createStoreSchema'],
    ['updateMyStore', 'updateStoreSchema'],
    ['updateStoreStatus', 'updateStoreStatusSchema'],
    ['createReview', 'createStoreReviewSchema'],
    ['getStoreReviews', 'getStoreReviewsSchema'],
    ['getStores', 'getStoresSchema'],
    ['getAllStores', 'adminGetStoresSchema'],
    ['bulkUpdateStoreStatus', 'bulkUpdateStoreStatusSchema'],
  ])('%s', async (handler, schema) => {
    const e = new Error('invalid');
    v[schema].parse.mockImplementationOnce(() => { throw e; });
    const next = n();
    await (c as any)[handler](mockRequest(), mockResponse(), next);
    expect(next).toHaveBeenCalledWith(e);
  });
});

describe('getPublicStorePageData', () => {
  beforeEach(() => svc.getPublicStorePageData.mockResolvedValue({ page: 1 }));
  it.each([
    ['true', true], ['false', false], ['1', false], ['TRUE', false], [undefined, false],
  ])('trackView=%p -> %p', async (q, expected) => {
    const req: any = mockRequest({ params: { id: 's1' }, query: q === undefined ? {} : { trackView: q } } as any);
    await c.getPublicStorePageData(req, mockResponse(), n());
    expect(svc.getPublicStorePageData).toHaveBeenCalledWith('s1', undefined, expected);
  });
  it('passes the viewer id when logged in', async () => {
    const req: any = mockRequest({ params: { id: 's1' } });
    req.user = { userId: 'viewer' };
    await c.getPublicStorePageData(req, mockResponse(), n());
    expect(svc.getPublicStorePageData).toHaveBeenCalledWith('s1', 'viewer', false);
  });
  it('forwards errors', async () => {
    const e = new Error('x'); svc.getPublicStorePageData.mockRejectedValue(e);
    const next = n();
    await c.getPublicStorePageData(mockRequest({ params: { id: 's1' } }), mockResponse(), next);
    expect(next).toHaveBeenCalledWith(e);
  });
});

describe('list endpoints with pagination meta', () => {
  it('getStores', async () => {
    svc.getStores.mockResolvedValue({ stores: [{ id: 1 }], meta: { page: 1 } });
    const res: any = mockResponse();
    await c.getStores(mockRequest({ query: { city: 'x' } as any }), res, n());
    expect(svc.getStores).toHaveBeenCalledWith({ city: 'x' });
    expect(res.json.mock.calls[0][0]).toMatchObject({ data: [{ id: 1 }], meta: { pagination: { page: 1 } } });
  });
  it('getAllStores', async () => {
    svc.getAllStores.mockResolvedValue({ stores: [2], meta: { page: 3 } });
    const res: any = mockResponse();
    await c.getAllStores(mockRequest({ query: {} as any }), res, n());
    expect(res.json.mock.calls[0][0]).toMatchObject({ data: [2], meta: { pagination: { page: 3 } } });
  });
  it('getMyFollowedStores parses pagination via paginationQuerySchema', async () => {
    svc.getMyFollowedStores.mockResolvedValue({ items: [3], meta: { page: 1 } });
    const res: any = mockResponse();
    await c.getMyFollowedStores(mockRequest({ query: { page: '2' } as any }), res, n());
    expect(svc.getMyFollowedStores).toHaveBeenCalledWith('u1', { page: '2', parsed: true });
    expect(res.json.mock.calls[0][0]).toMatchObject({ data: [3] });
  });
  it('getStoreReviews', async () => {
    svc.getStoreReviews.mockResolvedValue({ items: [4], meta: { page: 1 } });
    const res: any = mockResponse();
    await c.getStoreReviews(mockRequest({ params: { id: 's1' }, query: { page: 1 } as any }), res, n());
    expect(svc.getStoreReviews).toHaveBeenCalledWith('s1', { page: 1 });
    expect(res.json.mock.calls[0][0]).toMatchObject({ data: [4], meta: { pagination: { page: 1 } } });
  });
  it.each([['getStores'], ['getAllStores'], ['getMyFollowedStores'], ['getStoreReviews']])('%s forwards service errors', async h => {
    const e = new Error('x');
    for (const k of ['getStores', 'getAllStores', 'getMyFollowedStores', 'getStoreReviews']) svc[k].mockRejectedValue(e);
    const next = n();
    await (c as any)[h](mockRequest({ params: { id: 's1' }, query: {} as any }), mockResponse(), next);
    expect(next).toHaveBeenCalledWith(e);
  });
});

describe('bulkUpdateStoreStatus', () => {
  it('runs each id through updateStoreStatus with the shared status/reason and reports partial failures', async () => {
    (runBulk as jest.Mock).mockImplementation(async (ids: string[], fn: (id: string) => Promise<any>) => {
      for (const id of ids) await fn(id);
      return { updated: [{ id: 'a' }], failed: [{ id: 'b', error: 'nope' }] };
    });
    svc.updateStoreStatus.mockResolvedValue({});
    const res: any = mockResponse();
    await c.bulkUpdateStoreStatus(mockRequest({ body: { storeIds: ['a', 'b'], status: 'SUSPENDED', reason: 'spam' } }), res, n());
    expect(svc.updateStoreStatus).toHaveBeenCalledTimes(2);
    expect(svc.updateStoreStatus).toHaveBeenNthCalledWith(1, 'a', { status: 'SUSPENDED', reason: 'spam' }, 'u1');
    expect(svc.updateStoreStatus).toHaveBeenNthCalledWith(2, 'b', { status: 'SUSPENDED', reason: 'spam' }, 'u1');
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json.mock.calls[0][0]).toMatchObject({
      data: [{ id: 'a' }],
      meta: { updatedCount: 1, failed: [{ id: 'b', error: 'nope' }] },
    });
  });
  it('runBulk failure -> next(error)', async () => {
    const e = new Error('x');
    (runBulk as jest.Mock).mockRejectedValue(e);
    const next = n();
    await c.bulkUpdateStoreStatus(mockRequest({ body: { storeIds: ['a'], status: 'ACTIVE' } }), mockResponse(), next);
    expect(next).toHaveBeenCalledWith(e);
  });
  it('requires an authenticated admin user id', async () => {
    (requireUser as jest.Mock).mockImplementation(() => { throw new Error('unauth'); });
    const next = n();
    await c.bulkUpdateStoreStatus(mockRequest({ body: {} }), mockResponse(), next);
    expect(next).toHaveBeenCalled();
    expect(runBulk).not.toHaveBeenCalled();
  });
});
