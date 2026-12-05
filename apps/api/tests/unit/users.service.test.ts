import { usersService } from '../../src/modules/identity/users/users.service';
import { usersRepository } from '../../src/modules/identity/users/users.repository';
import { adsService } from '../../src/modules/classifieds/ads/ads.service';
import { userCache } from '../../src/shared/cache/userCache';
import { tokenStore } from '../../src/shared/auth/tokenStore';
import { prisma } from '../../src/config/prisma';
import { NotFoundError } from '../../src/shared/errors/NotFoundError';
import { BadRequestError } from '../../src/shared/errors/BadRequestError';
import { ForbiddenError } from '../../src/shared/errors/ForbiddenError';
import { hashPassword } from '../../src/shared/auth/hash';
import { uploadAvatar } from '../../src/config/cloudinary';
import {
  extractCloudinaryPublicId,
  cleanupUploadedImages,
  deleteCloudinaryAsset,
} from '../../src/shared/media/cloudinaryHelpers';
import { presence } from '../../src/shared/realtime/presence';
import { followsService } from '../../src/modules/engagement/follows/follows.service';
import { blockedUsersService } from '../../src/modules/trust/blocked-users';
import jwt from 'jsonwebtoken';

jest.mock('../../src/modules/identity/users/users.repository');
jest.mock('../../src/modules/classifieds/ads/ads.service');
jest.mock('../../src/config/cloudinary', () => ({
  uploadAvatar: jest.fn(),
  deleteImage: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../src/shared/media/cloudinaryHelpers', () => ({
  extractCloudinaryPublicId: jest.fn(),
  cleanupUploadedImages: jest.fn().mockResolvedValue(undefined),
  deleteCloudinaryAsset: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../src/shared/realtime/presence', () => ({
  presence: { touch: jest.fn().mockResolvedValue(undefined), getPresence: jest.fn() },
}));
jest.mock('../../src/modules/engagement/follows/follows.service', () => ({
  followsService: { status: jest.fn() },
}));
jest.mock('../../src/modules/trust/blocked-users', () => ({
  blockedUsersService: {
    isBlockedBy: jest.fn().mockResolvedValue(false),
    isBlockedEitherDirection: jest.fn().mockResolvedValue(false),
  },
}));

const mockUser = {
  id: 'user-1',
  name: 'Test',
  email: 'test@example.com',
  phone: null,
  city: null,
  bio: null,
  avatarUrl: null,
  role: 'USER',
  isActive: true,
  createdAt: new Date(),
};

