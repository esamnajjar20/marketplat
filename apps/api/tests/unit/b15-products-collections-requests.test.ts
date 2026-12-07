/** Coverage batch 15: products / collections / requests controllers (schemas pass-through, services mocked). */
const P = () => new Proxy({}, { get: (t: any, k: string) => (t[k] ??= jest.fn()) });
jest.mock('../../src/modules/commerce/products/products.validation', () => require('./_ctrl-helper').schemaMock());
jest.mock('../../src/modules/commerce/collections/collections.validation', () => require('./_ctrl-helper').schemaMock());
jest.mock('../../src/modules/classifieds/requests/requests.validation', () => require('./_ctrl-helper').schemaMock());
jest.mock('../../src/modules/commerce/products/products.service', () => ({ productsService: new Proxy({}, { get: (t: any, k: string) => (t[k] ??= jest.fn()) }) }));
jest.mock('../../src/modules/commerce/collections/collections.service', () => ({ collectionsService: new Proxy({}, { get: (t: any, k: string) => (t[k] ??= jest.fn()) }) }));
jest.mock('../../src/modules/classifieds/requests/requests.service', () => ({ requestsService: new Proxy({}, { get: (t: any, k: string) => (t[k] ??= jest.fn()) }) }));
jest.mock('../../src/shared/auth/requireUser', () => ({ requireUser: jest.fn() }));
jest.mock('../../src/shared/media/directImageUpload', () => ({ resolveDirectImageUploads: jest.fn() }));
jest.mock('../../src/shared/media/directImageValidation', () => ({ directImagePublicIdsSchema: { parse: jest.fn((x: any) => x) } }));
void P;

import { productsController as pc } from '../../src/modules/commerce/products/products.controller';
import { productsService as ps } from '../../src/modules/commerce/products/products.service';
import { collectionsController as cc } from '../../src/modules/commerce/collections/collections.controller';
import { collectionsService as cs } from '../../src/modules/commerce/collections/collections.service';
import { requestsController as rc } from '../../src/modules/classifieds/requests/requests.controller';
import { requestsService as rs } from '../../src/modules/classifieds/requests/requests.service';
import { requireUser } from '../../src/shared/auth/requireUser';
import { resolveDirectImageUploads } from '../../src/shared/media/directImageUpload';
import { directImagePublicIdsSchema } from '../../src/shared/media/directImageValidation';
import { mkRes } from './_ctrl-helper';

const mkReq = (o: any = {}) => ({ body: {}, params: { id: 'x1' }, query: {}, headers: {}, ...o }) as any;
const svc = (o: any, k: string) => o[k] as jest.Mock;

beforeEach(() => {
  jest.clearAllMocks();
  (requireUser as jest.Mock).mockReset().mockReturnValue({ userId: 'u1' });
  (directImagePublicIdsSchema.parse as jest.Mock).mockReset().mockImplementation((x: any) => x);
  (resolveDirectImageUploads as jest.Mock).mockReset();
  for (const s of [ps, cs, rs]) for (const k of Object.keys(s as any)) (s as any)[k].mockReset();
});

type Row = [string, string, any, any[], number, string];
const run = (ctrl: any, svcObj: any, rows: Row[]) => {
  it.each(rows)('%s -> %s', async (h, fn, req, args, status, msg) => {
    svc(svcObj, fn).mockResolvedValue({ ok: 1 });
    const res = mkRes(); const next = jest.fn();
    await ctrl[h](mkReq(req), res, next);
    expect(svc(svcObj, fn)).toHaveBeenCalledWith(...args);
    expect(res.status).toHaveBeenCalledWith(status);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true, message: msg }));
    expect(next).not.toHaveBeenCalled();
  });
  it.each(rows)('%s forwards service errors', async (h, fn, req) => {
    const err = new Error('boom'); svc(svcObj, fn).mockRejectedValue(err);
    const res = mkRes(); const next = jest.fn();
    await ctrl[h](mkReq(req), res, next);
    expect(next).toHaveBeenCalledWith(err);
    expect(res.json).not.toHaveBeenCalled();
  });
};
const authFails = (ctrl: any, names: string[]) =>
  it.each(names)('%s forwards auth failure without touching the service', async h => {
    const err = new Error('unauth'); (requireUser as jest.Mock).mockImplementation(() => { throw err; });
    const next = jest.fn(); const res = mkRes();
    await ctrl[h](mkReq({ body: {}, files: [] }), res, next);
    expect(next).toHaveBeenCalledWith(err);
    expect(res.status).not.toHaveBeenCalled();
  });
