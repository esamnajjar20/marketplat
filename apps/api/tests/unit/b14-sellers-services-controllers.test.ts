/** Coverage batch 14: sellers / service-listings / service-providers controllers (schemas pass-through, services mocked). */
jest.mock('../../src/modules/identity/sellers/sellers.validation', () => require('./_ctrl-helper').schemaMock());
jest.mock('../../src/modules/services/service-listings/service-listings.validation', () => require('./_ctrl-helper').schemaMock());
jest.mock('../../src/modules/services/service-providers/service-providers.validation', () => require('./_ctrl-helper').schemaMock());
jest.mock('../../src/modules/identity/sellers/sellers.service', () => ({ sellersService: new Proxy({}, { get: (t: any, k: string) => (t[k] ??= jest.fn()) }) }));
jest.mock('../../src/modules/services/service-listings/service-listings.service', () => ({ serviceListingsService: new Proxy({}, { get: (t: any, k: string) => (t[k] ??= jest.fn()) }) }));
jest.mock('../../src/modules/services/service-providers/service-providers.service', () => ({ serviceProvidersService: new Proxy({}, { get: (t: any, k: string) => (t[k] ??= jest.fn()) }) }));
jest.mock('../../src/modules/services/service-listings/service-listing-matches.service', () => ({ serviceListingMatchesService: { getMatches: jest.fn() } }));
jest.mock('../../src/shared/auth/requireUser', () => ({ requireUser: jest.fn() }));
jest.mock('../../src/shared/jobs/bulkRunner', () => ({ runBulk: jest.fn() }));
jest.mock('../../src/shared/media/directImageUpload', () => ({ resolveDirectImageUploads: jest.fn() }));
jest.mock('../../src/shared/media/directImageValidation', () => ({ directImagePublicIdsSchema: { parse: jest.fn((x: any) => x) } }));

import { sellersController as sc } from '../../src/modules/identity/sellers/sellers.controller';
import { sellersService } from '../../src/modules/identity/sellers/sellers.service';
import { serviceListingsController as lc } from '../../src/modules/services/service-listings/service-listings.controller';
import { serviceListingsService as ls } from '../../src/modules/services/service-listings/service-listings.service';
import { serviceListingMatchesService as lm } from '../../src/modules/services/service-listings/service-listing-matches.service';
import { serviceProvidersController as pc } from '../../src/modules/services/service-providers/service-providers.controller';
import { serviceProvidersService as ps } from '../../src/modules/services/service-providers/service-providers.service';
import { requireUser } from '../../src/shared/auth/requireUser';
import { runBulk } from '../../src/shared/jobs/bulkRunner';
import { resolveDirectImageUploads } from '../../src/shared/media/directImageUpload';
import { directImagePublicIdsSchema } from '../../src/shared/media/directImageValidation';
import { mkRes } from './_ctrl-helper';

const mkReq = (o: any = {}) => ({ body: {}, params: { id: 'p1' }, query: {}, headers: {}, ...o }) as any;
const svc = (o: any, k: string) => (o as any)[k] as jest.Mock;

beforeEach(() => {
  jest.clearAllMocks();
  (requireUser as jest.Mock).mockReturnValue({ userId: 'u1' });
  (directImagePublicIdsSchema.parse as jest.Mock).mockImplementation((x: any) => x);
});

