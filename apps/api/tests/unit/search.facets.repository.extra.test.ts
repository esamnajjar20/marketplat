import { searchFacetsRepository as repo, facetsFromAds, computePriceRangeFacets } from '../../src/modules/discovery/search/search.facets.repository';
import { prisma } from '../../src/config/prisma';

jest.mock('../../src/config/prisma', () => ({ prisma: { ad: { groupBy: jest.fn(), count: jest.fn() } } }));
const A: any = prisma.ad;
const q = (o: any = {}) => ({ type: 'all', radius: 10, ...o }) as any;

beforeEach(() => {
  jest.resetAllMocks();
  A.groupBy.mockResolvedValue([]);
  A.count.mockResolvedValue(0);
});
const wheres = (fn: jest.Mock) => fn.mock.calls.map(c => c[0].where);

describe('facetsFromAds filters', () => {
  it('always limits to active, non deleted ads', async () => {
    await facetsFromAds(q());
    for (const w of wheres(A.groupBy)) expect(w).toMatchObject({ status: 'ACTIVE', deletedAt: null });
    expect(wheres(A.count)[0]).toEqual({ status: 'ACTIVE', deletedAt: null });
  });
  it.each([[undefined], [''], ['   ']])('ignores blank q %p', async (s) => {
    await facetsFromAds(q({ q: s }));
    expect(wheres(A.count)[0].OR).toBeUndefined();
  });
  it('adds a text match on title and description', async () => {
    await facetsFromAds(q({ q: 'bike' }));
    expect(wheres(A.count)[0].OR).toEqual([{ title: { contains: 'bike', mode: 'insensitive' } }, { description: { contains: 'bike', mode: 'insensitive' } }]);
  });
  it.each([
    [{ minPrice: 5 }, { gte: 5 }], [{ maxPrice: 9 }, { lte: 9 }], [{ minPrice: 5, maxPrice: 9 }, { gte: 5, lte: 9 }], [{ minPrice: 0 }, { gte: 0 }],
  ])('price range %j', async (extra, price) => {
    await facetsFromAds(q(extra));
    expect(wheres(A.count)[0].price).toEqual(price);
  });
  it('no price filter by default', async () => {
    await facetsFromAds(q());
    expect(wheres(A.count)[0].price).toBeUndefined();
  });
  it.each([['condition', 'NEW'], ['categoryId', 'cat1'], ['city', 'غزة']])('applies %s', async (k, v) => {
    await facetsFromAds(q({ [k]: v }));
    expect(wheres(A.count)[0][k]).toBe(v);
  });
  it('excludes null conditions and categories in the grouped queries only', async () => {
    await facetsFromAds(q());
    const g = wheres(A.groupBy);
    expect(g[1].condition).toEqual({ not: null });
    expect(g[2].categoryId).toEqual({ not: null });
    expect(g[0].condition).toBeUndefined();
  });
  it('caps city and category facets to 20 and orders by count', async () => {
    await facetsFromAds(q());
    const [c, cond, cat] = A.groupBy.mock.calls.map((x: any) => x[0]);
    expect(c).toMatchObject({ by: ['city'], take: 20, orderBy: { _count: { city: 'desc' } } });
    expect(cat).toMatchObject({ by: ['categoryId'], take: 20 });
    expect(cond.take).toBeUndefined();
  });
});

describe('facetsFromAds results', () => {
  it('maps groups into buckets and drops empty values', async () => {
    A.groupBy
      .mockResolvedValueOnce([{ city: 'غزة', _count: { _all: 4 } }, { city: '', _count: { _all: 1 } }])
      .mockResolvedValueOnce([{ condition: 'NEW', _count: { _all: 2 } }, { condition: null, _count: { _all: 9 } }])
      .mockResolvedValueOnce([{ categoryId: 'c1', _count: { _all: 3 } }, { categoryId: null, _count: { _all: 9 } }]);
    A.count.mockResolvedValue(11);
    expect(await facetsFromAds(q())).toEqual({
      cities: [{ value: 'غزة', label: 'غزة', count: 4 }],
      conditions: [{ value: 'NEW', label: 'NEW', count: 2 }],
      categories: [{ value: 'c1', label: 'c1', count: 3 }],
      total: 11,
    });
  });
  it('empty database gives empty facets', async () => {
    expect(await facetsFromAds(q())).toEqual({ cities: [], conditions: [], categories: [], total: 0 });
  });
  it('propagates a database failure', async () => {
    A.groupBy.mockRejectedValue(new Error('db'));
    await expect(facetsFromAds(q())).rejects.toThrow('db');
  });
});

describe('computePriceRangeFacets', () => {
  it('returns the six presets in order, with any as a placeholder', async () => {
    A.count.mockResolvedValue(3);
    const out = await computePriceRangeFacets(q());
    expect(out.map(b => b.value)).toEqual(['any', '0-50', '50-100', '100-250', '250-500', '500+']);
    expect(out[0].count).toBe(-1);
    expect(out.slice(1).every(b => b.count === 3)).toBe(true);
    expect(A.count).toHaveBeenCalledTimes(5);
  });
  it('builds the bucket bounds', async () => {
    await computePriceRangeFacets(q());
    expect(wheres(A.count).map(w => w.price)).toEqual([{ lte: 50 }, { gte: 50, lte: 100 }, { gte: 100, lte: 250 }, { gte: 250, lte: 500 }, { gte: 500 }]);
  });
  it.each([['city', 'x'], ['categoryId', 'c'], ['condition', 'USED']])('carries %s into every bucket', async (k, v) => {
    await computePriceRangeFacets(q({ [k]: v }));
    for (const w of wheres(A.count)) expect(w[k]).toBe(v);
  });
  it('carries q into every bucket, but not a blank q', async () => {
    await computePriceRangeFacets(q({ q: ' ' }));
    for (const w of wheres(A.count)) expect(w.OR).toBeUndefined();
    A.count.mockClear();
    await computePriceRangeFacets(q({ q: 'tv' }));
    for (const w of wheres(A.count)) expect(w.OR).toHaveLength(2);
  });
});

describe('searchFacetsRepository.facets', () => {
  it('fills the any bucket with the overall total', async () => {
    A.count.mockResolvedValue(7);
    const out = await repo.facets(q());
    expect(out.total).toBe(7);
    expect(out.priceRanges[0]).toEqual({ value: 'any', label: 'أي سعر', count: 7 });
    expect(out.priceRanges).toHaveLength(6);
    expect(out).toMatchObject({ cities: [], conditions: [], categories: [] });
  });
});
