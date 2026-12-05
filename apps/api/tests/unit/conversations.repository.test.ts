import {
  conversationsRepository,
  messagesRepository,
} from '../../src/modules/engagement/conversations/conversations.repository';
import { prisma } from '../../src/config/prisma';

import { Prisma } from '@prisma/client';

jest.mock('../../src/config/prisma', () => {
  const conversation = {
    findUnique: jest.fn(),
    findFirst: jest.fn(),
    create: jest.fn(),
    findMany: jest.fn(),
    count: jest.fn(),
    update: jest.fn(),
    updateMany: jest.fn(),
  };
  const message = {
    create: jest.fn(),
    findMany: jest.fn(),
    count: jest.fn(),
    update: jest.fn(),
    updateMany: jest.fn(),
  };
  const messageReaction = { upsert: jest.fn(), deleteMany: jest.fn(), findMany: jest.fn() };
  const conversationUserSetting = {
    createMany: jest.fn().mockResolvedValue({ count: 0 }),
    findMany: jest.fn().mockResolvedValue([]),
    findUnique: jest.fn(),
    upsert: jest.fn(),
    updateMany: jest.fn(),
  };
  const executeRaw = jest.fn().mockResolvedValue(1);
  const queryRaw = jest.fn().mockResolvedValue([]);
  const tx = {
    conversation,
    message,
    conversationUserSetting,
    $executeRaw: executeRaw,
    $queryRaw: queryRaw,
  };
  return {
    prisma: {
      ...tx,
      messageReaction,
      $executeRaw: executeRaw,
      $queryRaw: queryRaw,
      $transaction: jest.fn(async (arg: unknown) =>
        typeof arg === 'function' ? (arg as (transaction: unknown) => unknown)(tx) : arg
      ),
    },
  };
});

const conversationWithRelationsInclude = {
  ad: { select: { id: true, title: true, images: true, status: true } },
  buyer: { select: { id: true, name: true, avatarUrl: true } },
  seller: { select: { id: true, name: true, avatarUrl: true } },
  serviceRequest: {
    select: {
      id: true,
      details: true,
      status: true,
      listing: { select: { id: true, title: true, images: true } },
    },
  },
};

const buyerId = 'buyer-1';
const sellerId = 'seller-1';
const adId = 'ad-1';

