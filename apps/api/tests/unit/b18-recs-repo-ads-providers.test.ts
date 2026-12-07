/** Coverage batch 18b: ad / provider / store recommendation repository leftovers (prisma mocked). */
const envMock: any = { recommendations: { coViewEnabled: true }, analytics: { queryTimeoutMs: 500 } };
jest.mock('../../src/config/env', () => ({ env: envMock }));
jest.mock('../../src/config/prisma', () => ({
  prisma: {
    $queryRaw: jest.fn(),
    ad: { findMany: jest.fn() },
    serviceProviderDetails: { findMany: jest.fn() },
    storeDetails: { findMany: jest.fn() },
  },
}));
jest.mock('../../src/shared/db/queryTimeout', () => ({ runWithQueryTimeout: jest.fn() }));
jest.mock('../../src/shared/observability/logger', () => ({ logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn() } }));

import { recommendationsRepository as A, serviceProviderRecommendationsRepository as SP, storeRecommendationsRepository as ST } from '../../src/modules/discovery/recommendations/recommendations.repository';
import { prisma } from '../../src/config/prisma';
import { runWithQueryTimeout } from '../../src/shared/db/queryTimeout';
import { logger } from '../../src/shared/observability/logger';

const raw = prisma.$queryRaw as jest.Mock;
const rt = runWithQueryTimeout as jest.Mock;
const adFind = (prisma as any).ad.findMany as jest.Mock;
const spFind = (prisma as any).serviceProviderDetails.findMany as jest.Mock;
const stFind = (prisma as any).storeDetails.findMany as jest.Mock;
const vals = (call: any[]) => call.slice(1).flatMap((v: any) => (v && v.values ? v.values : [v]));
const DAY = 86_400_000;

beforeEach(() => { jest.resetAllMocks(); envMock.recommendations.coViewEnabled = true; });

describe('ad repository leftovers', () => {
  it('findByIds: [] without querying', async () => {
    await expect(A.findByIds([])).resolves.toEqual([]);
    expect(adFind).not.toHaveBeenCalled();
  });
  it('findByIds preserves id order, drops missing', async () => {
    adFind.mockResolvedValue([{ id: 'b' }, { id: 'a' }]);
    await expect(A.findByIds(['a', 'zz', 'b'])).resolves.toEqual([{ id: 'a' }, { id: 'b' }]);
    expect(adFind.mock.calls[0][0].where).toEqual({ id: { in: ['a', 'zz', 'b'] } });
  });
  it('recentlyViewedCategoryIds merges viewed + browsed and drops nulls', async () => {
    raw.mockResolvedValueOnce([{ categoryId: 'v1' }, { categoryId: null }]).mockResolvedValueOnce([{ categoryId: 'b1' }, { categoryId: null }, { categoryId: 'b2' }]);
    await expect(A.recentlyViewedCategoryIds('u1')).resolves.toEqual(['v1', 'b1', 'b2']);
    expect(raw).toHaveBeenCalledTimes(2);
  });
  it('recentlyViewedCategoryIds -> [] with no rows', async () => {
    raw.mockResolvedValue([]);
    await expect(A.recentlyViewedCategoryIds('u1')).resolves.toEqual([]);
  });
  it('getAdCategoryInterest applies decay only to behavioural rows', async () => {
    raw.mockResolvedValueOnce([{ categoryId: 'old', signalWeight: 8, createdAt: new Date(Date.now() - 45 * DAY) }, { categoryId: 'new', signalWeight: 8, createdAt: new Date() }])
      .mockResolvedValueOnce([{ categoryId: 'old', signalWeight: 2, createdAt: new Date(Date.now() - 90 * DAY), applyDecay: false }])
      .mockResolvedValueOnce([]);
    const r = await A.getAdCategoryInterest('u1');
    expect(r).toEqual([{ categoryId: 'new', score: 8 }, { categoryId: 'old', score: 2 }]);
  });
  describe('findCoViewed', () => {
    const tx = { $queryRaw: jest.fn() };
    it('[] when disabled / empty id / limit 0', async () => {
      envMock.recommendations.coViewEnabled = false;
      await expect(A.findCoViewed('s', [], 5)).resolves.toEqual([]);
      envMock.recommendations.coViewEnabled = true;
      await expect(A.findCoViewed('', [], 5)).resolves.toEqual([]);
      await expect(A.findCoViewed('s', [], 0)).resolves.toEqual([]);
      expect(rt).not.toHaveBeenCalled();
    });
    it('queries AD affinities, filters excluded, hydrates only visible ads in projection order', async () => {
      rt.mockImplementation(async (fn: any) => { tx.$queryRaw.mockResolvedValue([{ relatedId: 'r2' }, { relatedId: 'r1' }, { relatedId: 'ex' }]); return fn(tx); });
      adFind.mockResolvedValue([{ id: 'r1' }, { id: 'r2' }]);
      const r = await A.findCoViewed('src', ['ex'], 99);
      expect(r).toEqual([{ id: 'r2' }, { id: 'r1' }]);
      expect(vals(tx.$queryRaw.mock.calls[0])).toEqual(expect.arrayContaining(['AD', 'src', 24]));
      const where = adFind.mock.calls[0][0].where;
      expect(where).toMatchObject({ id: { in: ['r2', 'r1'] }, status: 'ACTIVE', flaggedForReview: false, user: { isActive: true } });
      expect(where.sellerProfile).toEqual({ suspended: false, user: { isActive: true } });
    });
    it('[] when all related are excluded', async () => {
      rt.mockResolvedValue([{ relatedId: 'ex' }]);
      await expect(A.findCoViewed('s', ['ex'], 5)).resolves.toEqual([]);
      expect(adFind).not.toHaveBeenCalled();
    });
    it('swallows projection errors with a warning', async () => {
      rt.mockRejectedValue(new Error('missing mv'));
      await expect(A.findCoViewed('s', [], 5)).resolves.toEqual([]);
      expect(logger.warn).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ entityType: 'AD' }));
    });
  });
  describe('findTrending tiering', () => {
    const ad = (id: string, o: any = {}) => ({ id, views: 5, createdAt: new Date(Date.now() - 5 * DAY), city: 'X', isPinned: false, isFeatured: false, ...o });
    it('pinned beats featured beats plain regardless of views', async () => {
      adFind.mockResolvedValue([ad('plain', { views: 9999 }), ad('feat', { isFeatured: true }), ad('pin', { isPinned: true })]);
      const r = await A.findTrending([], 3);
      expect(r.map((x: any) => x.id)).toEqual(['pin', 'feat', 'plain']);
    });
    it('city match nudges equal ads', async () => {
      adFind.mockResolvedValue([ad('a'), ad('b', { city: 'Gaza' })]);
      const r = await A.findTrending([], 2, ' Gaza ');
      expect(r.map((x: any) => x.id)).toEqual(['b', 'a']);
    });
  });
});

