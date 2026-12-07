/** Coverage batch 18a: product + service-listing recommendation repositories (prisma mocked). */
const envMock: any = { recommendations: { coViewEnabled: true }, analytics: { queryTimeoutMs: 1234 } };
jest.mock('../../src/config/env', () => ({ env: envMock }));
jest.mock('../../src/config/prisma', () => ({
  prisma: {
    $queryRaw: jest.fn(),
    product: { findMany: jest.fn() },
    serviceListing: { findMany: jest.fn() },
    favorite: { findMany: jest.fn() },
  },
}));
jest.mock('../../src/shared/db/queryTimeout', () => ({ runWithQueryTimeout: jest.fn() }));
jest.mock('../../src/shared/observability/logger', () => ({ logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn() } }));

import { productRecommendationsRepository as P, serviceListingRecommendationsRepository as S } from '../../src/modules/discovery/recommendations/recommendations.repository';
import { prisma } from '../../src/config/prisma';
import { runWithQueryTimeout } from '../../src/shared/db/queryTimeout';
import { logger } from '../../src/shared/observability/logger';

const raw = prisma.$queryRaw as jest.Mock;
const rt = runWithQueryTimeout as jest.Mock;
const fm = (k: 'product' | 'serviceListing' | 'favorite') => (prisma as any)[k].findMany as jest.Mock;
const DAY = 86_400_000;
const ago = (d: number) => new Date(Date.now() - d * DAY);

beforeEach(() => {
  jest.resetAllMocks();
  envMock.recommendations.coViewEnabled = true;
});

// [name, repo, model, entity key used in findCoViewed raw query, provider-relations city field]
const variants: [string, any, 'product' | 'serviceListing', string][] = [
  ['product', P, 'product', 'PRODUCT'],
  ['service', S, 'serviceListing', 'SERVICE_LISTING'],
];

describe.each(variants)('%s repository: id helpers', (_n, R, model) => {
  it('findByIds returns [] for no ids without querying', async () => {
    await expect(R.findByIds([])).resolves.toEqual([]);
    expect(fm(model)).not.toHaveBeenCalled();
  });
  it('findByIds preserves requested id order and drops missing rows', async () => {
    fm(model).mockResolvedValue([{ id: 'b' }, { id: 'a' }]);
    await expect(R.findByIds(['a', 'x', 'b'])).resolves.toEqual([{ id: 'a' }, { id: 'b' }]);
    expect(fm(model).mock.calls[0][0].where).toEqual({ id: { in: ['a', 'x', 'b'] } });
  });
  it('favoritedCategoryIds maps rows', async () => {
    raw.mockResolvedValue([{ categoryId: 'c1' }, { categoryId: 'c2' }]);
    await expect(R.favoritedCategoryIds('u1')).resolves.toEqual(['c1', 'c2']);
  });
  it('recentlyViewedCategoryIds drops null categories', async () => {
    raw.mockResolvedValue([{ categoryId: 'c1' }, { categoryId: null }, { categoryId: 'c2' }]);
    await expect(R.recentlyViewedCategoryIds('u1')).resolves.toEqual(['c1', 'c2']);
  });
  it('excludedIds merges owned and favorited ids with the newest-500 cap', async () => {
    fm(model).mockResolvedValue([{ id: 'o1' }, { id: 'o2' }]);
    fm('favorite').mockResolvedValue([{ entityId: 'f1' }]);
    await expect(R.excludedIds('u1')).resolves.toEqual(['o1', 'o2', 'f1']);
    expect(fm(model).mock.calls[0][0]).toMatchObject({ take: 500, orderBy: { createdAt: 'desc' } });
    expect(fm('favorite').mock.calls[0][0]).toMatchObject({ take: 500 });
    expect(fm('favorite').mock.calls[0][0].where.userId).toBe('u1');
  });
  it('excludedIds handles empty sources', async () => {
    fm(model).mockResolvedValue([]); fm('favorite').mockResolvedValue([]);
    await expect(R.excludedIds('u1')).resolves.toEqual([]);
  });
});