type Row = [string, string, any, any[], number, string];
// [handler, service fn, request, expected service args, status, message]
const sellerRows: Row[] = [
  ['createSellerProfile', 'createSellerProfile', { body: { a: 1 } }, ['u1', { a: 1 }], 201, 'Seller profile created'],
  ['getMySellerProfile', 'getMySellerProfile', {}, ['u1'], 200, 'Seller profile fetched'],
  ['updateMySellerProfile', 'updateMySellerProfile', { body: { b: 2 } }, ['u1', { b: 2 }], 200, 'Seller profile updated'],
  ['getMyAttention', 'getMyAttention', {}, ['u1'], 200, 'Seller attention fetched'],
  ['requestVerification', 'requestSellerVerification', {}, ['u1'], 200, 'Verification request submitted'],
  ['getPublicSellerProfile', 'getPublicSellerProfile', { params: { id: 's9' } }, ['s9'], 200, 'Seller profile fetched'],
  ['verifySeller', 'setVerification', { params: { id: 's9' }, body: { verified: true } }, ['s9', true, 'u1'], 200, 'Seller verification updated'],
  ['suspendSeller', 'setSuspension', { params: { id: 's9' }, body: { suspended: true, reason: 'spam' } }, ['s9', true, 'u1', 'spam'], 200, 'Seller suspension updated'],
];
describe('sellersController', () => {
  it.each(sellerRows)('%s -> %s', async (h, fn, req, args, status, msg) => {
    svc(sellersService, fn).mockResolvedValue({ ok: 1 });
    const res = mkRes(); const next = jest.fn();
    await (sc as any)[h](mkReq(req), res, next);
    expect(svc(sellersService, fn)).toHaveBeenCalledWith(...args);
    expect(res.status).toHaveBeenCalledWith(status);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true, message: msg }));
    expect(next).not.toHaveBeenCalled();
  });
  it.each(sellerRows)('%s forwards service errors', async (h, fn, req) => {
    const err = new Error('boom'); svc(sellersService, fn).mockRejectedValue(err);
    const res = mkRes(); const next = jest.fn();
    await (sc as any)[h](mkReq(req), res, next);
    expect(next).toHaveBeenCalledWith(err);
    expect(res.json).not.toHaveBeenCalled();
  });
  it.each(['createSellerProfile', 'getMySellerProfile', 'updateMySellerProfile', 'getMyAttention', 'requestVerification', 'createRating', 'verifySeller', 'suspendSeller', 'bulkVerifySellers', 'bulkSuspendSellers'])('%s forwards auth failure', async h => {
    const err = new Error('unauth'); (requireUser as jest.Mock).mockImplementation(() => { throw err; });
    const next = jest.fn(); await (sc as any)[h](mkReq(), mkRes(), next);
    expect(next).toHaveBeenCalledWith(err);
  });
  it('createRating 201 with no data', async () => {
    const res = mkRes();
    await sc.createRating(mkReq({ params: { id: 's1' }, body: { rating: 5 } }), res, jest.fn());
    expect(sellersService.createRating).toHaveBeenCalledWith('s1', 'u1', { rating: 5 });
    expect(res.status).toHaveBeenCalledWith(201);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ message: 'Rating submitted' }));
  });
  it('createRating error forwarded', async () => {
    const err = new Error('dup'); svc(sellersService, 'createRating').mockRejectedValue(err);
    const next = jest.fn(); await sc.createRating(mkReq(), mkRes(), next);
    expect(next).toHaveBeenCalledWith(err);
  });
  it.each([['getSellerRatings', 'Seller ratings fetched', 'getSellerRatings', ['p1', { page: 2 }]], ['getAllSellers', 'Sellers fetched', 'getAllSellers', [{ page: 2 }]]])('%s returns pagination meta', async (h, msg, fn, args) => {
    svc(sellersService, fn).mockResolvedValue({ items: [1, 2], meta: { total: 2 } });
    const res = mkRes();
    await (sc as any)[h](mkReq({ query: { page: 2 } }), res, jest.fn());
    expect(svc(sellersService, fn)).toHaveBeenCalledWith(...args);
    expect(res.status).toHaveBeenCalledWith(200);
    const body = res.json.mock.calls[0][0];
    expect(body.message).toBe(msg); expect(body.data).toEqual([1, 2]);
    expect(JSON.stringify(body)).toContain('"total":2');
  });
  it.each(['getSellerRatings', 'getAllSellers'])('%s forwards errors', async h => {
    const err = new Error('x'); svc(sellersService, h).mockRejectedValue(err);
    const next = jest.fn(); await (sc as any)[h](mkReq(), mkRes(), next);
    expect(next).toHaveBeenCalledWith(err);
  });
  it('bulkVerifySellers runs the service per id and reports counts', async () => {
    svc(sellersService, 'setVerification').mockResolvedValue({});
    (runBulk as jest.Mock).mockImplementation(async (ids: string[], fn: any) => { for (const i of ids) await fn(i); return { updated: [{ id: 'a' }], failed: [{ id: 'b' }] }; });
    const res = mkRes();
    await sc.bulkVerifySellers(mkReq({ body: { sellerProfileIds: ['a', 'b'], verified: false } }), res, jest.fn());
    expect(sellersService.setVerification).toHaveBeenCalledWith('a', false, 'u1');
    expect(sellersService.setVerification).toHaveBeenCalledWith('b', false, 'u1');
    const body = res.json.mock.calls[0][0];
    expect(body.message).toBe('Bulk seller verification update processed');
    expect(JSON.stringify(body)).toContain('"failed":[{"id":"b"}]');
    expect(JSON.stringify(body)).toContain('"updatedCount":1');
  });
  it('bulkSuspendSellers passes the reason through to every id', async () => {
    svc(sellersService, 'setSuspension').mockResolvedValue({});
    (runBulk as jest.Mock).mockImplementation(async (ids: string[], fn: any) => { for (const i of ids) await fn(i); return { updated: [], failed: [] }; });
    const res = mkRes();
    await sc.bulkSuspendSellers(mkReq({ body: { sellerProfileIds: ['a', 'b'], suspended: true, reason: 'fraud' } }), res, jest.fn());
    expect(sellersService.setSuspension).toHaveBeenNthCalledWith(1, 'a', true, 'u1', 'fraud');
    expect(sellersService.setSuspension).toHaveBeenNthCalledWith(2, 'b', true, 'u1', 'fraud');
    expect(JSON.stringify(res.json.mock.calls[0][0])).toContain('Bulk seller suspension update processed');
  });
  it.each(['bulkVerifySellers', 'bulkSuspendSellers'])('%s forwards runBulk errors', async h => {
    const err = new Error('bulk'); (runBulk as jest.Mock).mockRejectedValue(err);
    const next = jest.fn(); await (sc as any)[h](mkReq({ body: { sellerProfileIds: ['a'] } }), mkRes(), next);
    expect(next).toHaveBeenCalledWith(err);
  });
});