describe('serviceProviderRecommendationsRepository', () => {
  it('findByIds: [] without querying', async () => {
    await expect(SP.findByIds([])).resolves.toEqual([]);
    expect(spFind).not.toHaveBeenCalled();
  });
  it('findByIds preserves order and drops missing', async () => {
    spFind.mockResolvedValue([{ id: 'b' }, { id: 'a' }]);
    await expect(SP.findByIds(['a', 'q', 'b'])).resolves.toEqual([{ id: 'a' }, { id: 'b' }]);
  });
  it('findRanked: [] when no ids match', async () => {
    raw.mockResolvedValue([]);
    await expect(SP.findRanked({ limit: 5 })).resolves.toEqual([]);
    expect(spFind).not.toHaveBeenCalled();
  });
  it('findRanked hydrates in ranked order and drops vanished ids', async () => {
    raw.mockResolvedValue([{ id: 'b' }, { id: 'gone' }, { id: 'a' }]);
    spFind.mockResolvedValue([{ id: 'a' }, { id: 'b' }]);
    await expect(SP.findRanked({ limit: 3 })).resolves.toEqual([{ id: 'b' }, { id: 'a' }]);
    expect(spFind.mock.calls[0][0].where).toEqual({ id: { in: ['b', 'gone', 'a'] } });
  });
  it('findRanked binds city (trimmed), interest categories and limit when provided', async () => {
    raw.mockResolvedValue([]);
    await SP.findRanked({ city: '  Gaza ', interestCategoryIds: ['c1', 'c2'], limit: 9 });
    const v = vals(raw.mock.calls[0]);
    expect(v).toEqual(expect.arrayContaining(['Gaza', 'c1', 'c2', 9]));
  });
  it.each([[undefined], [null], ['   ']])('findRanked ignores blank city %p', async city => {
    raw.mockResolvedValue([]);
    await SP.findRanked({ city, limit: 2 });
    expect(vals(raw.mock.calls[0])).not.toContain('Gaza');
  });
});

describe('storeRecommendationsRepository.findByIds', () => {
  it('[] without querying', async () => {
    await expect(ST.findByIds([])).resolves.toEqual([]);
    expect(stFind).not.toHaveBeenCalled();
  });
  it('preserves order and drops missing', async () => {
    stFind.mockResolvedValue([{ id: 'b' }, { id: 'a' }]);
    await expect(ST.findByIds(['a', 'x', 'b'])).resolves.toEqual([{ id: 'a' }, { id: 'b' }]);
    expect(stFind.mock.calls[0][0].where).toEqual({ id: { in: ['a', 'x', 'b'] } });
  });
});
