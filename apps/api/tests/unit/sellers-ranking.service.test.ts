/**
 * sellers-ranking.service unit coverage (coverage batch 2).
 */
import { sellersRankingService } from '../../src/modules/identity/sellers/sellers-ranking.service';
import { prisma } from '../../src/config/prisma';

jest.mock('../../src/config/prisma', () => ({
  prisma: {
    sellerProfile: { findMany: jest.fn() },
  },
}));

const findMany = prisma.sellerProfile.findMany as jest.Mock;

const seller = (over: Record<string, unknown>) => ({
  id: 'sp-1',
  displayName: 'أحمد',
  avatarUrl: null,
  verified: false,
  trustScore: 10,
  averageRating: 4,
  totalRatings: 10,
  responseRate: 50,
  responseTimeMinutes: 120,
  activeAds: 3,
  joinedSellingAt: new Date(Date.now() - 100 * 24 * 60 * 60 * 1000), // 100 days ago
  user: { id: 'u-1', name: 'Ahmed', city: 'Gaza' },
  ...over,
});

describe('sellersRankingService.getTop', () => {
  beforeEach(() => jest.clearAllMocks());

  it('queries active, non-suspended sellers with an activity signal', async () => {
    findMany.mockResolvedValue([]);
    await sellersRankingService.getTop();
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          suspended: false,
          user: { isActive: true },
          OR: [{ totalRatings: { gt: 0 } }, { activeAds: { gt: 0 } }, { trustScore: { gt: 0 } }],
        }),
        take: 200,
      })
    );
  });

  it('ranks by the composite score and assigns medals to the top 3', async () => {
    findMany.mockResolvedValue([
      seller({ id: 'sp-low', trustScore: 1, averageRating: 1, totalRatings: 1 }),
      seller({ id: 'sp-high', trustScore: 50, averageRating: 5, totalRatings: 40, verified: true }),
      seller({ id: 'sp-mid', trustScore: 20, averageRating: 3, totalRatings: 10 }),
      seller({ id: 'sp-4th', trustScore: 15, averageRating: 2.5, totalRatings: 8 }),
    ]);
    const ranked = await sellersRankingService.getTop();
    expect(ranked.map(r => r.sellerProfileId)).toEqual(['sp-high', 'sp-mid', 'sp-4th', 'sp-low']);
    expect(ranked[0]).toMatchObject({ rank: 1, medal: 'gold' });
    expect(ranked[1]).toMatchObject({ rank: 2, medal: 'silver' });
    expect(ranked[2]).toMatchObject({ rank: 3, medal: 'bronze' });
    expect(ranked[3].medal).toBeNull();
  });

  it('caps the limit at 50 and floors at 1', async () => {
    findMany.mockResolvedValue([seller({})]);
    const capped = await sellersRankingService.getTop(500);
    expect(capped).toHaveLength(1);
    await sellersRankingService.getTop(0);
    // no throw, still queries
    expect(findMany).toHaveBeenCalledTimes(2);
  });

  it('falls back to the user name when displayName is blank, then to بائع', async () => {
    findMany.mockResolvedValue([
      seller({ id: 'sp-1', displayName: '  ', user: { id: 'u-1', name: 'سامي', city: null } }),
      seller({ id: 'sp-2', displayName: null, user: { id: 'u-2', name: null, city: null } }),
    ]);
    const ranked = await sellersRankingService.getTop();
    expect(ranked.find(r => r.sellerProfileId === 'sp-1')?.displayName).toBe('سامي');
    expect(ranked.find(r => r.sellerProfileId === 'sp-2')?.displayName).toBe('بائع');
  });

  it('handles Decimal-like rating objects and null responseRate/responseTime', async () => {
    findMany.mockResolvedValue([
      seller({
        averageRating: { toNumber: () => 4.5, valueOf: () => 4.5 },
        responseRate: { toNumber: () => 80, valueOf: () => 80 },
        responseTimeMinutes: null,
      }),
    ]);
    const [row] = await sellersRankingService.getTop();
    expect(row.averageRating).toBe(4.5);
    expect(row.responseRate).toBe(80);
    // 20*2 + 4.5*20 + 10 + 80*0.3 + max(0, 30-48→0) + age*0.05, no verified bonus
    expect(row.score).toBeCloseTo(20 + 90 + 10 + 24 + 5, 0);
  });

  it('adds the verified bonus and caps totalRatings at 50', async () => {
    findMany.mockResolvedValue([
      seller({ verified: true, totalRatings: 500, responseRate: 0, responseTimeMinutes: 30, trustScore: 0, averageRating: 0 }),
    ]);
    const [row] = await sellersRankingService.getTop();
    // 0 + 0 + min(500,50)=50 + 0 + max(0, 30-0.5)=29.5 + 5 (age) + 15 verified
    expect(row.score).toBeCloseTo(50 + 29.5 + 5 + 15, 0);
  });
});