describe('UsersService', () => {
  beforeEach(() => jest.clearAllMocks());

  afterEach(() => jest.restoreAllMocks());

  describe('getPresence', () => {
    it('returns presence only for the viewer and users they share a conversation with', async () => {
      (usersRepository.findConversationPeerIds as jest.Mock).mockResolvedValue(['peer-1']);
      (presence.getPresence as jest.Mock).mockResolvedValue({
        'viewer-1': { online: true, lastSeenAt: null },
        'peer-1': { online: false, lastSeenAt: '2026-12-01T10:00:00.000Z' },
      });

      const result = await usersService.getPresence('viewer-1', [
        'viewer-1',
        'peer-1',
        'stranger-1',
      ]);

      expect(usersRepository.findConversationPeerIds).toHaveBeenCalledWith('viewer-1', [
        'peer-1',
        'stranger-1',
      ]);
      expect(presence.getPresence).toHaveBeenCalledWith(['viewer-1', 'peer-1']);
      expect(result).toEqual({
        'viewer-1': { online: true, lastSeenAt: null },
        'peer-1': { online: false, lastSeenAt: '2026-12-01T10:00:00.000Z' },
      });
    });

    it('never asks Redis about users with no shared conversation', async () => {
      (usersRepository.findConversationPeerIds as jest.Mock).mockResolvedValue([]);
      (presence.getPresence as jest.Mock).mockResolvedValue({});

      await usersService.getPresence('viewer-1', ['stranger-1', 'stranger-2']);

      expect(presence.getPresence).toHaveBeenCalledWith([]);
    });
  });

  describe('getProfileInteractionState', () => {
    // The service now rejects blocked/inactive/suspended targets up front.
    beforeEach(() => {
      (usersRepository.findPublicById as jest.Mock).mockResolvedValue({
        id: 'profile-2',
        isActive: true,
        sellerProfile: null,
      });
    });

    it('combines follow status and presence in parallel for another user', async () => {
      (followsService.status as jest.Mock).mockResolvedValue(true);
      (presence.getPresence as jest.Mock).mockResolvedValue({
        'profile-2': { online: true, lastSeenAt: null },
      });

      await expect(
        usersService.getProfileInteractionState('viewer-1', 'profile-2')
      ).resolves.toEqual({
        following: true,
        online: true,
        lastSeenAt: null,
        isBlockedByMe: false,
        interactionRestricted: false,
      });
      expect(followsService.status).toHaveBeenCalledWith(
        'viewer-1',
        expect.anything(),
        'profile-2'
      );
      expect(presence.getPresence).toHaveBeenCalledWith(['profile-2']);
    });

    it('avoids both lookups for the viewer own profile', async () => {
      await expect(
        usersService.getProfileInteractionState('viewer-1', 'viewer-1')
      ).resolves.toEqual({
        following: false,
        online: false,
        lastSeenAt: null,
        isBlockedByMe: false,
        interactionRestricted: false,
      });
      expect(followsService.status).not.toHaveBeenCalled();
      expect(presence.getPresence).not.toHaveBeenCalled();
      expect(blockedUsersService.isBlockedEitherDirection).not.toHaveBeenCalled();
    });

    it('returns a direction-neutral restriction when the profile owner blocked the viewer', async () => {
      (followsService.status as jest.Mock).mockResolvedValue(true);
      (presence.getPresence as jest.Mock).mockResolvedValue({});
      (blockedUsersService.isBlockedBy as jest.Mock).mockResolvedValue(false);
      (blockedUsersService.isBlockedEitherDirection as jest.Mock).mockResolvedValue(true);

      await expect(
        usersService.getProfileInteractionState('viewer-1', 'profile-2')
      ).resolves.toMatchObject({
        isBlockedByMe: false,
        interactionRestricted: true,
      });
    });
  });

  describe('getMe', () => {
    it('returns user when found', async () => {
      (usersRepository.findById as jest.Mock).mockResolvedValue(mockUser);
      const result = await usersService.getMe('user-1');
      expect(result.email).toBe('test@example.com');
    });

    it('throws when not found', async () => {
      (usersRepository.findById as jest.Mock).mockResolvedValue(null);
      await expect(usersService.getMe('missing')).rejects.toThrow(NotFoundError);
    });
  });

  describe('getUserById', () => {
    it('throws for inactive user', async () => {
      // Public reads go through findPublicById; an inactive owner is now a
      // ForbiddenError (PUBLIC_ACCOUNT_BLOCKED), not a 404.
      (usersRepository.findPublicById as jest.Mock).mockResolvedValue({
        ...mockUser,
        isActive: false,
        sellerProfile: null,
      });
      await expect(usersService.getUserById('user-1')).rejects.toThrow(ForbiddenError);
    });

    // FIX PROFILE-ID-RESOLVE-01 regression: cards link with ServiceProviderDetails.id /
    // SellerProfile.id; that id must resolve to the owning user instead of a false 404.
    it('resolves a provider/seller-profile id to the owning user', async () => {
      (usersRepository.findPublicById as jest.Mock)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ ...mockUser, _count: {}, sellerProfile: null });
      (usersRepository.resolveUserIdByProfileId as jest.Mock).mockResolvedValue('user-1');
      jest.spyOn(prisma.follow, 'count').mockResolvedValue(0 as never);

      const result = await usersService.getUserById('provider-details-id');

      expect(usersRepository.resolveUserIdByProfileId).toHaveBeenCalledWith('provider-details-id');
      expect(usersRepository.findPublicById).toHaveBeenLastCalledWith('user-1');
      expect(result.id).toBe('user-1');
    });

    it('still throws NotFound when neither a user nor a profile owns the id', async () => {
      (usersRepository.findPublicById as jest.Mock).mockResolvedValue(null);
      (usersRepository.resolveUserIdByProfileId as jest.Mock).mockResolvedValue(null);
      await expect(usersService.getUserById('ghost')).rejects.toThrow(NotFoundError);
    });
  });

  describe('getUserAds', () => {
    it('returns paginated ads', async () => {
      (usersRepository.findPublicById as jest.Mock).mockResolvedValue({
        ...mockUser,
        sellerProfile: null,
      });
      (adsService.getUserAdsForProfile as jest.Mock).mockResolvedValue({ ads: [], total: 0 });

      const result = await usersService.getUserAds('user-1', { page: 1, limit: 10 });
      expect(result.meta.total).toBe(0);
    });
  });

  describe('updateMe', () => {
    it('throws when phone already in use', async () => {
      (usersRepository.findById as jest.Mock).mockResolvedValue(mockUser);
      (usersRepository.findByPhone as jest.Mock).mockResolvedValue({ id: 'other' });

      await expect(usersService.updateMe('user-1', { phone: '+966501111111' })).rejects.toThrow(
        BadRequestError
      );
    });

    it('updates and invalidates cache', async () => {
      (usersRepository.findById as jest.Mock).mockResolvedValue(mockUser);
      (usersRepository.update as jest.Mock).mockResolvedValue({ ...mockUser, name: 'Updated' });
      jest.spyOn(userCache, 'invalidate').mockResolvedValue(undefined);

      const result = await usersService.updateMe('user-1', { name: 'Updated' });
      expect(result.name).toBe('Updated');
      expect(userCache.invalidate).toHaveBeenCalledWith('user-1');
    });
  });

  describe('deleteMe', () => {
    it('deactivates user and revokes tokens', async () => {
      (usersRepository.findById as jest.Mock).mockResolvedValue(mockUser);
      // deleteMe first collects every media URL the account owns; no database
      // in the unit run, so each lookup answers empty.
      for (const [model, method] of [
        ['ad', 'findMany'],
        ['product', 'findMany'],
        ['serviceListing', 'findMany'],
        ['serviceRequest', 'findMany'],
        ['request', 'findMany'],
        ['storeDetails', 'findMany'],
        ['storeCollection', 'findMany'],
        ['story', 'findMany'],
        ['adImageOfflineOperation', 'findMany'],
        ['directUploadIntent', 'findMany'],
        ['sellerProfile', 'findUnique'],
        ['serviceProviderDetails', 'findFirst'],
      ] as const) {
        (jest.spyOn((prisma as any)[model], method) as unknown as jest.Mock).mockResolvedValue(
          method === 'findMany' ? [] : null
        );
      }
      jest.spyOn(prisma, '$transaction').mockResolvedValue([] as any);
      jest.spyOn(userCache, 'invalidate').mockResolvedValue(undefined);
      jest.spyOn(tokenStore, 'deleteAllRefreshTokens').mockResolvedValue(undefined);

      await usersService.deleteMe('user-1');
      expect(prisma.$transaction).toHaveBeenCalled();
      expect(tokenStore.deleteAllRefreshTokens).toHaveBeenCalledWith('user-1');
    });
  });

  describe('deleteMeWithReauth', () => {
    it('deletes the account only when the current password matches', async () => {
      const currentHash = await hashPassword('correct-delete-password');
      jest.spyOn(prisma.user, 'findUnique').mockResolvedValue({
        id: 'user-1',
        passwordHash: currentHash,
        isActive: true,
      } as any);
      const deleteSpy = jest.spyOn(usersService, 'deleteMe').mockResolvedValue(undefined);

      await usersService.deleteMeWithReauth('user-1', 'correct-delete-password');

      expect(deleteSpy).toHaveBeenCalledWith('user-1');
    });

    it('rejects an incorrect password without deleting the account', async () => {
      const currentHash = await hashPassword('correct-delete-password');
      jest.spyOn(prisma.user, 'findUnique').mockResolvedValue({
        id: 'user-1',
        passwordHash: currentHash,
        isActive: true,
      } as any);
      const deleteSpy = jest.spyOn(usersService, 'deleteMe').mockResolvedValue(undefined);

      await expect(usersService.deleteMeWithReauth('user-1', 'wrong-password')).rejects.toThrow(
        BadRequestError
      );
      expect(deleteSpy).not.toHaveBeenCalled();
    });

    it('fails closed for OAuth-only users without a local password', async () => {
      jest.spyOn(prisma.user, 'findUnique').mockResolvedValue({
        id: 'user-1',
        passwordHash: null,
        isActive: true,
      } as any);
      const deleteSpy = jest.spyOn(usersService, 'deleteMe').mockResolvedValue(undefined);

      await expect(usersService.deleteMeWithReauth('user-1', 'anything')).rejects.toThrow(
        BadRequestError
      );
      expect(deleteSpy).not.toHaveBeenCalled();
    });

    it('rejects deleted or missing accounts', async () => {
      jest.spyOn(prisma.user, 'findUnique').mockResolvedValue({
        id: 'user-1',
        passwordHash: 'hash',
        isActive: false,
      } as any);
      await expect(usersService.deleteMeWithReauth('user-1', 'anything')).rejects.toThrow(
        NotFoundError
      );
    });
  });

  describe('changePassword', () => {
    it('updates the password hash when the current password is correct', async () => {
      const currentHash = await hashPassword('correct-current-password');
      jest
        .spyOn(prisma.user, 'findUnique')
        .mockResolvedValue({ id: 'user-1', passwordHash: currentHash } as any);
      const updateSpy = jest.spyOn(prisma.user, 'update').mockResolvedValue({} as any);

      await usersService.changePassword('user-1', 'correct-current-password', 'newPassword123');

      expect(updateSpy).toHaveBeenCalledTimes(1);
      const callArg = updateSpy.mock.calls[0][0] as any;
      expect(callArg.where).toEqual({ id: 'user-1' });
      // The new hash must differ from both the old hash and the plaintext.
      expect(callArg.data.passwordHash).not.toBe(currentHash);
      expect(callArg.data.passwordHash).not.toBe('newPassword123');
    });

    it('rejects when the current password is wrong', async () => {
      const currentHash = await hashPassword('correct-current-password');
      jest
        .spyOn(prisma.user, 'findUnique')
        .mockResolvedValue({ id: 'user-1', passwordHash: currentHash } as any);
      const updateSpy = jest.spyOn(prisma.user, 'update');

      await expect(
        usersService.changePassword('user-1', 'wrong-password', 'newPassword123')
      ).rejects.toThrow('Current password is incorrect');
      expect(updateSpy).not.toHaveBeenCalled();
    });

    it('throws NotFoundError when the user does not exist', async () => {
      jest.spyOn(prisma.user, 'findUnique').mockResolvedValue(null);

      await expect(
        usersService.changePassword('missing', 'whatever', 'newPassword123')
      ).rejects.toThrow(NotFoundError);
    });

    // coverage: password change must invalidate every other
    // session, not just update the hash.
    it('invalidates all refresh tokens and the user cache after a successful change', async () => {
      const currentHash = await hashPassword('correct-current-password');
      jest
        .spyOn(prisma.user, 'findUnique')
        .mockResolvedValue({ id: 'user-1', passwordHash: currentHash } as any);
      jest.spyOn(prisma.user, 'update').mockResolvedValue({} as any);
      const deleteAllSpy = jest
        .spyOn(tokenStore, 'deleteAllRefreshTokens')
        .mockResolvedValue(undefined);
      const invalidateSpy = jest.spyOn(userCache, 'invalidate').mockResolvedValue(undefined);

      await usersService.changePassword('user-1', 'correct-current-password', 'newPassword123');

      expect(deleteAllSpy).toHaveBeenCalledWith('user-1');
      expect(invalidateSpy).toHaveBeenCalledWith('user-1');
    });

    it('blacklists the current access token when one is provided, using its remaining TTL', async () => {
      const currentHash = await hashPassword('correct-current-password');
      jest
        .spyOn(prisma.user, 'findUnique')
        .mockResolvedValue({ id: 'user-1', passwordHash: currentHash } as any);
      jest.spyOn(prisma.user, 'update').mockResolvedValue({} as any);
      jest.spyOn(tokenStore, 'deleteAllRefreshTokens').mockResolvedValue(undefined);
      jest.spyOn(userCache, 'invalidate').mockResolvedValue(undefined);
      const blacklistSpy = jest
        .spyOn(tokenStore, 'blacklistAccessToken')
        .mockResolvedValue(undefined);

      // A token signed to expire far in the future so getTokenRemainingTTL > 0.
      const futureToken = jwt.sign(
        { userId: 'user-1' },
        'test-secret-at-least-32-characters-long',
        { expiresIn: '15m' }
      );

      await usersService.changePassword(
        'user-1',
        'correct-current-password',
        'newPassword123',
        futureToken
      );

      expect(blacklistSpy).toHaveBeenCalledWith(futureToken, expect.any(Number));
      expect(blacklistSpy.mock.calls[0][1]).toBeGreaterThan(0);
    });

    it('does not attempt to blacklist anything when no access token is provided (e.g. called outside an HTTP request)', async () => {
      const currentHash = await hashPassword('correct-current-password');
      jest
        .spyOn(prisma.user, 'findUnique')
        .mockResolvedValue({ id: 'user-1', passwordHash: currentHash } as any);
      jest.spyOn(prisma.user, 'update').mockResolvedValue({} as any);
      jest.spyOn(tokenStore, 'deleteAllRefreshTokens').mockResolvedValue(undefined);
      jest.spyOn(userCache, 'invalidate').mockResolvedValue(undefined);
      const blacklistSpy = jest
        .spyOn(tokenStore, 'blacklistAccessToken')
        .mockResolvedValue(undefined);

      await usersService.changePassword('user-1', 'correct-current-password', 'newPassword123');

      expect(blacklistSpy).not.toHaveBeenCalled();
    });

    it('does NOT invalidate sessions when the current password is wrong', async () => {
      const currentHash = await hashPassword('correct-current-password');
      jest
        .spyOn(prisma.user, 'findUnique')
        .mockResolvedValue({ id: 'user-1', passwordHash: currentHash } as any);
      const deleteAllSpy = jest
        .spyOn(tokenStore, 'deleteAllRefreshTokens')
        .mockResolvedValue(undefined);

      await expect(
        usersService.changePassword('user-1', 'wrong-password', 'newPassword123')
      ).rejects.toThrow(BadRequestError);
      expect(deleteAllSpy).not.toHaveBeenCalled();
    });
  });

  describe('uploadAvatar', () => {
    const mockFile = { buffer: Buffer.from('fake-image-bytes') } as Express.Multer.File;

    it('uploads, persists the new avatarUrl, and invalidates the cache', async () => {
      (usersRepository.findById as jest.Mock).mockResolvedValue(mockUser); // avatarUrl: null
      (uploadAvatar as jest.Mock).mockResolvedValue({
        url: 'https://res.cloudinary.com/demo/avatar.webp',
        publicId: 'classifieds/avatars/new-id',
      });
      (usersRepository.update as jest.Mock).mockResolvedValue({
        ...mockUser,
        avatarUrl: 'https://res.cloudinary.com/demo/avatar.webp',
      });
      jest.spyOn(userCache, 'invalidate').mockResolvedValue(undefined);

      const result = await usersService.uploadAvatar('user-1', mockFile);

      expect(uploadAvatar).toHaveBeenCalledWith(mockFile.buffer);
      expect(usersRepository.update).toHaveBeenCalledWith('user-1', {
        avatarUrl: 'https://res.cloudinary.com/demo/avatar.webp',
      });
      expect(userCache.invalidate).toHaveBeenCalledWith('user-1');
      expect(result.avatarUrl).toBe('https://res.cloudinary.com/demo/avatar.webp');
    });

    it('throws NotFoundError when the user does not exist', async () => {
      (usersRepository.findById as jest.Mock).mockResolvedValue(null);

      await expect(usersService.uploadAvatar('missing', mockFile)).rejects.toThrow(NotFoundError);
      expect(uploadAvatar).not.toHaveBeenCalled();
    });

    it('deletes the previous avatar from Cloudinary after a successful replace', async () => {
      const userWithExistingAvatar = {
        ...mockUser,
        avatarUrl: 'https://res.cloudinary.com/demo/old-avatar.webp',
      };
      (usersRepository.findById as jest.Mock).mockResolvedValue(userWithExistingAvatar);
      (uploadAvatar as jest.Mock).mockResolvedValue({
        url: 'https://res.cloudinary.com/demo/new-avatar.webp',
        publicId: 'classifieds/avatars/new-id',
      });
      (usersRepository.update as jest.Mock).mockResolvedValue({
        ...userWithExistingAvatar,
        avatarUrl: 'https://res.cloudinary.com/demo/new-avatar.webp',
      });
      jest.spyOn(userCache, 'invalidate').mockResolvedValue(undefined);
      (extractCloudinaryPublicId as jest.Mock).mockReturnValue('classifieds/avatars/old-id');

      await usersService.uploadAvatar('user-1', mockFile);

      expect(extractCloudinaryPublicId).toHaveBeenCalledWith(
        'https://res.cloudinary.com/demo/old-avatar.webp'
      );
      // cleanup flows through cloudinaryHelpers.deleteCloudinaryAsset
      expect(deleteCloudinaryAsset).toHaveBeenCalledWith('classifieds/avatars/old-id', 'image');
    });

    it('does not attempt to delete anything when the user had no previous avatar', async () => {
      (usersRepository.findById as jest.Mock).mockResolvedValue(mockUser); // avatarUrl: null
      (uploadAvatar as jest.Mock).mockResolvedValue({
        url: 'https://res.cloudinary.com/demo/new.webp',
        publicId: 'id-1',
      });
      (usersRepository.update as jest.Mock).mockResolvedValue({
        ...mockUser,
        avatarUrl: 'https://res.cloudinary.com/demo/new.webp',
      });
      jest.spyOn(userCache, 'invalidate').mockResolvedValue(undefined);

      await usersService.uploadAvatar('user-1', mockFile);

      expect(deleteCloudinaryAsset).not.toHaveBeenCalled();
    });

    it('cleans up the newly-uploaded image if the database update fails', async () => {
      (usersRepository.findById as jest.Mock).mockResolvedValue(mockUser);
      (uploadAvatar as jest.Mock).mockResolvedValue({
        url: 'https://res.cloudinary.com/demo/new.webp',
        publicId: 'orphan-id',
      });
      (usersRepository.update as jest.Mock).mockRejectedValue(new Error('DB write failed'));

      await expect(usersService.uploadAvatar('user-1', mockFile)).rejects.toThrow(
        'DB write failed'
      );
      expect(cleanupUploadedImages).toHaveBeenCalledWith(['orphan-id']);
    });

    it('does not delete the old avatar if the database update fails', async () => {
      const userWithExistingAvatar = {
        ...mockUser,
        avatarUrl: 'https://res.cloudinary.com/demo/old.webp',
      };
      (usersRepository.findById as jest.Mock).mockResolvedValue(userWithExistingAvatar);
      (uploadAvatar as jest.Mock).mockResolvedValue({
        url: 'https://res.cloudinary.com/demo/new.webp',
        publicId: 'orphan-id',
      });
      (usersRepository.update as jest.Mock).mockRejectedValue(new Error('DB write failed'));

      await expect(usersService.uploadAvatar('user-1', mockFile)).rejects.toThrow();
      // The OLD avatar must survive since the new one never got persisted.
      expect(deleteCloudinaryAsset).not.toHaveBeenCalledWith('classifieds/avatars/old-id', 'image');
    });
  });

  describe('touchPresence', () => {
    it('delegates to presence.touch with the caller’s userId', async () => {
      await usersService.touchPresence('user-1');

      expect(presence.touch).toHaveBeenCalledWith('user-1');
    });
  });

  describe('getPresence', () => {
    it('maps every requested id to true/false based on presence.getPresence', async () => {
      (presence.getPresence as jest.Mock).mockResolvedValue({
        'user-1': { online: true, lastSeenAt: null },
        'user-2': { online: false, lastSeenAt: null },
        'user-3': { online: true, lastSeenAt: null },
      });

      const result = await usersService.getPresence('viewer-1', ['user-1', 'user-2', 'user-3']);

      expect(result).toEqual({
        'user-1': { online: true, lastSeenAt: null },
        'user-2': { online: false, lastSeenAt: null },
        'user-3': { online: true, lastSeenAt: null },
      });
    });

    it('returns an empty object for an empty id list', async () => {
      (presence.getPresence as jest.Mock).mockResolvedValue({});

      const result = await usersService.getPresence('viewer-1', []);

      expect(result).toEqual({});
    });
  });
});
