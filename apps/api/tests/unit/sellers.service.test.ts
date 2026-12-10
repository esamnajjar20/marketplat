import { Prisma } from '@prisma/client';
import { sellersService } from '../../src/modules/identity/sellers/sellers.service';
import { sellersRepository } from '../../src/modules/identity/sellers/sellers.repository';
import { usersRepository } from '../../src/modules/identity/users/users.repository';
import { prisma } from '../../src/config/prisma';
import { blockedUsersService } from '../../src/modules/trust/blocked-users';
import { ForbiddenError } from '../../src/shared/errors/ForbiddenError';
import { ConflictError } from '../../src/shared/errors/ConflictError';
import { NotFoundError } from '../../src/shared/errors/NotFoundError';
import { BadRequestError } from '../../src/shared/errors/BadRequestError';

jest.mock('../../src/modules/identity/sellers/sellers.repository');
jest.mock('../../src/modules/identity/users/users.repository');
jest.mock('../../src/modules/trust/blocked-users', () => ({
  blockedUsersService: { isBlockedEitherDirection: jest.fn() },
}));
jest.mock('../../src/shared/locks/sellerLock', () => ({
  withSellerProfileCreationLock: (_userId: string, fn: () => Promise<any>) => fn(),
}));

const mockProfile = { id: 'seller-profile-1', userId: 'user-1', suspended: false };

let prismaUserFindUnique: jest.SpyInstance; // eslint-disable-line @typescript-eslint/no-unused-vars

