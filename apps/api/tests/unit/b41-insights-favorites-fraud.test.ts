import {
  getStaleProducts, bulkUpdatePrices, suggestedDiscountPercent, computeNewPrice,
  staleProductsQuerySchema, bulkPriceSchema,
} from '../../src/modules/commerce/products/products-insights';
import { prisma } from '../../src/config/prisma';
import { requireStoreAccessForProducts } from '../../src/modules/commerce/stores/store-members.service';
import { productsService } from '../../src/modules/commerce/products/products.service';
import { favoritesController as FC } from '../../src/modules/engagement/favorites/favorites.controller';
import { favoritesService } from '../../src/modules/engagement/favorites/favorites.service';
import { fraudController as XC } from '../../src/modules/trust/fraud/fraud.controller';
import { fraudService } from '../../src/modules/trust/fraud/fraud.service';
import { fraudMonitorService } from '../../src/modules/trust/fraud/fraud-monitor.service';
import { AppError } from '../../src/shared/errors/AppError';
import { mkRes } from './_ctrl-helper';

jest.mock('../../src/config/prisma', () => ({ prisma: { product: { findMany: jest.fn() } } }));
jest.mock('../../src/modules/commerce/stores/store-members.service', () => ({ requireStoreAccessForProducts: jest.fn() }));
jest.mock('../../src/modules/commerce/products/products.service', () => ({ productsService: { updateProduct: jest.fn() } }));
jest.mock('../../src/modules/engagement/favorites/favorites.validation', () => require('./_ctrl-helper').schemaMock());
jest.mock('../../src/modules/engagement/favorites/favorites.service', () => ({
  favoritesService: new Proxy({}, { get: (t: any, k: any) => (t[k] ??= jest.fn()) }),
}));
jest.mock('../../src/modules/trust/fraud/fraud.validation', () => require('./_ctrl-helper').schemaMock());
jest.mock('../../src/modules/trust/fraud/fraud.service', () => ({
  fraudService: new Proxy({}, { get: (t: any, k: any) => (t[k] ??= jest.fn()) }),
}));
jest.mock('../../src/modules/trust/fraud/fraud-monitor.service', () => ({
  fraudMonitorService: { scan: jest.fn(), getHistory: jest.fn() },
}));

const P: any = prisma;
const DAY = 86_400_000;

describe('suggestedDiscountPercent / computeNewPrice', () => {
  it.each([[0, 10], [59, 10], [60, 15], [89, 15], [90, 20], [400, 20]])('idle %i days -> %i%%', (d, p) => {
    expect(suggestedDiscountPercent(d)).toBe(p);
  });
  it.each([
    [100, 'PERCENT', 10, 110], [100, 'PERCENT', -25, 75], [19.99, 'PERCENT', 33, 26.59],
    [100, 'AMOUNT', 5.5, 105.5], [100, 'AMOUNT', -150, -50], [0.1, 'AMOUNT', 0.2, 0.3],
  ] as const)('%d %s %d -> %d', (p, m, v, e) => {
    expect(computeNewPrice(p, m, v)).toBe(e);
  });
});

describe('schemas', () => {
  it('stale query: defaults and bounds', () => {
    expect(staleProductsQuerySchema.parse({ query: { storeId: 's' } }).query).toMatchObject({ days: 30, limit: 100 });
    expect(staleProductsQuerySchema.parse({ query: { storeId: 's', days: '90', limit: '5' } }).query).toMatchObject({ days: 90, limit: 5 });
    for (const q of [{ storeId: '' }, { storeId: 's', days: 6 }, { storeId: 's', days: 366 }, { storeId: 's', limit: 0 }, { storeId: 's', limit: 201 }, { storeId: 's', days: 7.5 }]) {
      expect(staleProductsQuerySchema.safeParse({ query: q }).success).toBe(false);
    }
  });
  it('bulk price body rules', () => {
    const ok = { storeId: 's', productIds: ['a'], mode: 'PERCENT', value: 10 };
    expect(bulkPriceSchema.parse({ body: ok }).body.dryRun).toBe(false);
    const bad = [
      { ...ok, value: 0 }, { ...ok, value: -90 }, { ...ok, value: 501 }, { ...ok, productIds: [] },
      { ...ok, productIds: Array.from({ length: 251 }, (_, i) => `p${i}`) }, { ...ok, mode: 'X' }, { ...ok, value: Infinity },
    ];
    for (const b of bad) expect(bulkPriceSchema.safeParse({ body: b }).success).toBe(false);
    expect(bulkPriceSchema.safeParse({ body: { ...ok, value: 500 } }).success).toBe(true);
    expect(bulkPriceSchema.safeParse({ body: { ...ok, value: -89.9 } }).success).toBe(true);
    expect(bulkPriceSchema.safeParse({ body: { ...ok, mode: 'AMOUNT', value: -1000 } }).success).toBe(true);
  });
});

