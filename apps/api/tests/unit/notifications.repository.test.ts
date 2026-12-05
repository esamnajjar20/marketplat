import { notificationsRepository } from '../../src/modules/engagement/notifications/notifications.repository';
import { prisma } from '../../src/config/prisma';
import { pushSubscriptionsRepository } from '../../src/shared/notifications/pushSubscriptionsRepository';
import { unreadNotificationsCache } from '../../src/shared/cache/unreadNotificationsCache';

jest.mock('../../src/shared/realtime/notificationStream', () => ({
  publishNotificationEvent: jest.fn().mockResolvedValue(undefined),
  publishNotificationEventsToMany: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../src/config/prisma', () => ({
  prisma: {
    $transaction: jest.fn(),
    notification: {
      create: jest.fn(),
      createMany: jest.fn(),
      createManyAndReturn: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
      updateMany: jest.fn(),
      deleteMany: jest.fn(),
    },
  },
}));

// notificationsRepository.upsertPushSubscription/
// deletePushSubscription now delegate to
// shared/notifications/pushSubscriptionsRepository.ts instead of calling
// prisma.pushSubscription directly (see that file's doc comment) — the
// mock boundary moves to match.
jest.mock('../../src/shared/notifications/pushSubscriptionsRepository', () => ({
  pushSubscriptionsRepository: {
    upsert: jest.fn(),
    deleteForUser: jest.fn(),
  },
}));

const userId = 'user-1';

