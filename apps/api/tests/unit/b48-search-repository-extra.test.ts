import { searchRepository as R } from '../../src/modules/discovery/search/search.repository';
import { prisma } from '../../src/config/prisma';

jest.mock('../../src/config/prisma', () => ({ prisma: { $queryRaw: jest.fn() } }));
const q: jest.Mock = prisma.$queryRaw as any;
const flat = (call: any[]): string => (call[0] as string[]).join('?');

beforeEach(() => { q.mockReset(); });

describe('search with geo, per type and sort', () => {
  it.each(['ads', 'products', 'stores', 'services', 'all'])('type=%s with lat/lng runs rows + count', async type => {
    q.mockResolvedValueOnce([{ id: '1' }]).mockResolvedValueOnce([{ count: 3n }]);
    const r = await R.search({ type, sort: 'relevance', radius: 5, lat: 31.5, lng: 34.4, q: 'phone' } as any);
    expect(r).toEqual({ rows: [{ id: '1' }], total: 3 });
    expect(q).toHaveBeenCalledTimes(2);
  });
  it.each(['newest', 'price_asc', 'price_desc', 'relevance'])('sort %s', async sort => {
    q.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    const r = await R.search({ type: 'all', sort, radius: 5 } as any, ['store']);
    expect(r).toEqual({ rows: [], total: 0 });
  });
  it('preferred types only affect relevance ordering', async () => {
    q.mockResolvedValue([]);
    await R.search({ type: 'ads', sort: 'relevance', radius: 5 } as any, ['ad', 'store']);
    await R.search({ type: 'ads', sort: 'newest', radius: 5 } as any, ['ad']);
    expect(q).toHaveBeenCalledTimes(4);
  });
  it('applies price, condition, city and category filters without throwing', async () => {
    q.mockResolvedValue([]);
    await R.search({ type: 'ads', sort: 'newest', radius: 5, minPrice: 1, maxPrice: 9, condition: 'NEW', city: 'Gaza', categoryId: 'c1' } as any);
    expect(q).toHaveBeenCalledTimes(2);
  });
  it('type=stores with a categoryId yields no branch and issues no SQL', async () => {
    const r = await R.search({ type: 'stores', sort: 'newest', radius: 5, categoryId: 'c1' } as any);
    expect(r).toEqual({ rows: [], total: 0 });
    expect(q).not.toHaveBeenCalled();
  });
  it('defaults total to 0 when the count query returns nothing', async () => {
    q.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    expect((await R.search({ type: 'ads', sort: 'newest', radius: 5 } as any)).total).toBe(0);
  });
});

describe('fetchRowsByIds', () => {
  it('returns [] with no ids and issues no SQL', async () => {
    await expect(R.fetchRowsByIds({ ads: [], products: [], stores: [], services: [] })).resolves.toEqual([]);
    expect(q).not.toHaveBeenCalled();
  });
  it('builds one hydration query across every entity type', async () => {
    q.mockResolvedValue([{ id: 'a1' }]);
    const r = await R.fetchRowsByIds({ ads: ['a1'], products: ['p1'], stores: ['s1'], services: ['v1'] });
    expect(r).toEqual([{ id: 'a1' }]);
    expect(q).toHaveBeenCalledTimes(1);
    expect(flat(q.mock.calls[0])).toContain('combined');
  });
  it('queries only the requested types', async () => {
    q.mockResolvedValue([]);
    await R.fetchRowsByIds({ ads: [], products: ['p1'], stores: [], services: [] });
    expect(q).toHaveBeenCalledTimes(1);
  });
});

describe('buildUrl', () => {
  it.each([['ad', '/ads/1'], ['product', '/products/1'], ['store', '/stores/1'], ['service', '/services/1']])('%s', (t, u) => {
    expect(R.buildUrl(t as any, '1')).toBe(u);
  });
});

describe('suggest', () => {
  it('uses the materialised index when fresh: entities first, deduped trends, 2 trend slots', async () => {
    q.mockResolvedValueOnce([{ is_fresh: true }])
      .mockResolvedValueOnce([{ display_value: 'e1' }, { display_value: 'e2' }, { display_value: 'e1' }, { display_value: 'e3' }])
      .mockResolvedValueOnce([{ display_value: 'e1' }, { display_value: 't1' }, { display_value: 't2' }, { display_value: 't3' }]);
    const r = await R.suggest('ph', 5);
    expect(r).toEqual(['e1', 'e2', 'e3', 't1', 't2']);
  });
  it('tiny limits stay entity-only', async () => {
    q.mockResolvedValueOnce([{ is_fresh: true }])
      .mockResolvedValueOnce([{ display_value: 'e1' }, { display_value: 'e2' }])
      .mockResolvedValueOnce([{ display_value: 't1' }]);
    expect(await R.suggest('ph', 2)).toEqual(['e1', 'e2']);
  });
  it('falls back to live queries when the index is stale', async () => {
    q.mockResolvedValueOnce([{ is_fresh: false }]).mockResolvedValue([]);
    const r = await R.suggest('ph');
    expect(Array.isArray(r)).toBe(true);
    expect(q.mock.calls.length).toBeGreaterThan(1);
  });
  it('falls back to live queries when the probe throws', async () => {
    q.mockRejectedValueOnce(new Error('relation missing')).mockResolvedValue([]);
    await expect(R.suggest('ph')).resolves.toEqual(expect.any(Array));
  });
  it('escapes LIKE wildcards in the prefix', async () => {
    q.mockResolvedValueOnce([{ is_fresh: true }]).mockResolvedValue([]);
    await R.suggest('50%_!');
    const vals = q.mock.calls[1].slice(1);
    expect(vals).toContain('50!%!_!!%');
  });
});