describe.each([['product', P, 'getProductCategoryInterest'], ['service', S, 'getServiceCategoryInterest']] as const)('%s category interest', (_n, R, fn) => {
  const call = (views: any[], created: any[], favs: any[]) => {
    raw.mockResolvedValueOnce(views).mockResolvedValueOnce(created).mockResolvedValueOnce(favs);
    return (R as any)[fn]('u1');
  };
  it('returns [] with no signals and runs three queries', async () => {
    await expect(call([], [], [])).resolves.toEqual([]);
    expect(raw).toHaveBeenCalledTimes(3);
  });
  it('applies the recency decay buckets (1, .85, .65, .4, then dropped)', async () => {
    const r = await call([
      { categoryId: 'd0', signalWeight: 10, createdAt: ago(1) },
      { categoryId: 'd5', signalWeight: 10, createdAt: ago(5) },
      { categoryId: 'd10', signalWeight: 10, createdAt: ago(10) },
      { categoryId: 'd20', signalWeight: 10, createdAt: ago(20) },
      { categoryId: 'd40', signalWeight: 10, createdAt: ago(40) },
    ], [], []);
    const m = Object.fromEntries(r.map((x: any) => [x.categoryId, x.score]));
    expect(m.d0).toBeCloseTo(10); expect(m.d5).toBeCloseTo(8.5); expect(m.d10).toBeCloseTo(6.5); expect(m.d20).toBeCloseTo(4);
    expect(m.d40).toBeUndefined();
    expect(r.map((x: any) => x.categoryId)).toEqual(['d0', 'd5', 'd10', 'd20']);
  });
  it('skips decay for created/favorite rows (applyDecay=false) and sums across sources', async () => {
    const r = await call(
      [{ categoryId: 'c', signalWeight: 1, createdAt: ago(1) }],
      [{ categoryId: 'c', signalWeight: 2, createdAt: ago(100), applyDecay: false }],
      [{ categoryId: 'c', signalWeight: 6, createdAt: ago(100), applyDecay: false }]
    );
    expect(r).toHaveLength(1);
    expect(r[0].score).toBeCloseTo(9);
  });
  it('ignores null categories and breaks score ties by category id', async () => {
    const r = await call([
      { categoryId: null, signalWeight: 9, createdAt: ago(0) },
      { categoryId: 'b', signalWeight: 2, createdAt: ago(0) },
      { categoryId: 'a', signalWeight: 2, createdAt: ago(0) },
    ], [], []);
    expect(r.map((x: any) => x.categoryId)).toEqual(['a', 'b']);
  });
});

describe.each(variants)('%s repository: findByWeightedCategories', (_n, R, model) => {
  it('returns [] when there are no weights', async () => {
    await expect(R.findByWeightedCategories([], [], 5)).resolves.toEqual([]);
    expect(raw).not.toHaveBeenCalled();
  });
  it('returns [] when the id query finds nothing', async () => {
    raw.mockResolvedValue([]);
    await expect(R.findByWeightedCategories([{ categoryId: 'c', weight: 1 }], [], 5)).resolves.toEqual([]);
    expect(fm(model)).not.toHaveBeenCalled();
  });
  it('hydrates in ranked order and drops ids that vanished', async () => {
    raw.mockResolvedValue([{ id: 'b' }, { id: 'gone' }, { id: 'a' }]);
    fm(model).mockResolvedValue([{ id: 'a' }, { id: 'b' }]);
    const r = await R.findByWeightedCategories([{ categoryId: 'c', weight: 2 }], ['x1', 'x2'], 3, '  Gaza  ');
    expect(r).toEqual([{ id: 'b' }, { id: 'a' }]);
    expect(fm(model).mock.calls[0][0].where).toEqual({ id: { in: ['b', 'gone', 'a'] } });
  });
  it.each([[undefined], [null], ['   '], ['Gaza']])('accepts city %p', async city => {
    raw.mockResolvedValue([{ id: 'a' }]); fm(model).mockResolvedValue([{ id: 'a' }]);
    await expect(R.findByWeightedCategories([{ categoryId: 'c', weight: 1 }], [], 1, city)).resolves.toEqual([{ id: 'a' }]);
  });
  it('binds the city and the limit into the query only when given', async () => {
    raw.mockResolvedValue([]);
    await R.findByWeightedCategories([{ categoryId: 'c', weight: 1 }], ['e1'], 7, ' Rafah ');
    const values = raw.mock.calls[0].slice(1).flatMap((v: any) => (v && v.values ? v.values : [v]));
    expect(values).toContain('Rafah'); expect(values).toContain(7); expect(values).toContain('e1');
    raw.mockClear(); raw.mockResolvedValue([]);
    await R.findByWeightedCategories([{ categoryId: 'c', weight: 1 }], [], 7);
    const v2 = raw.mock.calls[0].slice(1).flatMap((v: any) => (v && v.values ? v.values : [v]));
    expect(v2).not.toContain('Rafah');
  });
});