describe('SellersService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (blockedUsersService.isBlockedEitherDirection as jest.Mock).mockResolvedValue(false);
    prismaUserFindUnique = jest.spyOn(prisma.user, 'findUnique').mockResolvedValue({ isActive: true } as any);
    // createRating now validates the ad anchor belongs to the rated seller
    // and dedupes ad-less ratings; default both lookups to the happy path.
    jest.spyOn(prisma.ad, 'findUnique').mockResolvedValue({ userId: 'user-1' } as any);
    jest.spyOn(prisma.sellerRating, 'findFirst').mockResolvedValue(null);
  });
  afterEach(() => jest.restoreAllMocks());

  describe('createRating — self-rating guard', () => {
    it('rejects a seller rating their own profile', async () => {
      (sellersRepository.findById as jest.Mock).mockResolvedValue(mockProfile);

      await expect(
        sellersService.createRating('seller-profile-1', 'user-1', { adId: 'ad-1', score: 5 } as any)
      ).rejects.toThrow(ForbiddenError);

      expect(sellersRepository.createRating).not.toHaveBeenCalled();
    });

    it('allows a genuinely different rater', async () => {
      (sellersRepository.findById as jest.Mock).mockResolvedValue(mockProfile);
      jest.spyOn(prisma, '$transaction').mockImplementation(async (cb: any) => cb({}) as any);
      (sellersRepository.createRating as jest.Mock).mockResolvedValue(undefined);

      await expect(
        sellersService.createRating('seller-profile-1', 'other-user', {
          adId: 'ad-1',
          score: 5,
        } as any)
      ).resolves.not.toThrow();

      expect(sellersRepository.createRating).toHaveBeenCalled();
    });

    it.each([
      { label: 'ad-linked', input: { adId: 'ad-1', score: 5 } },
      { label: 'standalone', input: { score: 5 } },
    ])('translates a duplicate $label rating into ConflictError', async ({ input }) => {
      (sellersRepository.findById as jest.Mock).mockResolvedValue(mockProfile);
      jest.spyOn(prisma, '$transaction').mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
          code: 'P2002',
          clientVersion: Prisma.prismaVersion.client,
        })
      );

      const result = sellersService.createRating('seller-profile-1', 'other-user', input);

      await expect(result).rejects.toBeInstanceOf(ConflictError);
      await expect(result).rejects.toMatchObject({ code: 'ALREADY_RATED', statusCode: 409 });
    });

    it('throws NotFoundError for a nonexistent seller profile', async () => {
      (sellersRepository.findById as jest.Mock).mockResolvedValue(null);

      await expect(
        sellersService.createRating('missing', 'user-1', { adId: 'ad-1', score: 5 } as any)
      ).rejects.toThrow(NotFoundError);
    });
  });

  describe('ensureSellerProfileForAdCreation — suspension gate', () => {
    it('blocks a suspended seller from creating new ads', async () => {
      (sellersRepository.findByUserId as jest.Mock).mockResolvedValue({
        ...mockProfile,
        suspended: true,
      });

      await expect(sellersService.ensureSellerProfileForAdCreation('user-1')).rejects.toThrow(
        ForbiddenError
      );
    });

    it('allows a non-suspended seller through', async () => {
      (sellersRepository.findByUserId as jest.Mock).mockResolvedValue(mockProfile);
      const result = await sellersService.ensureSellerProfileForAdCreation('user-1');
      expect(result).toEqual(mockProfile);
    });

    it('requires a seller profile to exist first', async () => {
      (sellersRepository.findByUserId as jest.Mock).mockResolvedValue(null);
      await expect(sellersService.ensureSellerProfileForAdCreation('user-1')).rejects.toThrow(
        BadRequestError
      );
    });
  });

  describe('setSuspension — admin suspend/unsuspend (audit #4)', () => {
    it('suspends an existing seller profile', async () => {
      (sellersRepository.findById as jest.Mock).mockResolvedValue(mockProfile);
      (sellersRepository.setSuspension as jest.Mock).mockResolvedValue({
        ...mockProfile,
        suspended: true,
      });

      const result = await sellersService.setSuspension('seller-profile-1', true);
      expect(result.suspended).toBe(true);
      expect(sellersRepository.setSuspension).toHaveBeenCalledWith('seller-profile-1', true);
    });

    it('unsuspends an existing seller profile', async () => {
      (sellersRepository.findById as jest.Mock).mockResolvedValue({
        ...mockProfile,
        suspended: true,
      });
      (sellersRepository.setSuspension as jest.Mock).mockResolvedValue({
        ...mockProfile,
        suspended: false,
      });

      const result = await sellersService.setSuspension('seller-profile-1', false);
      expect(result.suspended).toBe(false);
    });

    it('throws NotFoundError when suspending a nonexistent seller', async () => {
      (sellersRepository.findById as jest.Mock).mockResolvedValue(null);
      await expect(sellersService.setSuspension('missing', true)).rejects.toThrow(NotFoundError);
    });
  });

  describe('createSellerProfile', () => {
    it('rejects when the user already has a seller profile', async () => {
      (sellersRepository.findByUserId as jest.Mock).mockResolvedValue(mockProfile);

      await expect(
        sellersService.createSellerProfile('user-1', { agreedToSellerTerms: true } as any)
      ).rejects.toThrow(ConflictError);
    });

    it('rejects when the user has not agreed to seller terms', async () => {
      (sellersRepository.findByUserId as jest.Mock).mockResolvedValue(null);
      (usersRepository.findById as jest.Mock).mockResolvedValue({ id: 'user-1', email: 'a@b.com' });

      await expect(
        sellersService.createSellerProfile('user-1', { agreedToSellerTerms: false } as any)
      ).rejects.toThrow(BadRequestError);
    });
  });

  // SEC-FIX: getSellerRatings previously checked only that the profile
  // exists, never `suspended` — same gap 
  // closed on getPublicSellerProfile.
  describe('getSellerRatings', () => {
    it('throws NotFoundError when the seller profile does not exist', async () => {
      (sellersRepository.findById as jest.Mock).mockResolvedValue(null);

      await expect(
        sellersService.getSellerRatings('missing', {})
      ).rejects.toThrow(NotFoundError);
    });

    it('throws ForbiddenError when the seller is suspended', async () => {
      (sellersRepository.findById as jest.Mock).mockResolvedValue({
        ...mockProfile,
        suspended: true,
      });

      await expect(
        sellersService.getSellerRatings('seller-profile-1', {})
      ).rejects.toThrow(ForbiddenError);
    });

    it('fetches ratings scoped by sellerProfileId and builds pagination meta', async () => {
      (sellersRepository.findById as jest.Mock).mockResolvedValue(mockProfile);
      const ratings = [{ id: 'rating-1' }];
      (sellersRepository.findManyRatingsBySellerProfileId as jest.Mock).mockResolvedValue({
        ratings,
        total: 1,
      });

      const result = await sellersService.getSellerRatings('seller-profile-1', {
        page: 1,
        limit: 20,
      } as any);

      expect(sellersRepository.findManyRatingsBySellerProfileId).toHaveBeenCalledWith(
        'seller-profile-1',
        { page: 1, limit: 20 }
      );
      expect(result.items).toEqual(ratings);
      expect(result.meta.total).toBe(1);
    });
  });
});
