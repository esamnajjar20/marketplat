/**
 * ads-republish.service unit coverage (coverage batch 4).
 */
import { adsRepublishService } from '../../src/modules/classifieds/ads/ads-republish.service';
import { sellersService } from '../../src/modules/identity/sellers/sellers.service';
import { adsRepository } from '../../src/modules/classifieds/ads/ads.repository';
import { fraudService } from '../../src/modules/trust/fraud';
import { activityService } from '../../src/modules/engagement/activity';
import { invalidateCache } from '../../src/shared/cache/serverCacheInvalidation';
import { prisma } from '../../src/config/prisma';

jest.mock('../../src/config/prisma', () => ({
  prisma: {
    ad: { findUnique: jest.fn(), count: jest.fn() },
    $transaction: jest.fn(),
  },
}));
jest.mock('../../src/modules/identity/sellers/sellers.service', () => ({
  sellersService: { ensureSellerProfileForAdCreation: jest.fn() },
}));
jest.mock('../../src/modules/classifieds/ads/ads.repository', () => ({
  adsRepository: { countActiveByUserId: jest.fn() },
}));
jest.mock('../../src/shared/locks/adLock', () => ({
  withUserAdCreationLock: (_userId: string, cb: () => unknown) => cb(),
}));
jest.mock('../../src/shared/cache/serverCacheInvalidation', () => ({
  invalidateCache: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../src/modules/engagement/activity', () => ({
  activityService: { record: jest.fn() },
  activityTemplates: { adCreated: jest.fn().mockReturnValue({ type: 'AD_CREATED' }) },
}));
jest.mock('../../src/modules/trust/fraud', () => ({
  fraudService: { scoreAd: jest.fn().mockResolvedValue({}) },
}));
jest.mock('../../src/shared/jobs/failedBackgroundTasks', () => ({ recordFailedTask: jest.fn() }));
jest.mock('../../src/shared/jobs/backgroundTask', () => ({ reportBackgroundFailure: jest.fn() }));
jest.mock('../../src/shared/observability/logger', () => ({
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() },
}));
jest.mock('../../src/config/env', () => ({ env: { ads: { maxPerUser: 20 } } }));

const ad = prisma.ad as unknown as { findUnique: jest.Mock; count: jest.Mock };
const $transaction = prisma.$transaction as jest.Mock;
const ensureProfile = sellersService.ensureSellerProfileForAdCreation as jest.Mock;
const countActive = adsRepository.countActiveByUserId as jest.Mock;

const sourceAd = (over: Record<string, unknown> = {}) => ({
  id: 'src1',
  userId: 'u1',
  title: 'سيارة للبيع',
  description: 'وصف',
  price: 5000,
  images: ['a.jpg'],
  city: 'غزة',
  latitude: null,
  longitude: null,
  condition: 'USED',
  isNegotiable: true,
  status: 'SOLD',
  updatedAt: new Date(Date.now() - 48 * 60 * 60 * 1000), // closed 48h ago
  categoryId: 'c1',
  storeId: null,
  ...over,
});

