import { hyperdriveProbeController as H } from '../../src/modules/platform/admin/hyperdriveProbe.controller';
import { productsBulkController as B } from '../../src/modules/commerce/products/products-bulk.controller';
import { favoriteListsController as F } from '../../src/modules/engagement/favorites/favorite-lists.controller';
import { favoriteListsService } from '../../src/modules/engagement/favorites/favorite-lists.service';
import { prisma } from '../../src/config/prisma';
import { auditLog } from '../../src/shared/audit/auditLog';
import { requireStoreAccessForProducts } from '../../src/modules/commerce/stores/store-members.service';
import { streamCsvWithGoFallback } from '../../src/shared/go-worker/streamCsvWithFallback';
import { importProductInventoryCsv, streamStoreProductsCsv } from '../../src/modules/commerce/products/products-inventory-csv';
import { bulkUpdatePrices, getStaleProducts } from '../../src/modules/commerce/products/products-insights';
import { mkRes } from './_ctrl-helper';

jest.mock('../../src/config/prisma', () => ({ prisma: { platformSetting: { findUnique: jest.fn(), upsert: jest.fn() } } }));
jest.mock('../../src/shared/audit/auditLog', () => ({ auditLog: jest.fn() }));
jest.mock('../../src/modules/commerce/stores/store-members.service', () => ({ requireStoreAccessForProducts: jest.fn() }));
jest.mock('../../src/shared/go-worker/streamCsvWithFallback', () => ({ streamCsvWithGoFallback: jest.fn() }));
jest.mock('../../src/modules/commerce/products/products-inventory-csv', () => ({ importProductInventoryCsv: jest.fn(), streamStoreProductsCsv: jest.fn() }));
jest.mock('../../src/modules/commerce/products/products-insights', () => ({
  bulkPriceSchema: { parse: jest.fn((x: any) => x) },
  staleProductsQuerySchema: { parse: jest.fn((x: any) => x) },
  bulkUpdatePrices: jest.fn(),
  getStaleProducts: jest.fn(),
}));
jest.mock('../../src/modules/engagement/favorites/favorite-lists.service', () => ({
  favoriteListsService: { list: jest.fn(), create: jest.fn(), rename: jest.fn(), remove: jest.fn(), moveFavorite: jest.fn() },
}));

const P: any = prisma;
const U = { userId: 'u1' };
const mk = (o: any = {}) => ({ user: U, body: {}, query: {}, params: {}, headers: {}, ip: '1.2.3.4', ...o }) as any;
const CUID = 'cjld2cjxh0000qzrmn831i7rn';

beforeEach(() => jest.clearAllMocks());

