/**
 * ads-pin.service unit coverage (coverage batch 4).
 */
import { adsPinService } from '../../src/modules/classifieds/ads/ads-pin.service';
import { invalidateCache } from '../../src/shared/cache/serverCacheInvalidation';
import { prisma } from '../../src/config/prisma';

jest.mock('../../src/config/prisma', () => ({
  prisma: {
    ad: { findUnique: jest.fn(), findUniqueOrThrow: jest.fn(), update: jest.fn() },
    $transaction: jest.fn(),
  },
}));
jest.mock('../../src/shared/cache/serverCacheInvalidation', () => ({
  invalidateCache: jest.fn().mockResolvedValue(undefined),
}));

const ad = prisma.ad as unknown as {
  findUnique: jest.Mock;
  findUniqueOrThrow: jest.Mock;
  update: jest.Mock;
};
const $transaction = prisma.$transaction as jest.Mock;

const adRow = (over: Record<string, unknown> = {}) => ({
  id: 'a1',
  userId: 'u1',
  status: 'ACTIVE',
  isPinned: false,
  pinnedByAdmin: false,
  city: 'غزة',
  ...over,
});

describe('adsPinService.setPinned', () => {
  beforeEach(() => jest.clearAllMocks());

  it('404s on missing or deleted ads and 403s on other people\'s ads', async () => {
    ad.findUnique.mockResolvedValue(null);
    await expect(adsPinService.setPinned('u1', 'a1', true)).rejects.toMatchObject({
      code: 'AD_NOT_FOUND',
    });
    ad.findUnique.mockResolvedValue(adRow({ status: 'DELETED' }));
    await expect(adsPinService.setPinned('u1', 'a1', true)).rejects.toMatchObject({
      code: 'AD_NOT_FOUND',
    });
    ad.findUnique.mockResolvedValue(adRow({ userId: 'u2' }));
    await expect(adsPinService.setPinned('u1', 'a1', true)).rejects.toMatchObject({
      code: 'NOT_YOUR_AD',
    });
  });

  it('only ACTIVE ads can be pinned', async () => {
    ad.findUnique.mockResolvedValue(adRow({ status: 'SOLD' }));
    await expect(adsPinService.setPinned('u1', 'a1', true)).rejects.toMatchObject({
      code: 'AD_NOT_ACTIVE',
    });
  });

  it('pinning clears the seller\'s other pins in one serialized transaction', async () => {
    ad.findUnique.mockResolvedValue(adRow());
    const updateMany = jest.fn().mockResolvedValue({ count: 1 });
    const txUpdate = jest.fn().mockResolvedValue({});
    $transaction.mockImplementation(async (cb: (tx: unknown) => unknown) =>
      cb({ ad: { updateMany, update: txUpdate } })
    );
    ad.findUniqueOrThrow.mockResolvedValue(adRow({ isPinned: true }));

    const result = await adsPinService.setPinned('u1', 'a1', true);
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ userId: 'u1', isPinned: true, pinnedByAdmin: false }),
      })
    );
    expect(txUpdate).toHaveBeenCalledWith({
      where: { id: 'a1' },
      data: { isPinned: true, pinnedByAdmin: false },
    });
    expect(result.isPinned).toBe(true);
    expect(invalidateCache).toHaveBeenCalledWith('ads', expect.objectContaining({ strength: 'soft' }));
  });

  it('maps a serialization conflict to a retryable 400', async () => {
    ad.findUnique.mockResolvedValue(adRow());
    $transaction.mockRejectedValue({ code: 'P2034' });
    await expect(adsPinService.setPinned('u1', 'a1', true)).rejects.toMatchObject({
      code: 'CONCURRENT_UPDATE_CONFLICT',
      statusCode: 400,
    });
  });

  it('unpinning clears both flags, but not an admin pin', async () => {
    ad.findUnique.mockResolvedValue(adRow({ isPinned: true }));
    ad.update.mockResolvedValue(adRow({ isPinned: false }));
    const result = await adsPinService.setPinned('u1', 'a1', false);
    expect(ad.update).toHaveBeenCalledWith({
      where: { id: 'a1' },
      data: { isPinned: false, pinnedByAdmin: false },
    });
    expect(result.isPinned).toBe(false);

    ad.findUnique.mockResolvedValue(adRow({ isPinned: true, pinnedByAdmin: true }));
    await expect(adsPinService.setPinned('u1', 'a1', false)).rejects.toMatchObject({
      code: 'ADMIN_PINNED',
    });
  });
});
