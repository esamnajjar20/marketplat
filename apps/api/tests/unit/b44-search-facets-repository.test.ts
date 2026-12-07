import { facetsFromAds, computePriceRangeFacets, searchFacetsRepository as R } from '../../src/modules/discovery/search/search.facets.repository';
import { prisma } from '../../src/config/prisma';

jest.mock('../../src/config/prisma', () => ({ prisma: { ad: { groupBy: jest.fn(), count: jest.fn() } } }));
const ad: any = (prisma as any).ad;

beforeEach(() => {
  ad.groupBy.mockReset(); ad.count.mockReset();
  ad.groupBy.mockResolvedValue([]); ad.count.mockResolvedValue(0);
});

describe('facetsFromAds', () => {
  it('base where: ACTIVE and not deleted; no optional filters', async () => {
    await facetsFromAds({} as any);
    const w = ad.groupBy.mock.calls[0][0].where;
    expect(w).toEqual({ status: 'ACTIVE', deletedAt: null });
    expect(ad.count).toHaveBeenCalledWith({ where: w });
  });
  it('applies q, price bounds, condition, category and city', async () => {
    await facetsFromAds({ q: ' phone ', minPrice: 10, maxPrice: 99, condition: 'NEW', categoryId: 'c', city: 'Gaza' } as any);
    const w = ad.count.mock.calls[0][0].where;
    expect(w.OR).toEqual([{ title: { contains: ' phone ', mode: 'insensitive' } }, { description: { contains: ' phone ', mode: 'insensitive' } }]);
    expect(w).toMatchObject({ price: { gte: 10, lte: 99 }, condition: 'NEW', categoryId: 'c', city: 'Gaza' });
  });
  it('supports a single price bound, zero included, and ignores blank q', async () => {
    await facetsFromAds({ q: '  ', minPrice: 0 } as any);
    expect(ad.count.mock.calls[0][0].where.price).toEqual({ gte: 0 });
    expect('OR' in ad.count.mock.calls[0][0].where).toBe(false);
    await facetsFromAds({ maxPrice: 5 } as any);
    expect(ad.count.mock.calls[1][0].where.price).toEqual({ lte: 5 });
  });
  it('runs the four aggregations with null filters and top-20 caps', async () => {
    await facetsFromAds({} as any);
    const [city, cond, cat] = ad.groupBy.mock.calls.map((c: any) => c[0]);
    expect(city).toMatchObject({ by: ['city'], take: 20, orderBy: { _count: { city: 'desc' } } });
    expect(cond.where.condition).toEqual({ not: null }); expect(cond.take).toBeUndefined();
    expect(cat).toMatchObject({ by: ['categoryId'], take: 20 }); expect(cat.where.categoryId).toEqual({ not: null });
  });
  it('maps groups to buckets and drops empty/null values', async () => {
    ad.groupBy
      .mockResolvedValueOnce([{ city: 'A', _count: { _all: 3 } }, { city: '', _count: { _all: 1 } }])
      .mockResolvedValueOnce([{ condition: 'NEW', _count: { _all: 2 } }, { condition: null, _count: { _all: 9 } }])
      .mockResolvedValueOnce([{ categoryId: 'c1', _count: { _all: 4 } }, { categoryId: null, _count: { _all: 5 } }]);
    ad.count.mockResolvedValue(7);
    await expect(facetsFromAds({} as any)).resolves.toEqual({
      cities: [{ value: 'A', label: 'A', count: 3 }],
      conditions: [{ value: 'NEW', label: 'NEW', count: 2 }],
      categories: [{ value: 'c1', label: 'c1', count: 4 }],
      total: 7,
    });
  });
});

describe('computePriceRangeFacets', () => {
  it('returns six buckets, "any" as -1 placeholder, no DB call for it', async () => {
    ad.count.mockImplementation(async ({ where }: any) => (where.price.gte ?? 0) + 1);
    const r = await computePriceRangeFacets({} as any);
    expect(r.map(b => b.value)).toEqual(['any', '0-50', '50-100', '100-250', '250-500', '500+']);
    expect(r[0].count).toBe(-1);
    expect(ad.count).toHaveBeenCalledTimes(5);
    expect(r.map(b => b.count)).toEqual([-1, 1, 51, 101, 251, 501]);
  });
  it('bucket bounds: open-ended low and high', async () => {
    await computePriceRangeFacets({} as any);
    const prices = ad.count.mock.calls.map((c: any) => c[0].where.price);
    expect(prices[0]).toEqual({ lte: 50 }); expect(prices[1]).toEqual({ gte: 50, lte: 100 }); expect(prices[4]).toEqual({ gte: 500 });
  });
  it('carries q, city, category and condition into every bucket', async () => {
    await computePriceRangeFacets({ q: 'x', city: 'C', categoryId: 'k', condition: 'USED' } as any);
    for (const [{ where }] of ad.count.mock.calls) {
      expect(where).toMatchObject({ status: 'ACTIVE', deletedAt: null, city: 'C', categoryId: 'k', condition: 'USED' });
      expect(where.OR).toHaveLength(2);
    }
  });
  it('ignores blank q', async () => {
    await computePriceRangeFacets({ q: '   ' } as any);
    expect('OR' in ad.count.mock.calls[0][0].where).toBe(false);
  });
});

describe('searchFacetsRepository.facets', () => {
  it('merges core facets and fills the "any" bucket with the total', async () => {
    ad.groupBy.mockResolvedValue([]);
    ad.count.mockResolvedValue(12);
    const r = await R.facets({} as any);
    expect(r.total).toBe(12);
    expect(r.priceRanges[0]).toEqual({ value: 'any', label: 'أي سعر', count: 12 });
    expect(r.priceRanges).toHaveLength(6);
    expect(r.priceRanges[1].count).toBe(12);
    expect(r).toMatchObject({ cities: [], conditions: [], categories: [] });
  });
});