describe('hyperdriveProbeController', () => {
  it('getSetting returns defaults + limits when nothing is stored', async () => {
    P.platformSetting.findUnique.mockResolvedValue(null);
    const res = mkRes();
    await H.getSetting(mk(), res, jest.fn());
    expect(res.json.mock.calls[0][0].data).toMatchObject({ enabled: true, maxSamples: 5, cooldownSeconds: 4, updatedAt: null, limits: expect.any(Object) });
  });
  it('getSetting normalizes stored junk and prints updatedAt', async () => {
    const d = new Date('2026-02-02T00:00:00Z');
    P.platformSetting.findUnique.mockResolvedValue({ value: { enabled: false, maxSamples: 999, cooldownSeconds: 10 }, updatedAt: d });
    const res = mkRes();
    await H.getSetting(mk(), res, jest.fn());
    expect(res.json.mock.calls[0][0].data).toMatchObject({ enabled: false, maxSamples: 5, cooldownSeconds: 10, updatedAt: d.toISOString() });
  });
  it('getSetting forwards DB errors', async () => {
    const e = new Error('db');
    P.platformSetting.findUnique.mockRejectedValue(e);
    const next = jest.fn();
    await H.getSetting(mk(), mkRes(), next);
    expect(next).toHaveBeenCalledWith(e);
  });
  it('setSetting needs authentication', async () => {
    const next = jest.fn();
    await H.setSetting(mk({ user: undefined }), mkRes(), next);
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 401 }));
    expect(P.platformSetting.upsert).not.toHaveBeenCalled();
  });
  it.each([[null], [[]], [{}], [{ nope: 1 }], [{ enabled: 'yes' }], [{ maxSamples: 6 }], [{ cooldownSeconds: 3 }], [{ maxSamples: 1.5 }]])('setSetting rejects bad patch %j with 400 and writes nothing', async body => {
    const res = mkRes();
    await H.setSetting(mk({ body }), res, jest.fn());
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json.mock.calls[0][0]).toMatchObject({ success: false });
    expect(P.platformSetting.upsert).not.toHaveBeenCalled();
    expect(auditLog).not.toHaveBeenCalled();
  });
  it('setSetting merges the patch over the stored value, audits before/after', async () => {
    P.platformSetting.findUnique.mockResolvedValue({ value: { enabled: true, maxSamples: 3, cooldownSeconds: 10 } });
    const upd = new Date('2026-03-03T00:00:00Z');
    P.platformSetting.upsert.mockResolvedValue({ updatedAt: upd });
    const res = mkRes();
    await H.setSetting(mk({ body: { enabled: false, maxSamples: 2 }, headers: { 'user-agent': 'UA' } }), res, jest.fn());
    const up = P.platformSetting.upsert.mock.calls[0][0];
    expect(up.update).toEqual({ value: { enabled: false, maxSamples: 2, cooldownSeconds: 10 }, updatedBy: 'u1' });
    expect(auditLog).toHaveBeenCalledWith(expect.objectContaining({
      event: 'ADMIN_HYPERDRIVE_PROBE_SETTINGS_CHANGED',
      userId: 'u1',
      userAgent: 'UA',
      details: { beforeEnabled: true, beforeMaxSamples: 3, beforeCooldownSeconds: 10, afterEnabled: false, afterMaxSamples: 2, afterCooldownSeconds: 10 },
    }));
    expect(res.json.mock.calls[0][0].data).toMatchObject({ enabled: false, updatedAt: upd.toISOString() });
  });
  it('setSetting without a stored row or UA header uses defaults / "unknown"', async () => {
    P.platformSetting.findUnique.mockResolvedValue(null);
    P.platformSetting.upsert.mockResolvedValue({ updatedAt: new Date() });
    await H.setSetting(mk({ body: { cooldownSeconds: 30 } }), mkRes(), jest.fn());
    expect((auditLog as jest.Mock).mock.calls[0][0].userAgent).toBe('unknown');
    expect((auditLog as jest.Mock).mock.calls[0][0].details.beforeMaxSamples).toBe(5);
  });
  it('setSetting forwards audit failure', async () => {
    P.platformSetting.findUnique.mockResolvedValue(null);
    P.platformSetting.upsert.mockResolvedValue({ updatedAt: new Date() });
    const e = new Error('audit');
    (auditLog as jest.Mock).mockRejectedValue(e);
    const next = jest.fn();
    await H.setSetting(mk({ body: { enabled: true } }), mkRes(), next);
    expect(next).toHaveBeenCalledWith(e);
  });
});

