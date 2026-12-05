/**
 * shared/notifications/pushSubscriptionsRepository.ts centralizes
 * PushSubscription data access (previously duplicated between
 * pushService.ts and notifications.repository.ts, each calling
 * prisma.pushSubscription directly). These tests cover the ownership
 * and upsert-identity guarantees that used to live in
 * notifications.repository.test.ts, now that the actual prisma calls
 * live here.
 */
import { pushSubscriptionsRepository } from '../../src/shared/notifications/pushSubscriptionsRepository';
import { prisma } from '../../src/config/prisma';

jest.mock('../../src/config/prisma', () => ({
  prisma: {
    $queryRaw: jest.fn(),
    pushSubscription: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      deleteMany: jest.fn(),
    },
  },
}));

const userId = 'user-1';

describe('pushSubscriptionsRepository', () => {
  beforeEach(() => jest.clearAllMocks());

  describe('findManyByUserId', () => {
    it('queries by userId', async () => {
      (prisma.pushSubscription.findMany as jest.Mock).mockResolvedValue([]);

      await pushSubscriptionsRepository.findManyByUserId(userId);

      expect(prisma.pushSubscription.findMany).toHaveBeenCalledWith({ where: { userId } });
    });
  });

  describe('upsert', () => {
    const input = {
      userId,
      endpoint: 'https://fcm.googleapis.com/fcm/send/abc123',
      p256dh: 'p256dh-key',
      auth: 'auth-key',
    };

    it('uses an atomic SQL upsert and returns the changed row', async () => {
      const row = { id: 'sub-1', ...input };
      (prisma.$queryRaw as jest.Mock).mockResolvedValue([row]);
      await expect(pushSubscriptionsRepository.upsert(input)).resolves.toEqual(row);
      expect(prisma.$queryRaw).toHaveBeenCalled();
      expect(prisma.pushSubscription.findUnique).not.toHaveBeenCalled();
    });

    it('reads without writing when lastSeenAt is within the throttle window', async () => {
      const row = { id: 'sub-1', ...input };
      (prisma.$queryRaw as jest.Mock).mockResolvedValue([]);
      (prisma.pushSubscription.findFirst as jest.Mock).mockResolvedValue(row);
      await expect(pushSubscriptionsRepository.upsert(input)).resolves.toEqual(row);
      expect(prisma.pushSubscription.findFirst).toHaveBeenCalledWith({
        where: {
          endpoint: input.endpoint,
          userId: input.userId,
          p256dh: input.p256dh,
          auth: input.auth,
        },
      });
    });

    it('fails clearly if the conflicting subscription disappeared before fallback read', async () => {
      (prisma.$queryRaw as jest.Mock).mockResolvedValue([]);
      (prisma.pushSubscription.findFirst as jest.Mock).mockResolvedValue(null);
      await expect(pushSubscriptionsRepository.upsert(input)).rejects.toThrow(
        'Push subscription upsert did not return or persist a row'
      );
    });
  });

  describe('deleteForUser', () => {
    it('scopes the delete to both userId and endpoint', async () => {
      (prisma.pushSubscription.deleteMany as jest.Mock).mockResolvedValue({ count: 1 });

      const result = await pushSubscriptionsRepository.deleteForUser(
        userId,
        'https://fcm.googleapis.com/fcm/send/abc123'
      );

      expect(prisma.pushSubscription.deleteMany).toHaveBeenCalledWith({
        where: { userId, endpoint: 'https://fcm.googleapis.com/fcm/send/abc123' },
      });
      expect(result).toEqual({ count: 1 });
    });

    it('returns count 0 when no matching subscription exists (not treated as an error)', async () => {
      (prisma.pushSubscription.deleteMany as jest.Mock).mockResolvedValue({ count: 0 });

      const result = await pushSubscriptionsRepository.deleteForUser(userId, 'https://x/y');

      expect(result).toEqual({ count: 0 });
    });
  });

  describe('deleteByEndpoints', () => {
    it('deletes by a list of endpoints, not scoped to a single user', async () => {
      (prisma.pushSubscription.deleteMany as jest.Mock).mockResolvedValue({ count: 2 });

      const result = await pushSubscriptionsRepository.deleteByEndpoints([
        'https://a',
        'https://b',
      ]);

      expect(prisma.pushSubscription.deleteMany).toHaveBeenCalledWith({
        where: { endpoint: { in: ['https://a', 'https://b'] } },
      });
      expect(result).toEqual({ count: 2 });
    });
  });
});