describe('product-only: followed stores', () => {
  it('adds followed-store boost values to the query', async () => {
    raw.mockResolvedValue([]);
    await P.findByWeightedCategories([{ categoryId: 'c', weight: 1 }], [], 4, null, ['s1', 's2']);
    const values = raw.mock.calls[0].slice(1).flatMap((v: any) => (v && v.values ? v.values : [v]));
    expect(values).toEqual(expect.arrayContaining(['s1', 's2']));
  });
});
describe('service-only: service type filter', () => {
  it('binds serviceTypeId when given', async () => {
    raw.mockResolvedValue([]);
    await S.findByWeightedCategories([{ categoryId: 'c', weight: 1 }], [], 4, null, 'type-9');
    const values = raw.mock.calls[0].slice(1).flatMap((v: any) => (v && v.values ? v.values : [v]));
    expect(values).toContain('type-9');
  });
});

describe.each(variants)('%s repository: findCoViewed', (_n, R, model, entity) => {
  const tx = { $queryRaw: jest.fn() };
  it('returns [] when co-view is disabled, id empty, or limit <= 0 (no db access)', async () => {
    envMock.recommendations.coViewEnabled = false;
    await expect(R.findCoViewed('src', [], 5)).resolves.toEqual([]);
    envMock.recommendations.coViewEnabled = true;
    await expect(R.findCoViewed('', [], 5)).resolves.toEqual([]);
    await expect(R.findCoViewed('src', [], 0)).resolves.toEqual([]);
    expect(rt).not.toHaveBeenCalled();
  });
  it('queries the projection with the env timeout, caps the limit at 24, and orders rows', async () => {
    rt.mockImplementation(async (fn: any, ms: number) => { tx.$queryRaw.mockResolvedValue([{ relatedId: 'r2' }, { relatedId: 'r1' }, { relatedId: 'ex' }]); return fn(tx); });
    fm(model).mockResolvedValue([{ id: 'r1' }, { id: 'r2' }]);
    const r = await R.findCoViewed('src', ['ex'], 100);
    expect(r).toEqual([{ id: 'r2' }, { id: 'r1' }]);
    expect(rt.mock.calls[0][1]).toBe(1234);
    const vals = tx.$queryRaw.mock.calls[0].slice(1);
    expect(vals).toEqual(expect.arrayContaining([entity, 'src', 24]));
    expect(fm(model).mock.calls[0][0].where.id).toEqual({ in: ['r2', 'r1'] });
    expect(fm(model).mock.calls[0][0].where.status).toBe('ACTIVE');
  });
  it('uses the given limit when under 24', async () => {
    rt.mockImplementation(async (fn: any) => { tx.$queryRaw.mockResolvedValue([]); return fn(tx); });
    await R.findCoViewed('src', [], 5);
    expect(tx.$queryRaw.mock.calls[0].slice(1)).toContain(5);
  });
  it('returns [] when every related id is excluded', async () => {
    rt.mockResolvedValue([{ relatedId: 'ex' }]);
    await expect(R.findCoViewed('src', ['ex'], 5)).resolves.toEqual([]);
    expect(fm(model)).not.toHaveBeenCalled();
  });
  it('falls back to [] and logs when the projection is unavailable', async () => {
    rt.mockRejectedValue(new Error('relation does not exist'));
    await expect(R.findCoViewed('src', [], 5)).resolves.toEqual([]);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('Co-view'), expect.objectContaining({ entityType: entity }));
  });
});
describe('service findCoViewed service type filter', () => {
  it('adds serviceTypeId to the hydrate query only when given', async () => {
    rt.mockResolvedValue([{ relatedId: 'r1' }]);
    fm('serviceListing').mockResolvedValue([{ id: 'r1' }]);
    await S.findCoViewed('src', [], 5, 'type-1');
    expect(fm('serviceListing').mock.calls[0][0].where.serviceTypeId).toBe('type-1');
    await S.findCoViewed('src', [], 5);
    expect(fm('serviceListing').mock.calls[1][0].where.serviceTypeId).toBeUndefined();
  });
});