describe('conversationsRepository', () => {
  beforeEach(() => jest.clearAllMocks());

  describe('findByUserPair', () => {
    // FEAT-CONV-DEDUP: identity is the (buyerId, sellerId) pair
    // regardless of which column either user landed in, so the lookup
    // must check both orderings in one query, not just the exact
    // ordering passed in.
    it('queries by findFirst with both (buyerId, sellerId) orderings', async () => {
      (prisma.conversation.findFirst as jest.Mock).mockResolvedValue(null);

      await conversationsRepository.findByUserPair(buyerId, sellerId);

      expect(prisma.conversation.findFirst).toHaveBeenCalledWith({
        where: {
          OR: [
            { buyerId, sellerId },
            { buyerId: sellerId, sellerId: buyerId },
          ],
        },
      });
      expect(prisma.conversation.findUnique).not.toHaveBeenCalled();
    });
  });

  describe('create', () => {
    it('creates a conversation with the given adId/buyerId/sellerId', async () => {
      (prisma.conversation.create as jest.Mock).mockResolvedValue({ id: 'conv-1' });

      await conversationsRepository.create(buyerId, sellerId, { adId });

      expect(prisma.conversation.create).toHaveBeenCalledWith({
        data: { buyerId, sellerId, adId, serviceRequestId: null, context: undefined },
      });
    });

    it('creates an ad-less conversation with a null adId', async () => {
      (prisma.conversation.create as jest.Mock).mockResolvedValue({ id: 'conv-1' });

      await conversationsRepository.create(buyerId, sellerId);

      expect(prisma.conversation.create).toHaveBeenCalledWith({
        data: { buyerId, sellerId, adId: null, serviceRequestId: null, context: undefined },
      });
    });
  });

  describe('restoreForUser', () => {
    it('restores only the caller inbox row when it was deleted or archived', async () => {
      (prisma.conversationUserSetting.updateMany as jest.Mock).mockResolvedValue({ count: 1 });

      const result = await conversationsRepository.restoreForUser('conv-1', buyerId);

      expect(prisma.conversationUserSetting.updateMany).toHaveBeenCalledWith({
        where: {
          conversationId: 'conv-1',
          userId: buyerId,
          OR: [{ deletedAt: { not: null } }, { archivedAt: { not: null } }],
        },
        data: { deletedAt: null, archivedAt: null },
      });
      expect(result).toEqual({ count: 1 });
    });
  });

  describe('findOrCreate', () => {
    it('returns the existing conversation for the pair without calling create', async () => {
      const existing = { id: 'conv-1', buyerId, sellerId };
      (prisma.conversation.findFirst as jest.Mock).mockResolvedValue(existing);

      const result = await conversationsRepository.findOrCreate(buyerId, sellerId, { adId });

      expect(result).toEqual(existing);
      expect(prisma.conversation.create).not.toHaveBeenCalled();
    });

    it('creates a new conversation when no existing pair is found', async () => {
      (prisma.conversation.findFirst as jest.Mock).mockResolvedValue(null);
      const created = { id: 'conv-1', buyerId, sellerId, adId };
      (prisma.conversation.create as jest.Mock).mockResolvedValue(created);

      const result = await conversationsRepository.findOrCreate(buyerId, sellerId, { adId });

      expect(prisma.conversation.create).toHaveBeenCalledWith({
        data: { buyerId, sellerId, adId, serviceRequestId: null, context: undefined },
      });
      expect(result).toEqual(created);
    });

    // The core race-condition guarantee: two concurrent callers can both
    // pass the initial findFirst (neither sees the other's row yet), then
    // both call create(). The loser's insert violates the DB's
    // @@unique([buyerId, sellerId]) and throws P2002 — that must be
    // caught and turned into "fetch and return the winner's row", not a
    // user-facing error, and must never leave the caller with zero
    // conversations or an unhandled rejection.
    it('on a P2002 unique conflict, refetches and returns the winning conversation instead of throwing', async () => {
      (prisma.conversation.findFirst as jest.Mock).mockResolvedValueOnce(null);
      const conflictError = new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: 'test',
        meta: { target: ['buyerId', 'sellerId'] },
      });
      (prisma.conversation.create as jest.Mock).mockRejectedValue(conflictError);
      const winner = { id: 'conv-winner', buyerId, sellerId };
      (prisma.conversation.findFirst as jest.Mock).mockResolvedValueOnce(winner);

      const result = await conversationsRepository.findOrCreate(buyerId, sellerId, { adId });

      expect(result).toEqual(winner);
      expect(prisma.conversation.findFirst).toHaveBeenCalledTimes(2);
    });

    it('refetches the canonical conversation after the unordered-pair expression index rejects a reverse-direction race', async () => {
      (prisma.conversation.findFirst as jest.Mock).mockResolvedValueOnce(null);
      const conflictError = Object.assign(
        new Error('duplicate key violates unique constraint conversations_unordered_pair_key'),
        { code: '23505', meta: { constraint: 'conversations_unordered_pair_key' } }
      );
      (prisma.conversation.create as jest.Mock).mockRejectedValue(conflictError);
      const winner = { id: 'conv-winner', buyerId: sellerId, sellerId: buyerId };
      (prisma.conversation.findFirst as jest.Mock).mockResolvedValueOnce(winner);

      const result = await conversationsRepository.findOrCreate(buyerId, sellerId, { adId });

      expect(result).toEqual(winner);
      expect(prisma.conversation.findFirst).toHaveBeenCalledTimes(2);
    });

    it('rethrows a P2002 conflict if the refetch somehow still finds nothing', async () => {
      (prisma.conversation.findFirst as jest.Mock).mockResolvedValue(null);
      const conflictError = new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: 'test',
        meta: { target: ['buyerId', 'sellerId'] },
      });
      (prisma.conversation.create as jest.Mock).mockRejectedValue(conflictError);

      await expect(conversationsRepository.findOrCreate(buyerId, sellerId)).rejects.toBe(
        conflictError
      );
    });

    it('rethrows a non-P2002 error from create without swallowing it', async () => {
      (prisma.conversation.findFirst as jest.Mock).mockResolvedValue(null);
      const dbError = new Error('connection lost');
      (prisma.conversation.create as jest.Mock).mockRejectedValue(dbError);

      await expect(conversationsRepository.findOrCreate(buyerId, sellerId)).rejects.toBe(dbError);
    });
  });

  describe('findById', () => {
    it('queries by id with the full relations include', async () => {
      (prisma.conversation.findUnique as jest.Mock).mockResolvedValue(null);

      await conversationsRepository.findById('conv-1');

      expect(prisma.conversation.findUnique).toHaveBeenCalledWith({
        where: { id: 'conv-1' },
        include: conversationWithRelationsInclude,
      });
    });
  });

  describe('findManyForUser', () => {
    it('filters by buyerId OR sellerId, ordered by updatedAt desc, with a per-conversation unread _count', async () => {
      (prisma.conversation.findMany as jest.Mock).mockResolvedValue([]);
      (prisma.conversation.count as jest.Mock).mockResolvedValue(0);

      await conversationsRepository.findManyForUser(buyerId, {});

      // Only conversations the caller has not archived/deleted (per-user
      // ConversationUserSetting row) are listed by default.
      const expectedWhere = {
        OR: [{ buyerId }, { sellerId: buyerId }],
        userSettings: { some: { userId: buyerId, archivedAt: null, deletedAt: null } },
      };
      expect(prisma.conversation.findMany).toHaveBeenCalledWith({
        where: expectedWhere,
        include: {
          ...conversationWithRelationsInclude,
          _count: {
            select: {
              messages: { where: { senderId: { not: buyerId }, readAt: null, deletedAt: null } },
            },
          },
          messages: {
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: 1,
          },
          userSettings: { where: { userId: buyerId }, take: 1 },
        },
        orderBy: { updatedAt: 'desc' },
        skip: 0,
        take: 20,
      });
      expect(prisma.conversation.count).toHaveBeenCalledWith({ where: expectedWhere });
    });

    it('combines search, unread, and source filters without overwriting the participant scope', async () => {
      (prisma.conversation.findMany as jest.Mock).mockResolvedValue([]);
      (prisma.conversation.count as jest.Mock).mockResolvedValue(0);

      await conversationsRepository.findManyForUser(buyerId, {
        q: 'دراجة',
        unreadOnly: true,
        source: 'stores',
      });

      const where = (prisma.conversation.findMany as jest.Mock).mock.calls[0][0].where;
      expect(where.OR).toEqual([{ buyerId }, { sellerId: buyerId }]);
      expect(where.userSettings).toEqual({
        some: { userId: buyerId, archivedAt: null, deletedAt: null },
      });
      expect(where.AND).toEqual(
        expect.arrayContaining([
          { messages: { some: { senderId: { not: buyerId }, readAt: null, deletedAt: null } } },
          { context: { path: ['type'], equals: 'product' } },
          {
            OR: expect.arrayContaining([
              { buyer: { is: { name: { contains: 'دراجة', mode: 'insensitive' } } } },
              { seller: { is: { name: { contains: 'دراجة', mode: 'insensitive' } } } },
            ]),
          },
        ])
      );
      expect(prisma.conversation.count).toHaveBeenCalledWith({ where });
    });

    it('includes null-context conversations in the non-store source filter', async () => {
      (prisma.conversation.findMany as jest.Mock).mockResolvedValue([]);
      (prisma.conversation.count as jest.Mock).mockResolvedValue(0);

      await conversationsRepository.findManyForUser(buyerId, { source: 'users' });

      const where = (prisma.conversation.findMany as jest.Mock).mock.calls[0][0].where;
      expect(where.OR).toEqual([{ buyerId }, { sellerId: buyerId }]);
      expect(where.AND).toEqual(
        expect.arrayContaining([
          {
            OR: expect.arrayContaining([
              { context: { equals: Prisma.DbNull } },
              { context: { equals: Prisma.JsonNull } },
              { NOT: { context: { path: ['type'], equals: 'product' } } },
            ]),
          },
        ])
      );
    });

    it('applies pagination skip/take from page and limit', async () => {
      (prisma.conversation.findMany as jest.Mock).mockResolvedValue([]);
      (prisma.conversation.count as jest.Mock).mockResolvedValue(0);

      await conversationsRepository.findManyForUser(buyerId, { page: 3, limit: 10 });

      expect(prisma.conversation.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ skip: 20, take: 10 })
      );
    });

    // findManyForUser now maps _count.messages onto a flat
    // unreadCount field per conversation and drops _count from the
    // returned shape — this locks in that mapping.
    // also maps the included `messages` (newest first, take 1)
    // onto a flat lastMessage field, falling back to null when absent.
    it('maps _count.messages onto a flat unreadCount and strips _count', async () => {
      const conversations = [
        { id: 'conv-1', _count: { messages: 3 }, messages: [{ id: 'msg-1', body: 'hi' }] },
        { id: 'conv-2', _count: { messages: 0 }, messages: [] },
      ];
      (prisma.conversation.findMany as jest.Mock).mockResolvedValue(conversations);
      (prisma.conversation.count as jest.Mock).mockResolvedValue(2);

      const result = await conversationsRepository.findManyForUser(buyerId, {});

      expect(result).toEqual({
        conversations: [
          {
            id: 'conv-1',
            unreadCount: 3,
            lastMessage: { id: 'msg-1', body: 'hi' },
            mySettings: null,
          },
          { id: 'conv-2', unreadCount: 0, lastMessage: null, mySettings: null },
        ],
        total: 2,
      });
    });
  });

  describe('message media cleanup', () => {
    it('queues image, audio, and raw attachment cleanup in the same transaction as soft-delete', async () => {
      const deletedAt = new Date('2026-11-02T10:00:00.000Z');
      (prisma.message.update as jest.Mock).mockResolvedValue({
        id: 'msg-media',
        deletedAt,
        imageUrl: 'https://res.cloudinary.com/demo/image/upload/v1/chat/image-1.jpg',
        audioUrl: 'https://res.cloudinary.com/demo/video/upload/v1/chat/audio-1.mp3',
        fileUrl: 'https://res.cloudinary.com/demo/raw/upload/v1/chat-files/report.pdf',
      });

      const result = await messagesRepository.softDelete('msg-media');

      expect(result.deletedAt).toEqual(deletedAt);
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(prisma.message.update).toHaveBeenCalledWith({
        where: { id: 'msg-media' },
        data: { deletedAt: expect.any(Date) },
      });
      expect(prisma.$executeRaw).toHaveBeenCalledTimes(3);
    });
  });
});