describe('notificationsRepository', () => {
  beforeEach(() => jest.clearAllMocks());

  describe('create', () => {
    it('creates a notification with the given input', async () => {
      const input = {
        userId,
        type: 'NEW_MESSAGE' as const,
        title: 'رسالة جديدة',
        body: 'شخص ما أرسل لك رسالة',
        data: { conversationId: 'conv-1' },
      };
      (prisma.notification.create as jest.Mock).mockResolvedValue({ id: 'notif-1', ...input });

      await notificationsRepository.create(input);

      expect(prisma.notification.create).toHaveBeenCalledWith({ data: input });
    });

    it('creates a notification with no data payload', async () => {
      const input = { userId, type: 'PROMOTION' as const, title: 'عرض', body: 'خصم 20%' };
      (prisma.notification.create as jest.Mock).mockResolvedValue({ id: 'notif-1', ...input });

      await notificationsRepository.create(input);

      expect(prisma.notification.create).toHaveBeenCalledWith({ data: input });
    });
  });

  describe('SSE payload carries deep-link data', () => {
    it('create publishes notification.data (plain objects only)', async () => {
      const { publishNotificationEventsToMany } = jest.requireMock(
        '../../src/shared/realtime/notificationStream'
      );
      (prisma.notification.create as jest.Mock).mockResolvedValue({
        id: 'n1',
        userId,
        type: 'NEW_MESSAGE',
        title: 't',
        body: 'b',
        data: { conversationId: 'conv-1' },
      });

      await notificationsRepository.create({
        userId,
        type: 'NEW_MESSAGE' as const,
        title: 't',
        body: 'b',
        data: { conversationId: 'conv-1' },
      });

      expect(publishNotificationEventsToMany).toHaveBeenCalledWith(
        [
          {
            userId,
            event: expect.objectContaining({
              action: 'created',
              notificationId: 'n1',
              notificationType: 'NEW_MESSAGE',
              data: { conversationId: 'conv-1' },
            }),
          },
        ],
        { strict: false }
      );
    });
  });

  describe('createMany', () => {
    it('fans out a createMany call with every input row', async () => {
      const inputs = [
        { userId: 'u1', type: 'PROMOTION' as const, title: 'عرض', body: 'خصم' },
        { userId: 'u2', type: 'PROMOTION' as const, title: 'عرض', body: 'خصم' },
      ];
      (prisma.notification.createManyAndReturn as jest.Mock).mockResolvedValue([
        { id: 'n1', ...inputs[0], data: null },
        { id: 'n2', ...inputs[1], data: null },
      ]);

      const result = await notificationsRepository.createMany(inputs);

      expect(prisma.notification.createManyAndReturn).toHaveBeenCalledWith({
        data: inputs,
        select: { id: true, userId: true, type: true, title: true, body: true, data: true },
        // replayed notifications carry an idempotency key; duplicates are skipped
        skipDuplicates: true,
      });
      expect(result).toEqual({ count: 2, createdUserIds: ['u1', 'u2'] });

      const { publishNotificationEventsToMany } = jest.requireMock(
        '../../src/shared/realtime/notificationStream'
      );
      expect(publishNotificationEventsToMany).toHaveBeenCalledWith(
        [
          {
            userId: 'u1',
            event: expect.objectContaining({ notificationId: 'n1' }),
          },
          {
            userId: 'u2',
            event: expect.objectContaining({ notificationId: 'n2' }),
          },
        ],
        { strict: false }
      );
    });
  });

  describe('createOrRefreshNewMessage', () => {
    it('takes a transaction-scoped conversation lock before reading and incrementing the unread row', async () => {
      const existing = {
        id: 'notif-existing',
        userId,
        type: 'NEW_MESSAGE',
        title: 'رسالة جديدة',
        body: 'رسالة سابقة',
        readAt: null,
        data: { conversationId: 'conv-1', count: 4 },
      };
      const tx = {
        $executeRaw: jest.fn().mockResolvedValue(0),
        notification: {
          findFirst: jest.fn().mockResolvedValue(existing),
          update: jest
            .fn()
            .mockResolvedValue({ ...existing, data: { conversationId: 'conv-1', count: 5 } }),
          create: jest.fn(),
        },
      };
      (prisma.$transaction as jest.Mock).mockImplementation(
        async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx)
      );

      const result = await notificationsRepository.createOrRefreshNewMessage({
        userId,
        conversationId: 'conv-1',
        title: 'رسالة جديدة',
        body: 'رسالة حديثة',
      });

      expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
      expect(tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
        tx.notification.findFirst.mock.invocationCallOrder[0]
      );
      expect(tx.notification.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'notif-existing' },
          data: expect.objectContaining({ data: { conversationId: 'conv-1', count: 5 } }),
        })
      );
      expect(tx.notification.create).not.toHaveBeenCalled();
      expect(result.id).toBe('notif-existing');
    });
  });

  describe('findManyForUser', () => {
    it('applies default page/limit and no readAt filter when the query is empty', async () => {
      (prisma.notification.findMany as jest.Mock).mockResolvedValue([]);
      (prisma.notification.count as jest.Mock).mockResolvedValue(0);

      await notificationsRepository.findManyForUser(userId, {});

      expect(prisma.notification.findMany).toHaveBeenCalledWith({
        where: { userId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: 0,
        take: 20,
      });
      expect(prisma.notification.count).toHaveBeenCalledWith({ where: { userId } });
    });

    it('adds a readAt: null filter when unreadOnly is true', async () => {
      (prisma.notification.findMany as jest.Mock).mockResolvedValue([]);
      (prisma.notification.count as jest.Mock).mockResolvedValue(0);

      await notificationsRepository.findManyForUser(userId, { unreadOnly: true });

      expect(prisma.notification.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { userId, readAt: null } })
      );
    });

    it('applies pagination skip/take from page and limit', async () => {
      (prisma.notification.findMany as jest.Mock).mockResolvedValue([]);
      (prisma.notification.count as jest.Mock).mockResolvedValue(0);

      await notificationsRepository.findManyForUser(userId, { page: 2, limit: 10 });

      expect(prisma.notification.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ skip: 10, take: 10 })
      );
    });

    it('returns the notifications and total from the parallel queries', async () => {
      const notifications = [{ id: 'notif-1' }, { id: 'notif-2' }];
      (prisma.notification.findMany as jest.Mock).mockResolvedValue(notifications);
      (prisma.notification.count as jest.Mock).mockResolvedValue(2);

      const result = await notificationsRepository.findManyForUser(userId, {});

      expect(result).toEqual({ notifications, total: 2 });
    });
  });

  describe('countUnreadForUser', () => {
    it('counts notifications with readAt null for the given user', async () => {
      (prisma.notification.count as jest.Mock).mockResolvedValue(5);

      const result = await notificationsRepository.countUnreadForUser(userId);

      expect(prisma.notification.count).toHaveBeenCalledWith({
        where: { userId, readAt: null },
      });
      expect(result).toBe(5);
    });

    it('recounts when invalidation changes the generation during the database count', async () => {
      const getCache = jest.spyOn(unreadNotificationsCache, 'get').mockResolvedValue(null);
      const getGeneration = jest
        .spyOn(unreadNotificationsCache, 'getGeneration')
        .mockResolvedValueOnce('7')
        .mockResolvedValueOnce('8')
        .mockResolvedValueOnce('8');
      const getLocalGeneration = jest
        .spyOn(unreadNotificationsCache, 'getLocalGeneration')
        .mockReturnValue(0);
      const setCache = jest.spyOn(unreadNotificationsCache, 'set').mockResolvedValue(true);
      (prisma.notification.count as jest.Mock).mockResolvedValueOnce(9).mockResolvedValueOnce(8);

      try {
        await expect(notificationsRepository.countUnreadForUser(userId)).resolves.toBe(8);
        expect(prisma.notification.count).toHaveBeenCalledTimes(2);
        expect(setCache).toHaveBeenCalledWith(userId, 8, '8', 0);
      } finally {
        getCache.mockRestore();
        getGeneration.mockRestore();
        getLocalGeneration.mockRestore();
        setCache.mockRestore();
      }
    });
  });

  describe('markRead', () => {
    it('scopes the update to the given id AND userId, only if currently unread', async () => {
      (prisma.notification.updateMany as jest.Mock).mockResolvedValue({ count: 1 });

      const result = await notificationsRepository.markRead('notif-1', userId);

      expect(prisma.notification.updateMany).toHaveBeenCalledWith({
        where: { id: 'notif-1', userId, readAt: null },
        data: { readAt: expect.any(Date) },
      });
      expect(result).toEqual({ count: 1 });
    });

    it('returns count 0 when the notification does not belong to the caller', async () => {
      (prisma.notification.updateMany as jest.Mock).mockResolvedValue({ count: 0 });

      const result = await notificationsRepository.markRead('notif-1', 'someone-else');

      expect(result).toEqual({ count: 0 });
    });

    it('publishes a read event after successfully marking the item read', async () => {
      (prisma.notification.updateMany as jest.Mock).mockResolvedValue({ count: 1 });

      await notificationsRepository.markRead('notif-1', userId);

      const { publishNotificationEventsToMany } = jest.requireMock(
        '../../src/shared/realtime/notificationStream'
      );
      expect(publishNotificationEventsToMany).toHaveBeenCalledWith([
        { userId, event: { type: 'notification', action: 'read', notificationId: 'notif-1' } },
      ]);
    });
  });

  describe('markUnread', () => {
    it('publishes an updated event after changing an item back to unread', async () => {
      (prisma.notification.updateMany as jest.Mock).mockResolvedValue({ count: 1 });

      await notificationsRepository.markUnread('notif-1', userId);

      const { publishNotificationEventsToMany } = jest.requireMock(
        '../../src/shared/realtime/notificationStream'
      );
      expect(publishNotificationEventsToMany).toHaveBeenCalledWith([
        { userId, event: { type: 'notification', action: 'updated', notificationId: 'notif-1' } },
      ]);
    });
  });

  describe('markAllRead', () => {
    it('marks every unread notification for the user as read and publishes a bulk read event', async () => {
      (prisma.notification.updateMany as jest.Mock).mockResolvedValue({ count: 3 });

      const result = await notificationsRepository.markAllRead(userId);

      expect(prisma.notification.updateMany).toHaveBeenCalledWith({
        where: { userId, readAt: null },
        data: { readAt: expect.any(Date) },
      });
      expect(result).toEqual({ count: 3 });
      const { publishNotificationEventsToMany } = jest.requireMock(
        '../../src/shared/realtime/notificationStream'
      );
      expect(publishNotificationEventsToMany).toHaveBeenCalledWith([
        { userId, event: { type: 'notification', action: 'read' } },
      ]);
    });
  });

  describe('deletion synchronization', () => {
    it('publishes deleted for a single notification after deletion', async () => {
      (prisma.notification.deleteMany as jest.Mock).mockResolvedValue({ count: 1 });

      await notificationsRepository.deleteForUser('notif-1', userId);

      const { publishNotificationEventsToMany } = jest.requireMock(
        '../../src/shared/realtime/notificationStream'
      );
      expect(publishNotificationEventsToMany).toHaveBeenCalledWith([
        { userId, event: { type: 'notification', action: 'deleted', notificationId: 'notif-1' } },
      ]);
    });

    it('publishes a bulk deleted signal after clearing read notifications', async () => {
      (prisma.notification.deleteMany as jest.Mock).mockResolvedValue({ count: 4 });

      await notificationsRepository.deleteAllReadForUser(userId);

      const { publishNotificationEventsToMany } = jest.requireMock(
        '../../src/shared/realtime/notificationStream'
      );
      expect(publishNotificationEventsToMany).toHaveBeenCalledWith([
        { userId, event: { type: 'notification', action: 'deleted' } },
      ]);
    });
  });

  describe('upsertPushSubscription', () => {
    const input = {
      endpoint: 'https://fcm.googleapis.com/fcm/send/abc123',
      keys: { p256dh: 'p256dh-key', auth: 'auth-key' },
    };

    it('delegates to pushSubscriptionsRepository.upsert with a flattened input', async () => {
      (pushSubscriptionsRepository.upsert as jest.Mock).mockResolvedValue({
        id: 'sub-1',
        userId,
        endpoint: input.endpoint,
        p256dh: input.keys.p256dh,
        auth: input.keys.auth,
      });

      await notificationsRepository.upsertPushSubscription(userId, input);

      expect(pushSubscriptionsRepository.upsert).toHaveBeenCalledWith({
        userId,
        endpoint: input.endpoint,
        p256dh: input.keys.p256dh,
        auth: input.keys.auth,
      });
    });
  });

  describe('deletePushSubscription', () => {
    it('delegates to pushSubscriptionsRepository.deleteForUser scoped to userId and endpoint', async () => {
      (pushSubscriptionsRepository.deleteForUser as jest.Mock).mockResolvedValue({ count: 1 });

      const result = await notificationsRepository.deletePushSubscription(
        userId,
        'https://fcm.googleapis.com/fcm/send/abc123'
      );

      expect(pushSubscriptionsRepository.deleteForUser).toHaveBeenCalledWith(
        userId,
        'https://fcm.googleapis.com/fcm/send/abc123'
      );
      expect(result).toEqual({ count: 1 });
    });

    it('returns count 0 when no matching subscription exists (not treated as an error)', async () => {
      (pushSubscriptionsRepository.deleteForUser as jest.Mock).mockResolvedValue({ count: 0 });

      const result = await notificationsRepository.deletePushSubscription(userId, 'https://x/y');

      expect(result).toEqual({ count: 0 });
    });
  });
});