describe('productsBulkController', () => {
  it('exportCatalog: requires auth and storeId (blank trimmed)', async () => {
    const n1 = jest.fn(); await B.exportCatalog(mk({ user: undefined }), mkRes(), n1);
    expect(n1).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 401 }));
    for (const q of [{}, { storeId: '  ' }, { storeId: ['a'] }]) {
      const n = jest.fn(); await B.exportCatalog(mk({ query: q }), mkRes(), n);
      expect(n).toHaveBeenCalledWith(expect.objectContaining({ code: 'STORE_ID_REQUIRED' }));
    }
    expect(streamCsvWithGoFallback).not.toHaveBeenCalled();
  });
  it('exportCatalog streams through the Go fallback with the checked store id', async () => {
    (requireStoreAccessForProducts as jest.Mock).mockResolvedValue({ id: 'st1' });
    const res = mkRes();
    await B.exportCatalog(mk({ query: { storeId: ' st1 ' } }), res, jest.fn());
    expect(requireStoreAccessForProducts).toHaveBeenCalledWith('u1', 'manageProducts', 'st1');
    const arg = (streamCsvWithGoFallback as jest.Mock).mock.calls[0][0];
    expect(arg).toMatchObject({ jobName: 'seller-products-csv', filename: 'products.csv', query: { storeId: 'st1' }, response: res, timeoutMs: 540000 });
    await arg.runExpressFallback();
    expect(streamStoreProductsCsv).toHaveBeenCalledWith('st1');
  });
  it('exportCatalog forwards access denial and does not stream', async () => {
    const e = new Error('forbidden');
    (requireStoreAccessForProducts as jest.Mock).mockRejectedValue(e);
    const n = jest.fn();
    await B.exportCatalog(mk({ query: { storeId: 's' } }), mkRes(), n);
    expect(n).toHaveBeenCalledWith(e);
    expect(streamCsvWithGoFallback).not.toHaveBeenCalled();
  });
  it('staleProducts / bulkPrice success and errors', async () => {
    (getStaleProducts as jest.Mock).mockResolvedValue({ items: [] });
    (bulkUpdatePrices as jest.Mock).mockResolvedValue({ updated: 2 });
    const r1 = mkRes(); await B.staleProducts(mk({ query: { days: 5 } }), r1, jest.fn());
    expect(getStaleProducts).toHaveBeenCalledWith('u1', { days: 5 });
    expect(r1.json.mock.calls[0][0].message).toBe('Stale products fetched');
    const r2 = mkRes(); await B.bulkPrice(mk({ body: { x: 1 } }), r2, jest.fn());
    expect(bulkUpdatePrices).toHaveBeenCalledWith('u1', { x: 1 });
    expect(r2.json.mock.calls[0][0].data).toEqual({ updated: 2 });
    const e = new Error('x');
    (getStaleProducts as jest.Mock).mockRejectedValue(e); (bulkUpdatePrices as jest.Mock).mockRejectedValue(e);
    const n = jest.fn();
    await B.staleProducts(mk(), mkRes(), n); await B.bulkPrice(mk(), mkRes(), n);
    expect(n).toHaveBeenCalledTimes(2);
    for (const h of [B.staleProducts, B.bulkPrice]) {
      const nn = jest.fn(); await h(mk({ user: undefined }), mkRes(), nn);
      expect(nn).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 401 }));
    }
  });
  it('importInventory validates storeId and a text body', async () => {
    const n0 = jest.fn(); await B.importInventory(mk({ user: undefined }), mkRes(), n0);
    expect(n0).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 401 }));
    const n1 = jest.fn(); await B.importInventory(mk({ body: 'csv' }), mkRes(), n1);
    expect(n1).toHaveBeenCalledWith(expect.objectContaining({ code: 'STORE_ID_REQUIRED' }));
    const n2 = jest.fn(); await B.importInventory(mk({ query: { storeId: 's' }, body: { not: 'csv' } }), mkRes(), n2);
    expect(n2).toHaveBeenCalledWith(expect.objectContaining({ code: 'PRODUCT_IMPORT_CSV_BODY_REQUIRED' }));
    expect(importProductInventoryCsv).not.toHaveBeenCalled();
  });
  it('importInventory runs the import', async () => {
    (importProductInventoryCsv as jest.Mock).mockResolvedValue({ created: 3 });
    const res = mkRes();
    await B.importInventory(mk({ query: { storeId: ' s ' }, body: 'a,b' }), res, jest.fn());
    expect(importProductInventoryCsv).toHaveBeenCalledWith('u1', 's', 'a,b');
    expect(res.json.mock.calls[0][0].data).toEqual({ created: 3 });
    const e = new Error('imp');
    (importProductInventoryCsv as jest.Mock).mockRejectedValue(e);
    const n = jest.fn(); await B.importInventory(mk({ query: { storeId: 's' }, body: 'x' }), mkRes(), n);
    expect(n).toHaveBeenCalledWith(e);
  });
});

