import { sellersService } from '../../src/modules/identity/sellers/sellers.service';
import { sellersRepository } from '../../src/modules/identity/sellers/sellers.repository';
import { prisma } from '../../src/config/prisma';
import { blockedUsersService } from '../../src/modules/trust/blocked-users';
import { BadRequestError } from '../../src/shared/errors/BadRequestError';
import { ConflictError } from '../../src/shared/errors/ConflictError';

jest.mock('../../src/modules/identity/sellers/sellers.repository');
jest.mock('../../src/modules/identity/users/users.repository');
jest.mock('../../src/modules/trust/blocked-users', () => ({
  blockedUsersService: { isBlockedEitherDirection: jest.fn() },
}));
jest.mock('../../src/shared/locks/sellerLock', () => ({
  withSellerProfileCreationLock: (_userId: string, fn: () => Promise<any>) => fn(),
}));

const mockProfile = { id: 'seller-profile-1', userId: 'user-1', suspended: false };

describe('sellersService — SEC-LEAK-02 + rating integrity', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (blockedUsersService.isBlockedEitherDirection as jest.Mock).mockResolvedValue(false);
    jest.spyOn(prisma.user, 'findUnique').mockResolvedValue({ isActive: true } as any);
  });
  afterEach(() => jest.restoreAllMocks());

  describe('getPublicSellerProfile — paymentMethods redaction', () => {
    it('never exposes account names/numbers on the public seller profile', async () => {
      (sellersRepository.findPublicProfile as jest.Mock).mockResolvedValue({
        ...mockProfile,
        ads: [],
        user: { city: 'غزة' },
        paymentMethods: [
          {
            id: 'pm-1',
            kind: 'bank',
            label: 'بنك فلسطين',
            accountName: 'Secret Holder',
            accountNumber: '0598398815',
          },
        ],
      });

      const result = await sellersService.getPublicSellerProfile('seller-profile-1');

      const methods = result.paymentMethods as Array<Record<string, unknown>>;
      expect(methods).toEqual([{ id: 'pm-1', kind: 'bank', label: 'بنك فلسطين' }]);
      const serialized = JSON.stringify(result);
      expect(serialized).not.toContain('0598398815');
      expect(serialized).not.toContain('Secret Holder');
    });

    it('returns an empty list when the seller has no payment methods stored', async () => {
      (sellersRepository.findPublicProfile as jest.Mock).mockResolvedValue({
        ...mockProfile,
        ads: [],
        user: { city: null },
        paymentMethods: null,
      });

      const result = await sellersService.getPublicSellerProfile('seller-profile-1');

      expect(result.paymentMethods).toEqual([]);
    });
  });

  describe('createRating — ad ownership and duplicate guards', () => {
    it('rejects a rating anchored to an ad owned by a different seller', async () => {
      (sellersRepository.findById as jest.Mock).mockResolvedValue(mockProfile);
      jest.spyOn(prisma.ad, 'findUnique').mockResolvedValue({ userId: 'someone-else' } as any);

      await expect(
        sellersService.createRating('seller-profile-1', 'rater-1', {
          adId: 'ad-not-theirs',
          score: 1,
        } as any)
      ).rejects.toThrow(BadRequestError);

      expect(sellersRepository.createRating).not.toHaveBeenCalled();
    });

    it('rejects a rating anchored to an ad that does not exist', async () => {
      (sellersRepository.findById as jest.Mock).mockResolvedValue(mockProfile);
      jest.spyOn(prisma.ad, 'findUnique').mockResolvedValue(null);

      await expect(
        sellersService.createRating('seller-profile-1', 'rater-1', {
          adId: 'ad-missing',
          score: 5,
        } as any)
      ).rejects.toThrow(BadRequestError);

      expect(sellersRepository.createRating).not.toHaveBeenCalled();
    });

    it('accepts a rating anchored to an ad the rated seller actually owns', async () => {
      (sellersRepository.findById as jest.Mock).mockResolvedValue(mockProfile);
      jest.spyOn(prisma.ad, 'findUnique').mockResolvedValue({ userId: 'user-1' } as any);
      jest.spyOn(prisma, '$transaction').mockImplementation(async (cb: any) => cb({}) as any);
      (sellersRepository.createRating as jest.Mock).mockResolvedValue(undefined);

      await expect(
        sellersService.createRating('seller-profile-1', 'rater-1', {
          adId: 'ad-1',
          score: 5,
        } as any)
      ).resolves.not.toThrow();

      expect(sellersRepository.createRating).toHaveBeenCalled();
    });

    it('rejects a second ad-less rating from the same rater (NULL adId bypasses the DB unique index)', async () => {
      (sellersRepository.findById as jest.Mock).mockResolvedValue(mockProfile);
      jest.spyOn(prisma.sellerRating, 'findFirst').mockResolvedValue({ id: 'rating-1' } as any);

      await expect(
        sellersService.createRating('seller-profile-1', 'rater-1', { score: 4 } as any)
      ).rejects.toThrow(ConflictError);

      expect(sellersRepository.createRating).not.toHaveBeenCalled();
    });

    it('accepts a first ad-less rating from a rater', async () => {
      (sellersRepository.findById as jest.Mock).mockResolvedValue(mockProfile);
      jest.spyOn(prisma.sellerRating, 'findFirst').mockResolvedValue(null);
      jest.spyOn(prisma, '$transaction').mockImplementation(async (cb: any) => cb({}) as any);
      (sellersRepository.createRating as jest.Mock).mockResolvedValue(undefined);

      await expect(
        sellersService.createRating('seller-profile-1', 'rater-1', { score: 4 } as any)
      ).resolves.not.toThrow();

      expect(sellersRepository.createRating).toHaveBeenCalled();
    });
  });
});