describe('getStaleProducts', () => {
  beforeEach(() => { jest.clearAllMocks(); (requireStoreAccessForProducts as jest.Mock).mockResolvedValue({ id: 'st1' }); });
  it('scopes by store access, window and limit, and builds suggestions', async () => {
    const now = Date.now();
    P.product.findMany.mockResolvedValue([
      { id: 'a', name: 'A', images: ['i1'], price: '100.00', discountPrice: '80', stockQuantity: 3, createdAt: new Date(now - 100 * DAY), saleItems: [] },
      { id: 'b', name: 'B', images: [], price: 19.99, discountPrice: null, stockQuantity: 0, createdAt: new Date(now - 200 * DAY), saleItems: [{ createdAt: new Date(now - 65 * DAY) }] },
      { id: 'c', name: 'C', images: ['x'], price: 50, discountPrice: null, stockQuantity: 1, createdAt: new Date(now - 40 * DAY), saleItems: [] },
    ]);
    const res = await getStaleProducts('u1', { storeId: 'st1', days: 30, limit: 7 });
    expect(requireStoreAccessForProducts).toHaveBeenCalledWith('u1', 'manageProducts', 'st1');
    const q = P.product.findMany.mock.calls[0][0];
    expect(q.where).toMatchObject({ storeId: 'st1', status: 'ACTIVE' });
    expect(q.take).toBe(7);
    expect(Math.round((now - q.where.createdAt.lte.getTime()) / DAY)).toBe(30);
    expect(res).toMatchObject({ storeId: 'st1', days: 30, total: 3 });
    const [a, b, c] = res.items;
    expect(a).toMatchObject({ id: 'a', image: 'i1', price: 100, discountPrice: 80, lastSoldAt: null, idleDays: 100, suggestedDiscountPercent: 20, suggestedPrice: 80 });
    expect(b).toMatchObject({ image: null, discountPrice: null, idleDays: 65, suggestedDiscountPercent: 15, suggestedPrice: 16.99 });
    expect(b.lastSoldAt).toBeInstanceOf(Date);
    expect(c).toMatchObject({ idleDays: 40, suggestedDiscountPercent: 10, suggestedPrice: 45 });
  });
  it('empty result and access denial', async () => {
    P.product.findMany.mockResolvedValue([]);
    await expect(getStaleProducts('u1', { storeId: 'st1', days: 30, limit: 10 })).resolves.toMatchObject({ total: 0, items: [] });
    (requireStoreAccessForProducts as jest.Mock).mockRejectedValue(new Error('denied'));
    await expect(getStaleProducts('u1', { storeId: 'x', days: 30, limit: 10 })).rejects.toThrow('denied');
  });
});