describe('favoriteListsController', () => {
  const S: any = favoriteListsService;
  it('list', async () => {
    S.list.mockResolvedValue([1]);
    const res = mkRes(); await F.list(mk(), res, jest.fn());
    expect(res.json.mock.calls[0][0]).toMatchObject({ message: 'Favorite lists fetched', data: [1] });
  });
  it('create validates the name (1-40 chars)', async () => {
    S.create.mockResolvedValue({ id: 'l' });
    const res = mkRes(); await F.create(mk({ body: { name: 'Best' } }), res, jest.fn());
    expect(S.create).toHaveBeenCalledWith('u1', 'Best');
    expect(res.status).toHaveBeenCalledWith(201);
    for (const name of ['', 'x'.repeat(41), 5, undefined]) {
      const n = jest.fn(); await F.create(mk({ body: { name } }), mkRes(), n);
      expect(n).toHaveBeenCalledWith(expect.objectContaining({ name: 'ZodError' }));
    }
    expect(S.create).toHaveBeenCalledTimes(1);
  });
  it('create accepts a 40 char name', async () => {
    S.create.mockResolvedValue({});
    await F.create(mk({ body: { name: 'x'.repeat(40) } }), mkRes(), jest.fn());
    expect(S.create).toHaveBeenCalled();
  });
  it('rename validates listId cuid and name', async () => {
    S.rename.mockResolvedValue({ id: 'l' });
    const res = mkRes(); await F.rename(mk({ params: { listId: CUID }, body: { name: 'N' } }), res, jest.fn());
    expect(S.rename).toHaveBeenCalledWith('u1', CUID, 'N');
    const n1 = jest.fn(); await F.rename(mk({ params: { listId: 'bad' }, body: { name: 'N' } }), mkRes(), n1);
    const n2 = jest.fn(); await F.rename(mk({ params: { listId: CUID }, body: { name: '' } }), mkRes(), n2);
    expect(n1).toHaveBeenCalledWith(expect.objectContaining({ name: 'ZodError' }));
    expect(n2).toHaveBeenCalledWith(expect.objectContaining({ name: 'ZodError' }));
  });
  it('remove', async () => {
    S.remove.mockResolvedValue(undefined);
    const res = mkRes(); await F.remove(mk({ params: { listId: CUID } }), res, jest.fn());
    expect(S.remove).toHaveBeenCalledWith('u1', CUID);
    expect(res.json.mock.calls[0][0]).toMatchObject({ message: 'List deleted' });
    const n = jest.fn(); await F.remove(mk({ params: { listId: 'x' } }), mkRes(), n);
    expect(n).toHaveBeenCalledWith(expect.objectContaining({ name: 'ZodError' }));
  });
  it('moveFavorite accepts a cuid or null listId only', async () => {
    S.moveFavorite.mockResolvedValue({ id: 'f' });
    await F.moveFavorite(mk({ params: { favoriteId: CUID }, body: { listId: null } }), mkRes(), jest.fn());
    expect(S.moveFavorite).toHaveBeenLastCalledWith('u1', CUID, null);
    await F.moveFavorite(mk({ params: { favoriteId: CUID }, body: { listId: CUID } }), mkRes(), jest.fn());
    expect(S.moveFavorite).toHaveBeenLastCalledWith('u1', CUID, CUID);
    for (const body of [{ listId: 'nope' }, {}]) {
      const n = jest.fn(); await F.moveFavorite(mk({ params: { favoriteId: CUID }, body }), mkRes(), n);
      expect(n).toHaveBeenCalledWith(expect.objectContaining({ name: 'ZodError' }));
    }
    const n2 = jest.fn(); await F.moveFavorite(mk({ params: { favoriteId: 'bad' }, body: { listId: null } }), mkRes(), n2);
    expect(n2).toHaveBeenCalledWith(expect.objectContaining({ name: 'ZodError' }));
  });
  it.each(['list', 'create', 'rename', 'remove', 'moveFavorite'])('%s forwards 401 and service errors', async h => {
    const n = jest.fn(); await (F as any)[h](mk({ user: undefined }), mkRes(), n);
    expect(n).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 401 }));
    const e = new Error('svc');
    Object.values(S).forEach((f: any) => f.mockRejectedValue(e));
    const n2 = jest.fn();
    await (F as any)[h](mk({ params: { listId: CUID, favoriteId: CUID }, body: { name: 'N', listId: null } }), mkRes(), n2);
    expect(n2).toHaveBeenCalledWith(e);
  });
});