describe('messagesRepository', () => {
  beforeEach(() => jest.clearAllMocks());

  describe('create', () => {
    it('creates a message with conversationId/senderId/body', async () => {
      (prisma.message.create as jest.Mock).mockResolvedValue({ id: 'msg-1' });

      await messagesRepository.create('conv-1', buyerId, 'Hello');

      expect(prisma.message.create).toHaveBeenCalledWith({
        data: {
          conversationId: 'conv-1',
          senderId: buyerId,
          body: 'Hello',
          // Optional attachments / idempotency key default to null.
          imageUrl: null,
          audioUrl: null,
          fileUrl: null,
          fileName: null,
          fileMimeType: null,
          fileSize: null,
          clientOperationId: null,
          replyToMessageId: null,
        },
        include: {
          replyToMessage: {
            select: { id: true, senderId: true, body: true, deletedAt: true, createdAt: true },
          },
        },
      });
    });

    it('persists a reply target and loads only the quoted-message preview', async () => {
      (prisma.message.create as jest.Mock).mockResolvedValue({ id: 'msg-reply' });

      await messagesRepository.create(
        'conv-1',
        buyerId,
        'Reply',
        null,
        null,
        null,
        'op-1',
        'msg-parent'
      );

      expect(prisma.message.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ replyToMessageId: 'msg-parent' }),
          include: {
            replyToMessage: {
              select: { id: true, senderId: true, body: true, deletedAt: true, createdAt: true },
            },
          },
        })
      );
    });
  });

  it('atomically restores archived/deleted inbox rows when a new message is committed', async () => {
    (prisma.message.create as jest.Mock).mockResolvedValue({ id: 'msg-atomic' });

    await messagesRepository.create('conv-1', buyerId, 'Hello');

    expect(prisma.conversationUserSetting.updateMany).toHaveBeenCalledWith({
      // only rows that are actually hidden are touched
      where: {
        conversationId: 'conv-1',
        OR: [{ deletedAt: { not: null } }, { archivedAt: { not: null } }],
      },
      data: { deletedAt: null, archivedAt: null },
    });
  });

  describe('reactions', () => {
    it('uses the composite key to add a reaction idempotently', async () => {
      (prisma.messageReaction.upsert as jest.Mock).mockResolvedValue({ messageId: 'msg-1' });

      await messagesRepository.setReaction('msg-1', buyerId, '❤️', true);

      expect(prisma.messageReaction.upsert).toHaveBeenCalledWith({
        where: { messageId_userId_emoji: { messageId: 'msg-1', userId: buyerId, emoji: '❤️' } },
        create: { messageId: 'msg-1', userId: buyerId, emoji: '❤️' },
        update: {},
      });
    });

    it('removes only the current user reaction for the selected emoji', async () => {
      (prisma.messageReaction.deleteMany as jest.Mock).mockResolvedValue({ count: 1 });

      await messagesRepository.setReaction('msg-1', buyerId, '❤️', false);

      expect(prisma.messageReaction.deleteMany).toHaveBeenCalledWith({
        where: { messageId: 'msg-1', userId: buyerId, emoji: '❤️' },
      });
    });
  });

  describe('findManyByConversationId', () => {
    it('uses deterministic newest-first ordering and fetches one extra row for cursor pagination', async () => {
      (prisma.message.findMany as jest.Mock).mockResolvedValue([]);
      (prisma.message.count as jest.Mock).mockResolvedValue(0);

      const result = await messagesRepository.findManyByConversationId('conv-1', {});

      expect(prisma.message.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { conversationId: 'conv-1' },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: 31,
        })
      );
      expect(result).toEqual({ messages: [], total: 0, nextCursor: null });
    });

    it('applies a stable before cursor instead of OFFSET', async () => {
      (prisma.message.findMany as jest.Mock).mockResolvedValue([]);
      (prisma.message.count as jest.Mock).mockResolvedValue(0);
      const before = Buffer.from(
        JSON.stringify({ createdAt: '2026-01-01T00:00:00.000Z', id: 'msg-10' })
      ).toString('base64url');

      await messagesRepository.findManyByConversationId('conv-1', { before, limit: 10 });

      expect(prisma.message.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            conversationId: 'conv-1',
            OR: [
              { createdAt: { lt: new Date('2026-01-01T00:00:00.000Z') } },
              { createdAt: new Date('2026-01-01T00:00:00.000Z'), id: { lt: 'msg-10' } },
            ],
          },
          take: 11,
        })
      );
    });

    it('skips the full-thread COUNT for cursor-mode requests', async () => {
      (prisma.message.findMany as jest.Mock).mockResolvedValue([]);
      const result = await messagesRepository.findManyByConversationId('conv-1', {
        limit: 50,
        cursor: true,
      });
      expect(prisma.message.count).not.toHaveBeenCalled();
      expect(result.total).toBeNull();
    });

    it('returns a cursor only when another older row exists', async () => {
      const rows = [
        { id: 'msg-2', createdAt: new Date('2026-01-02T00:00:00.000Z') },
        { id: 'msg-1', createdAt: new Date('2026-01-01T00:00:00.000Z') },
      ];
      (prisma.message.findMany as jest.Mock).mockResolvedValue(rows);
      (prisma.message.count as jest.Mock).mockResolvedValue(2);

      const result = await messagesRepository.findManyByConversationId('conv-1', { limit: 1 });

      expect(result.messages).toEqual([rows[0]]);
      expect(result.total).toBe(2);
      expect(result.nextCursor).toBeTruthy();
    });
  });

  describe('markReadForRecipient', () => {
    it('marks unread messages not sent by the recipient as read', async () => {
      (prisma.message.updateMany as jest.Mock).mockResolvedValue({ count: 3 });

      const result = await messagesRepository.markReadForRecipient('conv-1', buyerId);

      expect(prisma.message.updateMany).toHaveBeenCalledWith({
        where: {
          conversationId: 'conv-1',
          senderId: { not: buyerId },
          readAt: null,
          deletedAt: null,
        },
        data: { readAt: expect.any(Date) },
      });
      expect(result).toEqual({ count: 3 });
    });
  });

  describe('markReadForRecipientWithDetails', () => {
    it('returns the exact IDs transitioned by the PostgreSQL UPDATE', async () => {
      const readAt = new Date('2026-11-27T10:00:00.000Z');
      (prisma.$queryRaw as jest.Mock).mockResolvedValueOnce([
        { id: 'msg-1', readAt },
        { id: 'msg-2', readAt },
      ]);

      const result = await messagesRepository.markReadForRecipientWithDetails('conv-1', buyerId);

      expect(prisma.$transaction).toHaveBeenCalled();
      expect(result).toEqual({ count: 2, messageIds: ['msg-1', 'msg-2'], readAt });
    });
  });

  describe('countUnreadConversationsForUser', () => {
    it('counts conversations with at least one unread inbound message', async () => {
      (prisma.conversation.count as jest.Mock).mockResolvedValue(2);

      const result = await messagesRepository.countUnreadConversationsForUser(buyerId);

      expect(prisma.conversation.count).toHaveBeenCalledWith({
        where: {
          OR: [{ buyerId }, { sellerId: buyerId }],
          userSettings: { some: { userId: buyerId, deletedAt: null } },
          messages: { some: { senderId: { not: buyerId }, readAt: null, deletedAt: null } },
        },
      });
      expect(result).toBe(2);
    });
  });
});