const paged = (ctrl: any, svcObj: any, h: string, fn: string, msg: string, user: boolean) => {
  it(`${h} returns items with pagination meta`, async () => {
    svc(svcObj, fn).mockResolvedValue({ items: [1, 2], meta: { total: 2 } });
    const res = mkRes();
    await ctrl[h](mkReq({ query: { page: 3 } }), res, jest.fn());
    expect(svc(svcObj, fn)).toHaveBeenCalledWith(...(user ? ['u1'] : []), { page: 3 });
    const body = res.json.mock.calls[0][0];
    expect(res.status).toHaveBeenCalledWith(200);
    expect(body.message).toBe(msg); expect(body.data).toEqual([1, 2]);
    expect(JSON.stringify(body)).toContain('"total":2');
  });
  it(`${h} forwards errors`, async () => {
    const err = new Error('e'); svc(svcObj, fn).mockRejectedValue(err);
    const next = jest.fn(); await ctrl[h](mkReq(), mkRes(), next);
    expect(next).toHaveBeenCalledWith(err);
  });
};

describe('productsController', () => {
  run(pc, ps, [
    ['getProductById', 'getProductById', { params: { id: 'p1' } }, ['p1'], 200, 'Product fetched'],
    ['updateProduct', 'updateProduct', { params: { id: 'p1' }, body: { t: 1 } }, ['u1', 'p1', { t: 1 }], 200, 'Product updated'],
    ['deleteProduct', 'deleteProduct', { params: { id: 'p1' } }, ['u1', 'p1'], 200, 'Product deleted'],
    ['removeImage', 'removeImage', { params: { id: 'p1' }, body: { imageUrl: 'u' } }, ['p1', 'u1', 'u'], 200, 'Image removed'],
    ['reorderImages', 'reorderImages', { params: { id: 'p1' }, body: { images: ['a'] } }, ['p1', 'u1', ['a']], 200, 'Images reordered'],
  ]);
  authFails(pc, ['createProduct', 'getMyProducts', 'updateProduct', 'deleteProduct', 'addImages', 'removeImage', 'reorderImages']);
  paged(pc, ps, 'getMyProducts', 'getMyProducts', 'Products fetched', true);
  paged(pc, ps, 'getProducts', 'getProducts', 'Products fetched', false);

  describe('createProduct', () => {
    it('passes files, offline op id (lower-case header) and storeId', async () => {
      const files = [{ f: 1 }];
      const res = mkRes();
      await pc.createProduct(mkReq({ body: { n: 1 }, files, headers: { 'x-offline-op-id': 'op1' }, query: { storeId: 's1' } }), res, jest.fn());
      expect(svc(ps, 'createProduct')).toHaveBeenCalledWith('u1', { n: 1 }, files, 'op1', 's1', undefined, []);
      expect(res.status).toHaveBeenCalledWith(201);
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ message: 'Product created' }));
    });
    it('falls back to the mixed-case header', async () => {
      await pc.createProduct(mkReq({ headers: { 'X-Offline-Op-Id': 'op2' } }), mkRes(), jest.fn());
      expect(svc(ps, 'createProduct').mock.calls[0][3]).toBe('op2');
    });
    it('no header -> null; non-string storeId -> undefined; no files -> []', async () => {
      await pc.createProduct(mkReq({ query: { storeId: ['a', 'b'] } }), mkRes(), jest.fn());
      expect(svc(ps, 'createProduct')).toHaveBeenCalledWith('u1', {}, [], null, undefined, undefined, []);
    });
    it('resolves direct image uploads', async () => {
      (directImagePublicIdsSchema.parse as jest.Mock).mockReturnValue(['i1']);
      (resolveDirectImageUploads as jest.Mock).mockResolvedValue([{ u: 1 }]);
      await pc.createProduct(mkReq({ body: { directImagePublicIds: ['i1'] } }), mkRes(), jest.fn());
      expect(resolveDirectImageUploads).toHaveBeenCalledWith('u1', 'products', ['i1']);
      expect(svc(ps, 'createProduct').mock.calls[0].slice(5)).toEqual([[{ u: 1 }], ['i1']]);
    });
    it('null parsed ids fall back to []', async () => {
      (directImagePublicIdsSchema.parse as jest.Mock).mockReturnValue(null);
      await pc.createProduct(mkReq(), mkRes(), jest.fn());
      expect(resolveDirectImageUploads).not.toHaveBeenCalled();
    });
    it('rejects mixed upload modes', async () => {
      (directImagePublicIdsSchema.parse as jest.Mock).mockReturnValue(['i1']);
      const next = jest.fn();
      await pc.createProduct(mkReq({ files: [{}] }), mkRes(), next);
      expect(next.mock.calls[0][0]).toMatchObject({ code: 'MIXED_IMAGE_UPLOAD_MODES' });
      expect(svc(ps, 'createProduct')).not.toHaveBeenCalled();
    });
    it('forwards service errors', async () => {
      const err = new Error('s'); svc(ps, 'createProduct').mockRejectedValue(err);
      const next = jest.fn(); await pc.createProduct(mkReq(), mkRes(), next);
      expect(next).toHaveBeenCalledWith(err);
    });
  });

  describe('addImages', () => {
    it('adds multipart files', async () => {
      const files = [{ f: 1 }]; const res = mkRes();
      await pc.addImages(mkReq({ params: { id: 'p1' }, files }), res, jest.fn());
      expect(svc(ps, 'addImages')).toHaveBeenCalledWith('p1', 'u1', files, undefined, []);
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ message: 'Images added' }));
    });
    it('adds direct uploads', async () => {
      (directImagePublicIdsSchema.parse as jest.Mock).mockReturnValue(['i1']);
      (resolveDirectImageUploads as jest.Mock).mockResolvedValue([{ u: 1 }]);
      await pc.addImages(mkReq({ params: { id: 'p1' }, body: { directImagePublicIds: ['i1'] } }), mkRes(), jest.fn());
      expect(svc(ps, 'addImages')).toHaveBeenCalledWith('p1', 'u1', [], [{ u: 1 }], ['i1']);
    });
    it.each([[{}], [{ body: undefined }]])('rejects when nothing is provided %#', async o => {
      const next = jest.fn(); await pc.addImages(mkReq(o), mkRes(), next);
      expect(next.mock.calls[0][0].message).toBe('No images provided');
      expect(svc(ps, 'addImages')).not.toHaveBeenCalled();
    });
    it('rejects when direct ids resolve to nothing', async () => {
      (directImagePublicIdsSchema.parse as jest.Mock).mockReturnValue(['i1']);
      (resolveDirectImageUploads as jest.Mock).mockResolvedValue([]);
      const next = jest.fn(); await pc.addImages(mkReq(), mkRes(), next);
      expect(next.mock.calls[0][0].message).toBe('No images provided');
    });
    it('rejects mixed modes', async () => {
      (directImagePublicIdsSchema.parse as jest.Mock).mockReturnValue(['i1']);
      const next = jest.fn(); await pc.addImages(mkReq({ files: [{}] }), mkRes(), next);
      expect(next.mock.calls[0][0]).toMatchObject({ code: 'MIXED_IMAGE_UPLOAD_MODES' });
    });
    it('forwards service errors', async () => {
      const err = new Error('s'); svc(ps, 'addImages').mockRejectedValue(err);
      const next = jest.fn(); await pc.addImages(mkReq({ files: [{}] }), mkRes(), next);
      expect(next).toHaveBeenCalledWith(err);
    });
  });
});