const listingRows: Row[] = [
  ['getServiceListingById', 'getServiceListingById', { params: { id: 'l1' } }, ['l1'], 200, 'Service listing fetched'],
  ['updateServiceListing', 'updateServiceListing', { params: { id: 'l1' }, body: { t: 1 } }, ['u1', 'l1', { t: 1 }], 200, 'Service listing updated'],
  ['deleteServiceListing', 'deleteServiceListing', { params: { id: 'l1' } }, ['u1', 'l1'], 200, 'Service listing deleted'],
  ['removeImage', 'removeImage', { params: { id: 'l1' }, body: { imageUrl: 'http://i/x.png' } }, ['l1', 'u1', 'http://i/x.png'], 200, 'Image removed'],
  ['reorderImages', 'reorderImages', { params: { id: 'l1' }, body: { images: ['a', 'b'] } }, ['l1', 'u1', ['a', 'b']], 200, 'Images reordered'],
];
describe('serviceListingsController', () => {
  it.each(listingRows)('%s -> %s', async (h, fn, req, args, status, msg) => {
    svc(ls, fn).mockResolvedValue({ ok: 1 });
    const res = mkRes(); const next = jest.fn();
    await (lc as any)[h](mkReq(req), res, next);
    expect(svc(ls, fn)).toHaveBeenCalledWith(...args);
    expect(res.status).toHaveBeenCalledWith(status);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ message: msg }));
  });
  it.each(listingRows)('%s forwards errors', async (h, fn, req) => {
    const err = new Error('e'); svc(ls, fn).mockRejectedValue(err);
    const next = jest.fn(); await (lc as any)[h](mkReq(req), mkRes(), next);
    expect(next).toHaveBeenCalledWith(err);
  });
  it.each(['getMyServiceListings', 'getServiceListings'])('%s returns pagination', async h => {
    svc(ls, h).mockResolvedValue({ items: [1], meta: { total: 1 } });
    const res = mkRes();
    await (lc as any)[h](mkReq({ query: { q: 'x' } }), res, jest.fn());
    expect(res.status).toHaveBeenCalledWith(200);
    expect(JSON.stringify(res.json.mock.calls[0][0])).toContain('"total":1');
    expect(svc(ls, h).mock.calls[0].slice(-1)[0]).toEqual({ q: 'x' });
  });
  it('getMyServiceListings passes the user id', async () => {
    svc(ls, 'getMyServiceListings').mockResolvedValue({ items: [], meta: {} });
    await lc.getMyServiceListings(mkReq(), mkRes(), jest.fn());
    expect(svc(ls, 'getMyServiceListings').mock.calls[0][0]).toBe('u1');
  });
  it.each(['getMyServiceListings', 'getServiceListings'])('%s forwards errors', async h => {
    const err = new Error('e'); svc(ls, h).mockRejectedValue(err);
    const next = jest.fn(); await (lc as any)[h](mkReq(), mkRes(), next);
    expect(next).toHaveBeenCalledWith(err);
  });
  it.each([[undefined, 8], ['5', 5], ['0', 1], ['-3', 1], ['99', 12], ['12', 12], ['1', 1]])('matches limit %p -> %p', async (q, expected) => {
    (lm.getMatches as jest.Mock).mockResolvedValue([]);
    await lc.getServiceListingMatches(mkReq({ params: { id: 'l1' }, query: q === undefined ? {} : { limit: q } }), mkRes(), jest.fn());
    expect(lm.getMatches).toHaveBeenCalledWith('l1', expected);
  });
  it('matches forwards errors', async () => {
    const err = new Error('m'); (lm.getMatches as jest.Mock).mockRejectedValue(err);
    const next = jest.fn(); await lc.getServiceListingMatches(mkReq(), mkRes(), next);
    expect(next).toHaveBeenCalledWith(err);
  });

  describe('createServiceListing', () => {
    it('plain create passes files, offline op id header', async () => {
      const files = [{ f: 1 }]; 
      svc(ls, 'createServiceListing').mockResolvedValue({ id: 'n' });
      const res = mkRes();
      await lc.createServiceListing(mkReq({ body: { t: 1 }, files, headers: { 'x-offline-op-id': 'op1' } }), res, jest.fn());
      expect(svc(ls, 'createServiceListing')).toHaveBeenCalledWith('u1', { t: 1 }, files, 'op1', undefined, []);
      expect(res.status).toHaveBeenCalledWith(201);
    });
    it('no files and no header -> [] and null', async () => {
      await lc.createServiceListing(mkReq({ body: {} }), mkRes(), jest.fn());
      expect(svc(ls, 'createServiceListing')).toHaveBeenCalledWith('u1', {}, [], null, undefined, []);
    });
    it('direct image ids are resolved', async () => {
      (resolveDirectImageUploads as jest.Mock).mockResolvedValue([{ u: 1 }]);
      (directImagePublicIdsSchema.parse as jest.Mock).mockReturnValue(['i1']);
      await lc.createServiceListing(mkReq({ body: { directImagePublicIds: ['i1'] } }), mkRes(), jest.fn());
      expect(resolveDirectImageUploads).toHaveBeenCalledWith('u1', 'service-listings', ['i1']);
      expect(svc(ls, 'createServiceListing')).toHaveBeenCalledWith('u1', expect.anything(), [], null, [{ u: 1 }], ['i1']);
    });
    it('null parsed ids fall back to []', async () => {
      (directImagePublicIdsSchema.parse as jest.Mock).mockReturnValue(null);
      await lc.createServiceListing(mkReq({ body: {} }), mkRes(), jest.fn());
      expect(resolveDirectImageUploads).not.toHaveBeenCalled();
    });
    it('rejects mixed upload modes', async () => {
      (directImagePublicIdsSchema.parse as jest.Mock).mockReturnValue(['i1']);
      const next = jest.fn();
      await lc.createServiceListing(mkReq({ body: {}, files: [{}] }), mkRes(), next);
      expect(next.mock.calls[0][0]).toMatchObject({ code: 'MIXED_IMAGE_UPLOAD_MODES' });
      expect(svc(ls, 'createServiceListing')).not.toHaveBeenCalled();
    });
    it('forwards auth and service errors', async () => {
      const err = new Error('svc'); svc(ls, 'createServiceListing').mockRejectedValue(err);
      const next = jest.fn(); await lc.createServiceListing(mkReq(), mkRes(), next);
      expect(next).toHaveBeenCalledWith(err);
      const a = new Error('auth'); (requireUser as jest.Mock).mockImplementation(() => { throw a; });
      const n2 = jest.fn(); await lc.createServiceListing(mkReq(), mkRes(), n2);
      expect(n2).toHaveBeenCalledWith(a);
    });
  });

  describe('addImages', () => {
    it('adds multipart files', async () => {
      svc(ls, 'addImages').mockResolvedValue({ ok: 1 });
      const files = [{ f: 1 }]; const res = mkRes();
      await lc.addImages(mkReq({ params: { id: 'l1' }, files }), res, jest.fn());
      expect(svc(ls, 'addImages')).toHaveBeenCalledWith('l1', 'u1', files, undefined, []);
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ message: 'Images added' }));
    });
    it('adds direct uploads', async () => {
      (directImagePublicIdsSchema.parse as jest.Mock).mockReturnValue(['i1']);
      (resolveDirectImageUploads as jest.Mock).mockResolvedValue([{ u: 1 }]);
      await lc.addImages(mkReq({ params: { id: 'l1' }, body: { directImagePublicIds: ['i1'] } }), mkRes(), jest.fn());
      expect(svc(ls, 'addImages')).toHaveBeenCalledWith('l1', 'u1', [], [{ u: 1 }], ['i1']);
    });
    it('handles an undefined body', async () => {
      const next = jest.fn();
      await lc.addImages(mkReq({ body: undefined }), mkRes(), next);
      expect(next.mock.calls[0][0].message).toBe('No images provided');
    });
    it('rejects when nothing is provided', async () => {
      const next = jest.fn(); await lc.addImages(mkReq(), mkRes(), next);
      expect(next.mock.calls[0][0].message).toBe('No images provided');
      expect(svc(ls, 'addImages')).not.toHaveBeenCalled();
    });
    it('rejects when direct ids resolve to nothing', async () => {
      (directImagePublicIdsSchema.parse as jest.Mock).mockReturnValue(['i1']);
      (resolveDirectImageUploads as jest.Mock).mockResolvedValue([]);
      const next = jest.fn(); await lc.addImages(mkReq({ body: { directImagePublicIds: ['i1'] } }), mkRes(), next);
      expect(next.mock.calls[0][0].message).toBe('No images provided');
    });
    it('rejects mixed modes', async () => {
      (directImagePublicIdsSchema.parse as jest.Mock).mockReturnValue(['i1']);
      const next = jest.fn(); await lc.addImages(mkReq({ files: [{}] }), mkRes(), next);
      expect(next.mock.calls[0][0]).toMatchObject({ code: 'MIXED_IMAGE_UPLOAD_MODES' });
    });
    it('forwards service errors', async () => {
      const err = new Error('s'); svc(ls, 'addImages').mockRejectedValue(err);
      const next = jest.fn(); await lc.addImages(mkReq({ files: [{}] }), mkRes(), next);
      expect(next).toHaveBeenCalledWith(err);
    });
  });
});

