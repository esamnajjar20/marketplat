/**
 * Regression coverage: POST /ads/:id/republish must enforce the same store
 * gate as createAd when the source ad was published under a store.
 *
 * Bug: the clone was created with `storeId: source.storeId` and no store
 * check at all. createAd requires owner-or-manageAds membership and an
 * ACTIVE store at publish time, but republish only checked
 * `source.userId === userId`. A member whose store access was revoked (or
 * whose store was later blocked by moderation) could keep publishing fresh
 * ACTIVE ads under that store by cloning their old SOLD/DELETED/EXPIRED
 * ads, even though canManageAd already blocked them from editing those
 * same ads.
 */
import { adsRepublishService } from '../../src/modules/classifieds/ads/ads-republish.service';
import { sellersService } from '../../src/modules/identity/sellers/sellers.service';
import { adsRepository } from '../../src/modules/classifieds/ads/ads.repository';
import { requireStoreAccess } from '../../src/modules/commerce/stores/store-members.service';
import { ForbiddenError } from '../../src/shared/errors/ForbiddenError';
import { prisma } from '../../src/config/prisma';

jest.mock('../../src/config/prisma', () => ({
  prisma: {
    ad: { findUnique: jest.fn(), count: jest.fn() },
    storeDetails: { findUnique: jest.fn() },
    $transaction: jest.fn(),
  },
}));
jest.mock('../../src/modules/identity/sellers/sellers.service', () => ({
  sellersService: { ensureSellerProfileForAdCreation: jest.fn() },
}));
jest.mock('../../src/modules/classifieds/ads/ads.repository', () => ({
  adsRepository: { countActiveByUserId: jest.fn() },
}));
jest.mock('../../src/modules/commerce/stores/store-members.service', () => ({
  requireStoreAccess: jest.fn(),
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
const storeDetails = prisma.storeDetails as unknown as { findUnique: jest.Mock };
const $transaction = prisma.$transaction as jest.Mock;
const ensureProfile = sellersService.ensureSellerProfileForAdCreation as jest.Mock;
const countActive = adsRepository.countActiveByUserId as jest.Mock;
const requireStoreAccessMock = requireStoreAccess as jest.Mock;

const storeSourceAd = (over: Record<string, unknown> = {}) => ({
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
  storeId: 'store-1',
  ...over,
});

const activeStore = (over: Record<string, unknown> = {}) => ({
  id: 'store-1',
  status: 'ACTIVE',
  sellerProfile: { userId: 'store-owner' },
  ...over,
});

describe('adsRepublishService.republish store gate', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    ensureProfile.mockResolvedValue({ id: 'sp1' });
    ad.count.mockResolvedValue(0);
    countActive.mockResolvedValue(0);
    $transaction.mockImplementation(async (cb: (tx: unknown) => unknown) =>
      cb({
        ad: {
          create: jest
            .fn()
            .mockResolvedValue({ id: 'new1', title: 'سيارة للبيع', city: 'غزة', userId: 'u1' }),
        },
        $queryRaw: jest.fn().mockResolvedValue([{ snapshotAt: new Date('2026-01-01') }]),
        outboxEvent: { create: jest.fn().mockResolvedValue({}) },
      })
    );
  });

  it('rejects cloning a store ad when the creator no longer has manageAds access', async () => {
    ad.findUnique.mockResolvedValue(storeSourceAd());
    storeDetails.findUnique.mockResolvedValue(activeStore()); // owned by someone else
    requireStoreAccessMock.mockRejectedValue(new ForbiddenError('no', 'NOT_A_STORE_MEMBER'));

    await expect(adsRepublishService.republish('u1', 'src1')).rejects.toMatchObject({
      code: 'NOT_YOUR_STORE',
    });
    expect($transaction).not.toHaveBeenCalled();
  });

  it('rejects cloning a store ad when the store is no longer ACTIVE', async () => {
    ad.findUnique.mockResolvedValue(storeSourceAd({ userId: 'store-owner' }));
    storeDetails.findUnique.mockResolvedValue(activeStore({ status: 'BLOCKED' }));

    await expect(adsRepublishService.republish('store-owner', 'src1')).rejects.toMatchObject({
      code: 'STORE_NOT_ACTIVE',
    });
    expect($transaction).not.toHaveBeenCalled();
  });

  it('still republishes a store ad for a member in good standing (store ACTIVE)', async () => {
    ad.findUnique.mockResolvedValue(storeSourceAd());
    storeDetails.findUnique.mockResolvedValue(activeStore());
    requireStoreAccessMock.mockResolvedValue({ role: 'EDITOR' });

    const created = await adsRepublishService.republish('u1', 'src1');
    expect(created).toMatchObject({ id: 'new1' });
    expect(requireStoreAccessMock).toHaveBeenCalledWith('u1', 'store-1', 'manageAds');
  });
});