describe('collectionsController', () => {
  const pp = { params: { id: 'c1', productId: 'p1', storeId: 's1' } };
  run(cc, cs, [
    ['createCollection', 'createCollection', { body: { n: 1 }, query: { storeId: 's1' } }, ['u1', { n: 1 }, 's1'], 201, 'Collection created'],
    ['getMyCollections', 'getMyCollections', { query: { storeId: 's1' } }, ['u1', 's1'], 200, 'Collections fetched'],
    ['getCollectionById', 'getCollectionById', pp, ['u1', 'c1'], 200, 'Collection fetched'],
    ['updateCollection', 'updateCollection', { ...pp, body: { n: 2 } }, ['u1', 'c1', { n: 2 }], 200, 'Collection updated'],
    ['deleteCollection', 'deleteCollection', pp, ['u1', 'c1'], 200, 'Collection deleted'],
    ['reorderCollections', 'reorderCollections', { body: { ids: ['a'] }, query: { storeId: 's1' } }, ['u1', { ids: ['a'] }, 's1'], 200, 'Collections reordered'],
    ['addProduct', 'addProduct', pp, ['u1', 'c1', 'p1'], 200, 'Product added to collection'],
    ['removeProduct', 'removeProduct', pp, ['u1', 'c1', 'p1'], 200, 'Product removed from collection'],
    ['getPublicCollections', 'getPublicCollections', pp, ['s1'], 200, 'Collections fetched'],
    ['getManageCollectionProducts', 'getManageCollectionProducts', pp, ['u1', 'c1'], 200, 'Collection products fetched'],
    ['getPublicCollectionProducts', 'getPublicCollectionProducts', pp, ['c1'], 200, 'Products fetched'],
  ]);
  authFails(cc, ['createCollection', 'getMyCollections', 'getCollectionById', 'updateCollection', 'deleteCollection', 'reorderCollections', 'addProduct', 'removeProduct', 'getManageCollectionProducts']);
  it('storeId is optional for create', async () => {
    await cc.createCollection(mkReq({ body: {} }), mkRes(), jest.fn());
    expect(svc(cs, 'createCollection')).toHaveBeenCalledWith('u1', {}, undefined);
  });
});