const provRows: Row[] = [
  ['createServiceProvider', 'createServiceProvider', { body: { a: 1 } }, ['u1', { a: 1 }], 201, 'Service provider profile created'],
  ['getMyServiceTypeProfiles', 'getMyServiceTypeProfiles', {}, ['u1'], 200, 'Service provider service types fetched'],
  ['updateMyServiceTypeProfile', 'updateMyServiceTypeProfile', { params: { serviceTypeId: 't1' }, body: { b: 1 } }, ['u1', 't1', { b: 1 }], 200, 'Service provider service type updated'],
  ['getMyServiceProvider', 'getMyServiceProvider', {}, ['u1'], 200, 'Service provider profile fetched'],
  ['updateMyServiceProvider', 'updateMyServiceProvider', { body: { c: 1 } }, ['u1', { c: 1 }], 200, 'Service provider profile updated'],
  ['getMyServiceProviderDashboard', 'getMyServiceProviderDashboard', { query: { days: 7 } }, ['u1', { days: 7 }], 200, 'Service provider dashboard fetched'],
  ['getMyServiceProviderAnalytics', 'getMyServiceProviderAnalytics', { query: { period: '30d' } }, ['u1', '30d'], 200, 'Service provider analytics fetched'],
  ['getPublicServiceProvider', 'getPublicServiceProvider', { params: { id: 'sp1' } }, ['sp1'], 200, 'Service provider fetched'],
];
describe('serviceProvidersController', () => {
  it.each(provRows)('%s -> %s', async (h, fn, req, args, status, msg) => {
    svc(ps, fn).mockResolvedValue({ ok: 1 });
    const res = mkRes(); const next = jest.fn();
    await (pc as any)[h](mkReq(req), res, next);
    expect(svc(ps, fn)).toHaveBeenCalledWith(...args);
    expect(res.status).toHaveBeenCalledWith(status);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ message: msg }));
    expect(next).not.toHaveBeenCalled();
  });
  it.each(provRows)('%s forwards service errors', async (h, fn, req) => {
    const err = new Error('e'); svc(ps, fn).mockRejectedValue(err);
    const next = jest.fn(); await (pc as any)[h](mkReq(req), mkRes(), next);
    expect(next).toHaveBeenCalledWith(err);
  });
  it.each(provRows.filter(r => !r[0].startsWith('getPublic')).map(r => r[0]).concat(['uploadLogo']))('%s forwards auth failure', async h => {
    const err = new Error('a'); (requireUser as jest.Mock).mockImplementation(() => { throw err; });
    const next = jest.fn(); await (pc as any)[h](mkReq({ file: {} }), mkRes(), next);
    expect(next).toHaveBeenCalledWith(err);
  });
  it.each([['getServiceProviders', 'getServiceProviders', 'Service providers fetched'], ['getNearby', 'findNearby', 'Nearby service providers fetched']])('%s returns providers + pagination', async (h, fn, msg) => {
    svc(ps, fn).mockResolvedValue({ providers: [1], meta: { total: 1 } });
    const res = mkRes();
    await (pc as any)[h](mkReq({ query: { city: 'x' } }), res, jest.fn());
    expect(svc(ps, fn)).toHaveBeenCalledWith({ city: 'x' });
    const body = res.json.mock.calls[0][0];
    expect(body.message).toBe(msg); expect(body.data).toEqual([1]);
    expect(JSON.stringify(body)).toContain('"total":1');
  });
  it.each([['getServiceProviders', 'getServiceProviders'], ['getNearby', 'findNearby']])('%s forwards errors', async (h, fn) => {
    const err = new Error('e'); svc(ps, fn).mockRejectedValue(err);
    const next = jest.fn(); await (pc as any)[h](mkReq(), mkRes(), next);
    expect(next).toHaveBeenCalledWith(err);
  });
  it('uploadLogo passes the file', async () => {
    const file = { buffer: 1 }; svc(ps, 'uploadLogo').mockResolvedValue({ ok: 1 });
    const res = mkRes();
    await pc.uploadLogo(mkReq({ file }), res, jest.fn());
    expect(svc(ps, 'uploadLogo')).toHaveBeenCalledWith('u1', file);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ message: 'Service provider logo updated' }));
  });
  it('uploadLogo without a file -> NO_FILE_ATTACHED', async () => {
    const next = jest.fn(); await pc.uploadLogo(mkReq(), mkRes(), next);
    expect(next.mock.calls[0][0]).toMatchObject({ code: 'NO_FILE_ATTACHED' });
    expect(svc(ps, 'uploadLogo')).not.toHaveBeenCalled();
  });
  it('uploadLogo forwards service errors', async () => {
    const err = new Error('u'); svc(ps, 'uploadLogo').mockRejectedValue(err);
    const next = jest.fn(); await pc.uploadLogo(mkReq({ file: {} }), mkRes(), next);
    expect(next).toHaveBeenCalledWith(err);
  });
});