describe('bulkUpdatePrices', () => {
  const input = (o: any = {}) => ({ storeId: 'st1', productIds: ['a', 'b'], mode: 'PERCENT' as const, value: 10, dryRun: false, ...o });
  const prods = (o: any[] = []) => [
    { id: 'a', name: 'A', price: '100', discountPrice: null, ...o[0] },
    { id: 'b', name: 'B', price: '50', discountPrice: '40', ...o[1] },
  ];
  beforeEach(() => { jest.clearAllMocks(); (requireStoreAccessForProducts as jest.Mock).mockResolvedValue({ id: 'st1' }); });

  it('rejects when any product is outside the store / deleted (nothing changed)', async () => {
    P.product.findMany.mockResolvedValue([prods()[0]]);
    await expect(bulkUpdatePrices('u1', input())).rejects.toMatchObject({ code: 'BULK_PRICE_PRODUCTS_OUTSIDE_STORE' });
    expect(productsService.updateProduct).not.toHaveBeenCalled();
  });
  it('dedupes product ids before the lookup', async () => {
    P.product.findMany.mockResolvedValue(prods());
    await bulkUpdatePrices('u1', input({ productIds: ['a', 'b', 'a'], dryRun: true }));
    expect(P.product.findMany.mock.calls[0][0].where).toMatchObject({ storeId: 'st1', id: { in: ['a', 'b'] }, status: { not: 'DELETED' } });
  });
  it('rejects a change that makes any price non-positive and lists the ids', async () => {
    P.product.findMany.mockResolvedValue(prods());
    await expect(bulkUpdatePrices('u1', input({ mode: 'AMOUNT', value: -60 }))).rejects.toMatchObject({ code: 'BULK_PRICE_NON_POSITIVE', meta: { productIds: ['b'] } });
    expect(productsService.updateProduct).not.toHaveBeenCalled();
  });
  it('dry run returns the preview and writes nothing; a discount at or above the new price is cleared', async () => {
    P.product.findMany.mockResolvedValue(prods([{}, { discountPrice: '40' }]));
    const res: any = await bulkUpdatePrices('u1', input({ dryRun: true, value: -20 }));
    expect(res).toMatchObject({ dryRun: true, updated: 0, failed: 0, failures: [] });
    expect(res.items[0]).toMatchObject({ oldPrice: 100, newPrice: 80, discountPrice: null, clearsDiscount: false, valid: true });
    expect(res.items[1]).toMatchObject({ newPrice: 40, discountPrice: null, clearsDiscount: true });
    expect(productsService.updateProduct).not.toHaveBeenCalled();
  });
  it('keeps a discount that is still below the new price', async () => {
    P.product.findMany.mockResolvedValue(prods());
    const res: any = await bulkUpdatePrices('u1', input({ dryRun: true }));
    expect(res.items[1]).toMatchObject({ newPrice: 55, discountPrice: 40, clearsDiscount: false });
  });
  it('applies each update through productsService, clearing discounts only where needed', async () => {
    P.product.findMany.mockResolvedValue(prods([{}, { discountPrice: '60' }]));
    (productsService.updateProduct as jest.Mock).mockResolvedValue({});
    const res: any = await bulkUpdatePrices('u1', input({ value: 10 }));
    expect(productsService.updateProduct).toHaveBeenCalledWith('u1', 'a', { price: 110 });
    expect(productsService.updateProduct).toHaveBeenCalledWith('u1', 'b', { price: 55, discountPrice: null });
    expect(res).toMatchObject({ dryRun: false, updated: 2, failed: 0 });
  });
  it('partial failure: operational errors keep their (truncated) message, others are masked', async () => {
    P.product.findMany.mockResolvedValue(prods());
    (productsService.updateProduct as jest.Mock)
      .mockRejectedValueOnce(new AppError('x'.repeat(300), 400))
      .mockRejectedValueOnce(new Error('secret db detail'));
    const res: any = await bulkUpdatePrices('u1', input());
    expect(res.updated).toBe(0);
    expect(res.failed).toBe(2);
    expect(res.failures[0]).toEqual({ productId: 'a', message: 'x'.repeat(240) });
    expect(res.failures[1]).toEqual({ productId: 'b', message: 'The product could not be updated.' });
  });
  it('store access denial stops everything', async () => {
    (requireStoreAccessForProducts as jest.Mock).mockRejectedValue(new Error('denied'));
    await expect(bulkUpdatePrices('u1', input())).rejects.toThrow('denied');
    expect(P.product.findMany).not.toHaveBeenCalled();
  });
});

const mk = (o: any = {}) => ({ user: { userId: 'u1' }, body: {}, query: {}, params: { adId: 'ad1', entityType: 'product', entityId: 'e1', id: 's1' }, ...o }) as any;