describe('requestsController', () => {
  const rp = { params: { id: 'r1', offerId: 'o1' } };
  run(rc, rs, [
    ['cancel', 'cancel', rp, ['u1', 'r1'], 200, 'Request cancelled'],
    ['withdrawOffer', 'withdrawOffer', rp, ['u1', 'r1', 'o1'], 200, 'Offer withdrawn'],
    ['acceptOffer', 'acceptOffer', rp, ['u1', 'r1', 'o1'], 200, 'Offer accepted'],
  ]);
  authFails(rc, ['create', 'getMyRequests', 'getMyOffers', 'cancel', 'submitOffer', 'withdrawOffer', 'acceptOffer']);
  paged(rc, rs, 'getOpenFeed', 'getOpenFeed', 'Open requests fetched', false);
  paged(rc, rs, 'getMyRequests', 'getMyRequests', 'My requests fetched', true);
  paged(rc, rs, 'getMyOffers', 'getMyOffers', 'My offers fetched', true);

  describe('create', () => {
    it('plain create', async () => {
      const res = mkRes();
      await rc.create(mkReq({ body: { t: 1 }, headers: { 'x-offline-op-id': 'op' } }), res, jest.fn());
      expect(svc(rs, 'create')).toHaveBeenCalledWith('u1', { t: 1 }, 'op', undefined, []);
      expect(res.status).toHaveBeenCalledWith(201);
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ message: 'Request created' }));
    });
    it('mixed-case header and null fallback', async () => {
      await rc.create(mkReq({ headers: { 'X-Offline-Op-Id': 'op3' } }), mkRes(), jest.fn());
      expect(svc(rs, 'create').mock.calls[0][2]).toBe('op3');
      await rc.create(mkReq(), mkRes(), jest.fn());
      expect(svc(rs, 'create').mock.calls[1][2]).toBeNull();
    });
    it('resolves direct images', async () => {
      (resolveDirectImageUploads as jest.Mock).mockResolvedValue([{ u: 1 }]);
      await rc.create(mkReq({ body: { directImagePublicIds: ['i1', 'i2'] } }), mkRes(), jest.fn());
      expect(resolveDirectImageUploads).toHaveBeenCalledWith('u1', 'requests', ['i1', 'i2']);
      expect(svc(rs, 'create').mock.calls[0].slice(3)).toEqual([[{ u: 1 }], ['i1', 'i2']]);
    });
    it('forwards service errors', async () => {
      const err = new Error('s'); svc(rs, 'create').mockRejectedValue(err);
      const next = jest.fn(); await rc.create(mkReq(), mkRes(), next);
      expect(next).toHaveBeenCalledWith(err);
    });
  });
  describe('getById', () => {
    it('passes the viewer id when authenticated', async () => {
      const res = mkRes();
      await rc.getById(mkReq({ params: { id: 'r1' }, user: { userId: 'v1' } }), res, jest.fn());
      expect(svc(rs, 'getById')).toHaveBeenCalledWith('r1', 'v1');
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ message: 'Request fetched' }));
    });
    it('anonymous viewer -> undefined', async () => {
      await rc.getById(mkReq({ params: { id: 'r1' } }), mkRes(), jest.fn());
      expect(svc(rs, 'getById')).toHaveBeenCalledWith('r1', undefined);
    });
    it('forwards errors', async () => {
      const err = new Error('nf'); svc(rs, 'getById').mockRejectedValue(err);
      const next = jest.fn(); await rc.getById(mkReq(), mkRes(), next);
      expect(next).toHaveBeenCalledWith(err);
    });
  });
  describe('submitOffer', () => {
    it('submits with the offline op id', async () => {
      const res = mkRes();
      await rc.submitOffer(mkReq({ params: { id: 'r1' }, body: { price: 5 }, headers: { 'x-offline-op-id': 'op' } }), res, jest.fn());
      expect(svc(rs, 'submitOffer')).toHaveBeenCalledWith('u1', 'r1', { price: 5 }, 'op');
      expect(res.status).toHaveBeenCalledWith(201);
    });
    it('mixed-case header and null', async () => {
      await rc.submitOffer(mkReq({ headers: { 'X-Offline-Op-Id': 'op4' } }), mkRes(), jest.fn());
      await rc.submitOffer(mkReq(), mkRes(), jest.fn());
      expect(svc(rs, 'submitOffer').mock.calls[0][3]).toBe('op4');
      expect(svc(rs, 'submitOffer').mock.calls[1][3]).toBeNull();
    });
    it('forwards errors', async () => {
      const err = new Error('e'); svc(rs, 'submitOffer').mockRejectedValue(err);
      const next = jest.fn(); await rc.submitOffer(mkReq(), mkRes(), next);
      expect(next).toHaveBeenCalledWith(err);
    });
  });
});