describe('findTrending', () => {
  const prod = (id: string, views: number, days: number, city = 'A') => ({ id, views, createdAt: ago(days), store: { city } });
  const svcL = (id: string, views: number, days: number, cities: string[] = []) => ({ id, views, createdAt: ago(days), provider: { serviceAreaCities: cities } });

  it('product: merges both pools, dedupes, ranks views+recency and applies limit', async () => {
    fm('product').mockResolvedValueOnce([prod('hot', 1000, 1), prod('mid', 10, 10)]).mockResolvedValueOnce([prod('new', 0, 0), prod('hot', 1000, 1)]);
    const r = await P.findTrending([], 2);
    expect(r.map((x: any) => x.id)).toEqual(['hot', 'mid']);
    expect(r).toHaveLength(2);
  });
  it('product: exclusion ids go into the where clause only when present', async () => {
    fm('product').mockResolvedValue([]);
    await P.findTrending(['x'], 3);
    expect(fm('product').mock.calls[0][0].where.id).toEqual({ notIn: ['x'] });
    expect(fm('product').mock.calls[0][0].take).toBe(60);
    fm('product').mockClear(); fm('product').mockResolvedValue([]);
    await P.findTrending([], 3);
    expect(fm('product').mock.calls[0][0].where.id).toBeUndefined();
  });
  it('product: city match nudges equal candidates upward', async () => {
    const a = { id: 'a', views: 5, createdAt: ago(5), store: { city: 'X' } };
    const b = { id: 'b', views: 5, createdAt: ago(5), store: { city: 'Gaza' } };
    fm('product').mockResolvedValue([a, b]);
    expect((await P.findTrending([], 2, ' Gaza ')).map((x: any) => x.id)).toEqual(['b', 'a']);
    fm('product').mockResolvedValue([a, b]);
    expect((await P.findTrending([], 2, null)).map((x: any) => x.id)).toEqual(['a', 'b']);
  });
  it('ties break by createdAt then id', async () => {
    const t = ago(3);
    fm('product').mockResolvedValue([{ id: 'b', views: 1, createdAt: t, store: {} }, { id: 'a', views: 1, createdAt: t, store: {} }]);
    expect((await P.findTrending([], 5)).map((x: any) => x.id)).toEqual(['a', 'b']);
  });
  it('service: filters and ranks, with type and city', async () => {
    fm('serviceListing').mockResolvedValue([svcL('a', 5, 5, []), svcL('b', 5, 5, ['Gaza'])]);
    const r = await S.findTrending(['e'], 2, 'Gaza', 'type-1');
    expect(r.map((x: any) => x.id)).toEqual(['b', 'a']);
    const w = fm('serviceListing').mock.calls[0][0].where;
    expect(w.serviceTypeId).toBe('type-1'); expect(w.id).toEqual({ notIn: ['e'] });
  });
  it('service: no city/type/exclusions', async () => {
    fm('serviceListing').mockResolvedValue([svcL('a', 1, 1)]);
    const r = await S.findTrending([], 5);
    expect(r).toHaveLength(1);
    const w = fm('serviceListing').mock.calls[0][0].where;
    expect(w.serviceTypeId).toBeUndefined(); expect(w.id).toBeUndefined();
  });
});