describe('favoritesController', () => {
  const S: any = favoritesService;
  beforeEach(() => { jest.clearAllMocks(); Object.values(S).forEach((f: any) => f.mockReset()); });

  it('setFavoriteState validates the boolean and saves', async () => {
    S.setFavoriteState.mockResolvedValue({ favorited: true });
    const res = mkRes(); await FC.setFavoriteState(mk({ body: { favorited: true } }), res, jest.fn());
    expect(S.setFavoriteState).toHaveBeenCalledWith('u1', 'ad1', true);
    expect(res.json.mock.calls[0][0].message).toBe('Favorite state saved');
    for (const body of [{}, { favorited: 'true' }, { favorited: 1 }, undefined]) {
      const r = mkRes(); await FC.setFavoriteState(mk({ body }), r, jest.fn());
      expect(r.status).toHaveBeenCalledWith(400);
      expect(r.json).toHaveBeenCalledWith({ success: false, message: 'favorited must be a boolean.' });
    }
    expect(S.setFavoriteState).toHaveBeenCalledTimes(1);
  });
  it('setFavoriteEntityState validates the boolean and saves', async () => {
    S.setFavoriteEntityState.mockResolvedValue({});
    const res = mkRes(); await FC.setFavoriteEntityState(mk({ body: { favorited: false } }), res, jest.fn());
    expect(S.setFavoriteEntityState).toHaveBeenCalledWith('u1', 'product', 'e1', false);
    const r = mkRes(); await FC.setFavoriteEntityState(mk({ body: {} }), r, jest.fn());
    expect(r.status).toHaveBeenCalledWith(400);
    expect(S.setFavoriteEntityState).toHaveBeenCalledTimes(1);
  });
  it.each([['added', 'Ad saved to favorites'], ['removed', 'Ad removed from favorites']])('toggleFavorite %s', async (action, msg) => {
    S.toggleFavorite.mockResolvedValue({ action });
    const res = mkRes(); await FC.toggleFavorite(mk(), res, jest.fn());
    expect(S.toggleFavorite).toHaveBeenCalledWith('u1', 'ad1');
    expect(res.json.mock.calls[0][0].message).toBe(msg);
  });
  it.each([['added', 'Added to favorites'], ['removed', 'Removed from favorites']])('toggleFavoriteEntity %s', async (action, msg) => {
    S.toggleFavoriteEntity.mockResolvedValue({ action });
    const res = mkRes(); await FC.toggleFavoriteEntity(mk(), res, jest.fn());
    expect(S.toggleFavoriteEntity).toHaveBeenCalledWith('u1', 'product', 'e1');
    expect(res.json.mock.calls[0][0].message).toBe(msg);
  });
  it('getMyFavorites paginates', async () => {
    S.getMyFavorites.mockResolvedValue({ items: [1], meta: { total: 1 } });
    const res = mkRes(); await FC.getMyFavorites(mk(), res, jest.fn());
    expect(res.json.mock.calls[0][0]).toMatchObject({ data: [1], meta: { pagination: { total: 1 } } });
  });
  it('check endpoints report isFavorited', async () => {
    S.isFavorited.mockResolvedValue(true); S.isFavoritedEntity.mockResolvedValue(false);
    const r1 = mkRes(); await FC.checkFavorited(mk(), r1, jest.fn());
    expect(r1.json.mock.calls[0][0].data).toEqual({ isFavorited: true });
    const r2 = mkRes(); await FC.checkFavoritedEntity(mk(), r2, jest.fn());
    expect(S.isFavoritedEntity).toHaveBeenCalledWith('u1', 'product', 'e1');
    expect(r2.json.mock.calls[0][0].data).toEqual({ isFavorited: false });
  });
  const all = ['setFavoriteState', 'toggleFavorite', 'setFavoriteEntityState', 'toggleFavoriteEntity', 'getMyFavorites', 'checkFavorited', 'checkFavoritedEntity'];
  it.each(all)('%s forwards 401 and service errors', async h => {
    const n = jest.fn(); await (FC as any)[h](mk({ user: undefined }), mkRes(), n);
    expect(n).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 401 }));
    const e = new Error('svc'); Object.values(S).forEach((f: any) => f.mockRejectedValue(e));
    const n2 = jest.fn(); await (FC as any)[h](mk({ body: { favorited: true } }), mkRes(), n2);
    expect(n2).toHaveBeenCalledWith(e);
  });
});