describe('adsRepublishService.republish', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    ensureProfile.mockResolvedValue({ id: 'sp1' });
    ad.count.mockResolvedValue(0);
    countActive.mockResolvedValue(0);
    $transaction.mockImplementation(async (cb: (tx: unknown) => unknown) =>
      cb({
        ad: { create: jest.fn().mockResolvedValue({ id: 'new1', title: 'سيارة للبيع', city: 'غزة', userId: 'u1' }) },
        $queryRaw: jest.fn().mockResolvedValue([{ snapshotAt: new Date('2026-01-01') }]),
        outboxEvent: { create: jest.fn().mockResolvedValue({}) },
      })
    );
  });

  it('creates a fresh ACTIVE clone and runs the post-commit side effects', async () => {
    ad.findUnique.mockResolvedValue(sourceAd());
    const created = await adsRepublishService.republish('u1', 'src1');
    expect(created.id).toBe('new1');
    const tx = await $transaction.mock.calls[0][0]({
      ad: { create: jest.fn().mockResolvedValue({}) },
      $queryRaw: jest.fn().mockResolvedValue([{ snapshotAt: new Date() }]),
      outboxEvent: { create: jest.fn().mockResolvedValue({}) },
    });
    expect(tx).toBeDefined();
    expect(invalidateCache).toHaveBeenCalledWith('ads', expect.objectContaining({ strength: 'soft' }));
    expect(activityService.record).toHaveBeenCalled();
    expect(fraudService.scoreAd).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'new1', userId: 'u1' })
    );
  });

  it('hides missing ads and other people\'s ads behind AD_NOT_FOUND', async () => {
    ad.findUnique.mockResolvedValue(null);
    await expect(adsRepublishService.republish('u1', 'x')).rejects.toMatchObject({
      code: 'AD_NOT_FOUND',
    });

    ad.findUnique.mockResolvedValue(sourceAd({ userId: 'someone-else', status: 'ACTIVE' }));
    await expect(adsRepublishService.republish('u1', 'src1')).rejects.toMatchObject({
      code: 'AD_NOT_FOUND',
    });

    // non-active ad owned by someone else: explicit 403
    ad.findUnique.mockResolvedValue(sourceAd({ userId: 'someone-else' }));
    await expect(adsRepublishService.republish('u1', 'src1')).rejects.toMatchObject({
      code: 'NOT_YOUR_AD',
    });
  });

  it('rejects republishing an ad that is still ACTIVE or in a wrong status', async () => {
    ad.findUnique.mockResolvedValue(sourceAd({ status: 'ACTIVE' }));
    await expect(adsRepublishService.republish('u1', 'src1')).rejects.toMatchObject({
      code: 'AD_STILL_ACTIVE',
    });

    ad.findUnique.mockResolvedValue(sourceAd({ status: 'PENDING_REVIEW' }));
    await expect(adsRepublishService.republish('u1', 'src1')).rejects.toMatchObject({
      code: 'AD_NOT_REPUBLISHABLE',
    });
  });

  it('rejects a source with no images', async () => {
    ad.findUnique.mockResolvedValue(sourceAd({ images: [] }));
    await expect(adsRepublishService.republish('u1', 'src1')).rejects.toMatchObject({
      code: 'AD_NO_IMAGES',
    });
  });

  it('enforces the same-title cooldown and the daily create cap', async () => {
    ad.findUnique.mockResolvedValue(sourceAd());
    ad.count.mockResolvedValueOnce(1); // same title today
    await expect(adsRepublishService.republish('u1', 'src1')).rejects.toMatchObject({
      code: 'REPUBLISH_COOLDOWN',
    });

    ad.count.mockReset();
    ad.count.mockResolvedValueOnce(0).mockResolvedValueOnce(10); // 10 >= 5*2
    await expect(adsRepublishService.republish('u1', 'src1')).rejects.toMatchObject({
      code: 'REPUBLISH_DAILY_LIMIT',
    });
  });

  it('enforces the 12-hour cooldown after SOLD, but not after EXPIRED', async () => {
    ad.findUnique.mockResolvedValue(
      sourceAd({ status: 'SOLD', updatedAt: new Date(Date.now() - 2 * 60 * 60 * 1000) })
    );
    await expect(adsRepublishService.republish('u1', 'src1')).rejects.toMatchObject({
      code: 'REPUBLISH_TOO_SOON',
    });

    ad.findUnique.mockResolvedValue(
      sourceAd({ status: 'EXPIRED', updatedAt: new Date(Date.now() - 2 * 60 * 60 * 1000) })
    );
    const created = await adsRepublishService.republish('u1', 'src1');
    expect(created.id).toBe('new1');
  });

  it('enforces the maxPerUser active-ads cap inside the lock', async () => {
    ad.findUnique.mockResolvedValue(sourceAd());
    countActive.mockResolvedValue(20);
    await expect(adsRepublishService.republish('u1', 'src1')).rejects.toMatchObject({
      code: 'AD_LIMIT_REACHED',
    });
    expect($transaction).not.toHaveBeenCalled();
  });

  it('fails when the database clock cannot be read', async () => {
    ad.findUnique.mockResolvedValue(sourceAd());
    $transaction.mockImplementation(async (cb: (tx: unknown) => unknown) =>
      cb({
        ad: { create: jest.fn().mockResolvedValue({ id: 'new1' }) },
        $queryRaw: jest.fn().mockResolvedValue([]),
        outboxEvent: { create: jest.fn() },
      })
    );
    await expect(adsRepublishService.republish('u1', 'src1')).rejects.toThrow('snapshot');
  });
});