describe('fraudController', () => {
  const S: any = fraudService;
  beforeEach(() => { jest.clearAllMocks(); Object.values(S).forEach((f: any) => f.mockReset()); (fraudMonitorService.scan as jest.Mock).mockReset(); (fraudMonitorService.getHistory as jest.Mock).mockReset(); });

  it('runMonitorScan accepts only an empty object', async () => {
    (fraudMonitorService.scan as jest.Mock).mockResolvedValue({ findingCount: 0 });
    const res = mkRes(); await XC.runMonitorScan(mk({ body: {} }), res, jest.fn());
    expect(res.json.mock.calls[0][0]).toMatchObject({ message: 'Fraud monitor scan completed', data: { findingCount: 0 } });
    for (const body of [{ a: 1 }, [], null, undefined, 'x']) {
      const n = jest.fn(); await XC.runMonitorScan(mk({ body }), mkRes(), n);
      expect(n).toHaveBeenCalledWith(expect.objectContaining({ code: 'INVALID_FRAUD_MONITOR_REQUEST' }));
    }
    expect(fraudMonitorService.scan).toHaveBeenCalledTimes(1);
  });
  it('runMonitorScan / getMonitorHistory forward errors; history success', async () => {
    const e = new Error('scan');
    (fraudMonitorService.scan as jest.Mock).mockRejectedValue(e);
    const n = jest.fn(); await XC.runMonitorScan(mk(), mkRes(), n);
    expect(n).toHaveBeenCalledWith(e);
    (fraudMonitorService.getHistory as jest.Mock).mockResolvedValue({ runs: [] });
    const res = mkRes(); await XC.getMonitorHistory(mk(), res, jest.fn());
    expect(res.json.mock.calls[0][0]).toMatchObject({ message: 'Fraud monitor history fetched', data: { runs: [] } });
    (fraudMonitorService.getHistory as jest.Mock).mockRejectedValue(e);
    const n2 = jest.fn(); await XC.getMonitorHistory(mk(), mkRes(), n2);
    expect(n2).toHaveBeenCalledWith(e);
  });
  it.each([['getFlaggedAds', 'getFlaggedAds', 'Flagged ads fetched'], ['getSignals', 'getSignals', 'Fraud signals fetched']])('%s paginates', async (h, fn, msg) => {
    S[fn].mockResolvedValue({ items: [1], meta: { total: 1 } });
    const res = mkRes(); await (XC as any)[h](mk(), res, jest.fn());
    expect(res.json.mock.calls[0][0]).toMatchObject({ message: msg, data: [1], meta: { pagination: { total: 1 } } });
  });
  it('reviewSignal / clearAdFlag / manualFlag act as the admin', async () => {
    S.reviewSignal.mockResolvedValue({ id: 's1' });
    const r1 = mkRes(); await XC.reviewSignal(mk(), r1, jest.fn());
    expect(S.reviewSignal).toHaveBeenCalledWith('s1', 'u1');
    expect(r1.json.mock.calls[0][0].message).toBe('Fraud signal reviewed');
    const r2 = mkRes(); await XC.clearAdFlag(mk(), r2, jest.fn());
    expect(S.clearAdFlag).toHaveBeenCalledWith('ad1', 'u1');
    expect(r2.json.mock.calls[0][0].message).toBe('Ad flag cleared');
    const r3 = mkRes(); await XC.manualFlag(mk({ body: { reason: 'r' } }), r3, jest.fn());
    expect(S.manualFlag).toHaveBeenCalledWith('ad1', { reason: 'r' }, 'u1');
    expect(r3.json.mock.calls[0][0].message).toBe('Ad flagged for review');
  });
  it.each(['reviewSignal', 'clearAdFlag', 'manualFlag'])('%s forwards 401 and does not act', async h => {
    const n = jest.fn(); await (XC as any)[h](mk({ user: undefined }), mkRes(), n);
    expect(n).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 401 }));
    expect(S.reviewSignal).not.toHaveBeenCalled(); expect(S.clearAdFlag).not.toHaveBeenCalled(); expect(S.manualFlag).not.toHaveBeenCalled();
  });
  it.each(['getFlaggedAds', 'getSignals', 'reviewSignal', 'clearAdFlag', 'manualFlag'])('%s forwards service errors', async h => {
    const e = new Error('svc'); Object.values(S).forEach((f: any) => f.mockRejectedValue(e));
    const n = jest.fn(); await (XC as any)[h](mk(), mkRes(), n);
    expect(n).toHaveBeenCalledWith(e);
  });
});
