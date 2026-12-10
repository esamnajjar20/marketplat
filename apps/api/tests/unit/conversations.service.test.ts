import { conversationsService } from '../../src/modules/engagement/conversations/conversations.service';
import { conversationsRepository, messagesRepository } from '../../src/modules/engagement/conversations/conversations.repository';
import { adsRepository } from '../../src/modules/classifieds/ads/ads.repository';
import { usersRepository } from '../../src/modules/identity/users/users.repository';
import { serviceRequestsRepository } from '../../src/modules/services/service-requests/service-requests.repository';
import { notificationEvents } from '../../src/modules/engagement/notifications';
import { blockedUsersService } from '../../src/modules/trust/blocked-users';
import { presence } from '../../src/shared/realtime/presence';
import { cacheRedis } from '../../src/config/redis';
import { NotFoundError } from '../../src/shared/errors/NotFoundError';
import { ForbiddenError } from '../../src/shared/errors/ForbiddenError';
import { BadRequestError } from '../../src/shared/errors/BadRequestError';

jest.mock('../../src/modules/engagement/conversations/conversations.repository');
jest.mock('../../src/modules/classifieds/ads/ads.repository');
jest.mock('../../src/modules/identity/users/users.repository');
jest.mock('../../src/modules/services/service-requests/service-requests.repository');
jest.mock('../../src/modules/engagement/notifications', () => ({
  notificationEvents: { onNewMessage: jest.fn() },
  notificationsService: { markConversationNotificationsRead: jest.fn().mockResolvedValue({ count: 0 }) },
}));
jest.mock('../../src/modules/trust/blocked-users', () => ({
  blockedUsersService: {
    isBlockedEitherDirection: jest.fn(),
    isBlockedBy: jest.fn(),
    getBlockedIdsByBlocker: jest.fn(),
  },
}));
jest.mock('../../src/shared/realtime/presence', () => ({
  presence: {
    getPresence: jest.fn().mockResolvedValue({}),
    touch: jest.fn(),
  },
}));
jest.mock('../../src/shared/observability/logger', () => ({
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() },
}));
jest.mock('../../src/modules/engagement/activity', () => ({
  activityService: { record: jest.fn() },
  activityTemplates: {
    messageSent: jest.fn().mockReturnValue({ type: 'MESSAGE_SENT' }),
  },
}));

const buyerId = 'buyer-1';
const sellerId = 'seller-1';
const adId = 'ad-1';

const mockAd = { id: adId, userId: sellerId, status: 'ACTIVE' } as any;

const mockConversation = {
  id: 'conv-1',
  adId,
  buyerId,
  sellerId,
  ad: { id: adId, title: 'Ad title', images: [], status: 'ACTIVE' },
  buyer: { id: buyerId, name: 'Buyer Name', avatarUrl: null },
  seller: { id: sellerId, name: 'Seller Name', avatarUrl: null },
} as any;


jest.mock('../../src/shared/realtime/notificationStream', () => ({
  publishNotificationEvent: jest.fn().mockResolvedValue(undefined),
  publishNotificationEventToMany: jest.fn().mockResolvedValue(undefined),
}));

describe('conversationsService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (notificationEvents.onNewMessage as jest.Mock).mockResolvedValue(undefined);
    (blockedUsersService.isBlockedEitherDirection as jest.Mock).mockResolvedValue(false);
    (blockedUsersService.isBlockedBy as jest.Mock).mockResolvedValue(false);
    (blockedUsersService.getBlockedIdsByBlocker as jest.Mock).mockResolvedValue([]);
    (presence.getPresence as jest.Mock).mockResolvedValue({});
    (messagesRepository.markReadForRecipientWithDetails as jest.Mock).mockResolvedValue({
      count: 0,
      messageIds: [],
      readAt: null,
    });
  });

  describe('startFromAd', () => {
    it('throws NotFoundError when the ad does not exist', async () => {
      (adsRepository.findById as jest.Mock).mockResolvedValue(null);

      await expect(conversationsService.startFromAd(buyerId, adId)).rejects.toThrow(NotFoundError);
    });

    it('throws NotFoundError when the ad is DELETED', async () => {
      (adsRepository.findById as jest.Mock).mockResolvedValue({ ...mockAd, status: 'DELETED' });

      await expect(conversationsService.startFromAd(buyerId, adId)).rejects.toThrow(NotFoundError);
    });

    it('throws BadRequestError when the caller is the ad owner', async () => {
      (adsRepository.findById as jest.Mock).mockResolvedValue(mockAd);

      await expect(conversationsService.startFromAd(sellerId, adId)).rejects.toThrow(
        BadRequestError
      );
      expect(conversationsRepository.findOrCreate).not.toHaveBeenCalled();
    });

    it('delegates to findOrCreate for the (buyer, seller) pair with adId as context', async () => {
      (adsRepository.findById as jest.Mock).mockResolvedValue(mockAd);
      (conversationsRepository.findOrCreate as jest.Mock).mockResolvedValue(mockConversation);

      const result = await conversationsService.startFromAd(buyerId, adId);

      expect(conversationsRepository.findOrCreate).toHaveBeenCalledWith(buyerId, sellerId, {
        adId,
        listingContext: {
          type: 'ad', id: adId, title: mockAd.title, imageUrl: mockAd.images?.[0] ?? null,
          url: `/ads/${adId}`,
        },
      });
      expect(result).toEqual(mockConversation);
    });

    // FEAT-CONV-DEDUP: the same seller's second (or third) ad must
    // resolve to the exact same conversation as the first — this is
    // the specific behavior findOrCreate's pair-based (not ad-based)
    // lookup exists to guarantee. Modeled here as the repository
    // returning the same row for two different adIds against the same
    // buyer/seller pair, since findOrCreate itself is unit-tested in
    // conversations.repository.test.ts.
    it('broadcasts a reopen event when the caller restores a hidden conversation', async () => {
      (adsRepository.findById as jest.Mock).mockResolvedValue(mockAd);
      (conversationsRepository.findOrCreate as jest.Mock).mockResolvedValue(mockConversation);
      (conversationsRepository.restoreForUser as jest.Mock).mockResolvedValue({ count: 1 });

      await conversationsService.startFromAd(buyerId, adId);

      const { publishNotificationEvent } = require('../../src/shared/realtime/notificationStream');
      expect(publishNotificationEvent).toHaveBeenCalledWith(buyerId, {
        type: 'conversation:updated', conversationId: 'conv-1', action: 'updated',
      });
    });

    it('reuses the same conversation across multiple different ads from the same seller', async () => {
      const otherAdId = 'ad-2';
      (adsRepository.findById as jest.Mock)
        .mockResolvedValueOnce(mockAd)
        .mockResolvedValueOnce({ ...mockAd, id: otherAdId });
      (conversationsRepository.findOrCreate as jest.Mock).mockResolvedValue(mockConversation);

      const first = await conversationsService.startFromAd(buyerId, adId);
      const second = await conversationsService.startFromAd(buyerId, otherAdId);

      expect(first.id).toBe(mockConversation.id);
      expect(second.id).toBe(mockConversation.id);
      expect(conversationsRepository.findOrCreate).toHaveBeenNthCalledWith(1, buyerId, sellerId, {
        adId,
        listingContext: {
          type: 'ad', id: adId, title: mockAd.title, imageUrl: mockAd.images?.[0] ?? null,
          url: `/ads/${adId}`,
        },
      });
      expect(conversationsRepository.findOrCreate).toHaveBeenNthCalledWith(2, buyerId, sellerId, {
        adId: otherAdId,
        listingContext: {
          type: 'ad', id: otherAdId, title: mockAd.title, imageUrl: mockAd.images?.[0] ?? null,
          url: `/ads/${otherAdId}`,
        },
      });
    });

    it('throws ForbiddenError when either party has blocked the other', async () => {
      (adsRepository.findById as jest.Mock).mockResolvedValue(mockAd);
      (blockedUsersService.isBlockedEitherDirection as jest.Mock).mockResolvedValue(true);

      await expect(conversationsService.startFromAd(buyerId, adId)).rejects.toThrow(
        ForbiddenError
      );
      expect(blockedUsersService.isBlockedEitherDirection).toHaveBeenCalledWith(buyerId, sellerId);
      expect(conversationsRepository.findOrCreate).not.toHaveBeenCalled();
    });
  });

  describe('startFromUser', () => {
    const mockTarget = { id: sellerId, name: 'Seller Name', isActive: true } as any;
    const mockConversationNoAd = { ...mockConversation, adId: null, ad: null };

    it('throws NotFoundError when the target user does not exist', async () => {
      (usersRepository.findPublicById as jest.Mock).mockResolvedValue(null);

      await expect(conversationsService.startFromUser(buyerId, sellerId)).rejects.toThrow(
        NotFoundError
      );
    });

    it('throws NotFoundError when the target user is inactive', async () => {
      (usersRepository.findPublicById as jest.Mock).mockResolvedValue({
        ...mockTarget,
        isActive: false,
      });

      await expect(conversationsService.startFromUser(buyerId, sellerId)).rejects.toThrow(
        NotFoundError
      );
    });

    it('throws BadRequestError when the caller targets themselves', async () => {
      (usersRepository.findPublicById as jest.Mock).mockResolvedValue({
        ...mockTarget,
        id: buyerId,
      });

      await expect(conversationsService.startFromUser(buyerId, buyerId)).rejects.toThrow(
        BadRequestError
      );
      expect(conversationsRepository.findOrCreate).not.toHaveBeenCalled();
    });

    it('throws ForbiddenError when either party has blocked the other', async () => {
      (usersRepository.findPublicById as jest.Mock).mockResolvedValue(mockTarget);
      (blockedUsersService.isBlockedEitherDirection as jest.Mock).mockResolvedValue(true);

      await expect(conversationsService.startFromUser(buyerId, sellerId)).rejects.toThrow(
        ForbiddenError
      );
      expect(conversationsRepository.findOrCreate).not.toHaveBeenCalled();
    });

    it('delegates to findOrCreate for the (buyer, seller) pair with no context', async () => {
      (usersRepository.findPublicById as jest.Mock).mockResolvedValue(mockTarget);
      (conversationsRepository.findOrCreate as jest.Mock).mockResolvedValue(mockConversationNoAd);

      const result = await conversationsService.startFromUser(buyerId, sellerId);

      expect(conversationsRepository.findOrCreate).toHaveBeenCalledWith(buyerId, sellerId, { listingContext: undefined });
      expect(result).toEqual(mockConversationNoAd);
    });
  });

  describe('startFromServiceRequest', () => {
    const requestId = 'req-1';
    const mockRequest = {
      id: requestId,
      customerId: buyerId,
      listing: { provider: { sellerProfile: { userId: sellerId } } },
    } as any;

    it('throws NotFoundError when the service request does not exist', async () => {
      (serviceRequestsRepository.findById as jest.Mock).mockResolvedValue(null);

      await expect(
        conversationsService.startFromServiceRequest(buyerId, requestId)
      ).rejects.toThrow(NotFoundError);
    });

    it('throws ForbiddenError when the caller is neither the customer nor the provider', async () => {
      (serviceRequestsRepository.findById as jest.Mock).mockResolvedValue(mockRequest);

      await expect(
        conversationsService.startFromServiceRequest('stranger-1', requestId)
      ).rejects.toThrow(ForbiddenError);
      expect(conversationsRepository.findOrCreate).not.toHaveBeenCalled();
    });

    it('throws ForbiddenError when either party has blocked the other', async () => {
      (serviceRequestsRepository.findById as jest.Mock).mockResolvedValue(mockRequest);
      (blockedUsersService.isBlockedEitherDirection as jest.Mock).mockResolvedValue(true);

      await expect(
        conversationsService.startFromServiceRequest(buyerId, requestId)
      ).rejects.toThrow(ForbiddenError);
      expect(conversationsRepository.findOrCreate).not.toHaveBeenCalled();
    });

    it('delegates to findOrCreate for the (customer, provider) pair with serviceRequestId as context', async () => {
      (serviceRequestsRepository.findById as jest.Mock).mockResolvedValue(mockRequest);
      (conversationsRepository.findOrCreate as jest.Mock).mockResolvedValue(mockConversation);

      const result = await conversationsService.startFromServiceRequest(buyerId, requestId);

      expect(conversationsRepository.findOrCreate).toHaveBeenCalledWith(buyerId, sellerId, {
        serviceRequestId: requestId,
        listingContext: {
          type: 'service', id: mockRequest.listing.id, title: mockRequest.listing.title,
          imageUrl: mockRequest.listing.images?.[0] ?? null,
          url: `/services/${mockRequest.listing.id}`,
        },
      });
      expect(result).toEqual(mockConversation);
    });

    // Scenario 5 from the design: if this customer/provider pair already
    // has a thread (started via an ad, a direct profile message, or a
    // different request), starting from a new service request between
    // the same two people must resolve to that same conversation, not a
    // second one. findOrCreate's pair-based lookup is what guarantees
    // this — this test locks in that startFromServiceRequest actually
    // goes through it rather than any request-specific shortcut.
    it('reuses an existing conversation for the pair when one already exists', async () => {
      (serviceRequestsRepository.findById as jest.Mock).mockResolvedValue(mockRequest);
      (conversationsRepository.findOrCreate as jest.Mock).mockResolvedValue(mockConversation);

      const result = await conversationsService.startFromServiceRequest(buyerId, requestId);

      expect(result.id).toBe(mockConversation.id);
    });

    it('either party (customer or provider) resolves to the same call shape', async () => {
      (serviceRequestsRepository.findById as jest.Mock).mockResolvedValue(mockRequest);
      (conversationsRepository.findOrCreate as jest.Mock).mockResolvedValue(mockConversation);

      await conversationsService.startFromServiceRequest(sellerId, requestId);

      expect(conversationsRepository.findOrCreate).toHaveBeenCalledWith(buyerId, sellerId, {
        serviceRequestId: requestId,
        listingContext: {
          type: 'service', id: mockRequest.listing.id, title: mockRequest.listing.title,
          imageUrl: mockRequest.listing.images?.[0] ?? null,
          url: `/services/${mockRequest.listing.id}`,
        },
      });
    });
  });

  describe('getConversationById', () => {
    it('throws NotFoundError when the conversation does not exist', async () => {
      (conversationsRepository.findByIdForUser as jest.Mock).mockResolvedValue(null);

      await expect(conversationsService.getConversationById(buyerId, 'conv-1')).rejects.toThrow(
        NotFoundError
      );
    });

    it('throws ForbiddenError when the caller is neither buyer nor seller', async () => {
      (conversationsRepository.findByIdForUser as jest.Mock).mockResolvedValue({ ...mockConversation, mySettings: null });

      await expect(
        conversationsService.getConversationById('stranger-1', 'conv-1')
      ).rejects.toThrow(ForbiddenError);
    });

    it('returns the conversation when the caller is the buyer', async () => {
      (conversationsRepository.findByIdForUser as jest.Mock).mockResolvedValue({ ...mockConversation, mySettings: null });

      const result = await conversationsService.getConversationById(buyerId, 'conv-1');

      expect(blockedUsersService.isBlockedBy).toHaveBeenCalledWith(buyerId, sellerId);
      expect(presence.getPresence).toHaveBeenCalledWith([sellerId]);
      expect(result).toEqual({
        ...mockConversation,
        mySettings: null,
        isBlockedByMe: false,
        otherPartyPresence: { online: false, lastSeenAt: null },
      });
    });

    it('bundles the other participant presence into the conversation response', async () => {
      (conversationsRepository.findByIdForUser as jest.Mock).mockResolvedValue({ ...mockConversation, mySettings: null });
      (presence.getPresence as jest.Mock).mockResolvedValue({
        [sellerId]: { online: true, lastSeenAt: '2026-11-08T10:00:00.000Z' },
      });

      const result = await conversationsService.getConversationById(buyerId, 'conv-1');

      expect(result.otherPartyPresence).toEqual({
        online: true,
        lastSeenAt: '2026-11-08T10:00:00.000Z',
      });
    });

    it('returns the conversation when the caller is the seller', async () => {
      (conversationsRepository.findByIdForUser as jest.Mock).mockResolvedValue({ ...mockConversation, mySettings: null });

      const result = await conversationsService.getConversationById(sellerId, 'conv-1');

      expect(blockedUsersService.isBlockedBy).toHaveBeenCalledWith(sellerId, buyerId);
      expect(presence.getPresence).toHaveBeenCalledWith([buyerId]);
      expect(result).toEqual({
        ...mockConversation,
        mySettings: null,
        isBlockedByMe: false,
        otherPartyPresence: { online: false, lastSeenAt: null },
      });
    });
  });

  describe('getMyConversations', () => {
    // separate from the shared mockConversation above —
    // only findManyForUser's result shape (ConversationListItem) has
    // unreadCount; other mockConversation consumers in this file use
    // the plain ConversationWithRelations shape and shouldn't need to
    // know about it.
    const mockConversationListItem = { ...mockConversation, unreadCount: 2 };

    it('returns paginated conversations (including unreadCount) with defaulted page/limit meta', async () => {
      (conversationsRepository.findManyForUser as jest.Mock).mockResolvedValue({
        conversations: [mockConversationListItem],
        total: 1,
      });

      const result = await conversationsService.getMyConversations(buyerId, {});

      expect(blockedUsersService.getBlockedIdsByBlocker).toHaveBeenCalledWith(buyerId, [sellerId]);
      expect(result.items).toEqual([{ ...mockConversationListItem, isBlockedByMe: false }]);
      expect(result.items[0].unreadCount).toBe(2);
      expect(result.meta.page).toBe(1);
      expect(result.meta.limit).toBe(20);
      expect(result.meta.total).toBe(1);
    });

    it('redacts a soft-deleted attachment preview before returning the inbox list', async () => {
      const deletedAt = new Date('2026-11-27T10:00:00.000Z');
      const item = {
        ...mockConversation,
        unreadCount: 0,
        lastMessage: {
          id: 'msg-deleted', conversationId: 'conv-1', senderId: sellerId,
          body: 'private caption', imageUrl: 'https://media.example/image',
          audioUrl: 'https://media.example/audio', fileUrl: 'https://media.example/file',
          fileName: 'private.pdf', fileMimeType: 'application/pdf', fileSize: 123,
          readAt: null, deletedAt,
          createdAt: new Date('2026-11-27T09:00:00.000Z'),
        },
      };
      (conversationsRepository.findManyForUser as jest.Mock).mockResolvedValue({ conversations: [item], total: 1 });

      const result = await conversationsService.getMyConversations(buyerId, {});

      expect(result.items[0].lastMessage).toEqual(expect.objectContaining({
        body: '', imageUrl: null, audioUrl: null, fileUrl: null,
        fileName: null, fileMimeType: null, fileSize: null, deletedAt,
      }));
    });

    it('decorates the current page from one batch of blocked ids', async () => {
      (conversationsRepository.findManyForUser as jest.Mock).mockResolvedValue({
        conversations: [mockConversationListItem],
        total: 1,
      });
      (blockedUsersService.getBlockedIdsByBlocker as jest.Mock).mockResolvedValue([sellerId]);

      const result = await conversationsService.getMyConversations(buyerId, {});

      expect(result.items[0].isBlockedByMe).toBe(true);
      expect(blockedUsersService.getBlockedIdsByBlocker).toHaveBeenCalledTimes(1);
    });

    it('passes search, unread, and source filters explicitly to the repository', async () => {
      (conversationsRepository.findManyForUser as jest.Mock).mockResolvedValue({ conversations: [], total: 0 });

      await conversationsService.getMyConversations(buyerId, {
        q: 'دراجة',
        unreadOnly: true,
        source: 'stores',
      });

      expect(conversationsRepository.findManyForUser).toHaveBeenCalledWith(buyerId, {
        q: 'دراجة',
        unreadOnly: true,
        source: 'stores',
      });
    });

    it('passes explicit page/limit through to the repository and meta', async () => {
      (conversationsRepository.findManyForUser as jest.Mock).mockResolvedValue({
        conversations: [],
        total: 0,
      });

      const result = await conversationsService.getMyConversations(buyerId, { page: 2, limit: 5 });

      expect(conversationsRepository.findManyForUser).toHaveBeenCalledWith(buyerId, {
        page: 2,
        limit: 5,
      });
      expect(result.meta.page).toBe(2);
      expect(result.meta.limit).toBe(5);
    });
  });

  describe('sendMessage', () => {
    const mockMessage = {
      id: 'msg-1',
      conversationId: 'conv-1',
      senderId: buyerId,
      body: 'Hi',
      readAt: null,
      deletedAt: null,
      createdAt: new Date('2024-01-01T00:00:00.000Z'),
    } as any;

    it('throws NotFoundError when the conversation does not exist', async () => {
      (conversationsRepository.findByIdForUser as jest.Mock).mockResolvedValue(null);

      await expect(conversationsService.sendMessage(buyerId, 'conv-1', { body: 'Hi' })).rejects.toThrow(
        NotFoundError
      );
    });

    it('throws ForbiddenError when the caller is not a party to the conversation', async () => {
      (conversationsRepository.findByIdForUser as jest.Mock).mockResolvedValue(mockConversation);

      await expect(
        conversationsService.sendMessage('stranger-1', 'conv-1', { body: 'Hi' })
      ).rejects.toThrow(ForbiddenError);
      expect(messagesRepository.create).not.toHaveBeenCalled();
    });

    it('rejects known scam phrasing with BadRequestError', async () => {
      (conversationsRepository.findByIdForUser as jest.Mock).mockResolvedValue(mockConversation);

      await expect(
        conversationsService.sendMessage(buyerId, 'conv-1', { body: 'Please use Western Union only' })
      ).rejects.toThrow(BadRequestError);
      expect(messagesRepository.create).not.toHaveBeenCalled();
    });

    it('reuses a durable message for the same client operation id', async () => {
      const existing = { ...mockMessage, conversationId: 'conv-1', senderId: buyerId };
      (conversationsRepository.findByIdForUser as jest.Mock).mockResolvedValue(mockConversation);
      (messagesRepository.findBySenderAndOperationId as jest.Mock).mockResolvedValue(existing);

      const result = await conversationsService.sendMessage(buyerId, 'conv-1', { body: 'Hi' }, 'op-1');

      expect(result).toBe(existing);
      expect(messagesRepository.create).not.toHaveBeenCalled();
    });

    it('returns an idempotent replay without revalidating a reply target that may since be deleted', async () => {
      const existing = { ...mockMessage, conversationId: 'conv-1', senderId: buyerId };
      (conversationsRepository.findByIdForUser as jest.Mock).mockResolvedValue(mockConversation);
      (messagesRepository.findBySenderAndOperationId as jest.Mock).mockResolvedValue(existing);

      const result = await conversationsService.sendMessage(buyerId, 'conv-1', { body: 'Reply', replyToMessageId: 'deleted-parent' }, 'op-1');

      expect(result).toBe(existing);
      expect(messagesRepository.findById).not.toHaveBeenCalled();
      expect(messagesRepository.create).not.toHaveBeenCalled();
    });

    it('loads and redacts the quoted preview when Redis contains a completed operation id', async () => {
      const opId = 'redis-replay-with-deleted-quote';
      const cacheKey = `msg:op:${buyerId}:${opId}`;
      const existing = {
        ...mockMessage,
        id: 'msg-redis-replay',
        conversationId: 'conv-1',
        senderId: buyerId,
        replyToMessage: {
          id: 'parent-deleted',
          senderId: sellerId,
          body: 'private text from a message deleted after the reply was sent',
          deletedAt: new Date(),
          createdAt: new Date(),
        },
      } as any;
      await cacheRedis.del(cacheKey);
      await cacheRedis.set(cacheKey, existing.id, 'EX', 86_400);
      (conversationsRepository.findByIdForUser as jest.Mock).mockResolvedValue(mockConversation);
      (messagesRepository.findBySenderAndOperationId as jest.Mock)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(existing);

      try {
        const result = await conversationsService.sendMessage(buyerId, 'conv-1', { body: 'Reply' }, opId);

        expect(result.replyToMessage).toMatchObject({ id: 'parent-deleted', body: '' });
        expect(result.replyToMessage?.body ?? '').not.toContain('private text');
        expect(messagesRepository.findById).not.toHaveBeenCalled();
        expect(messagesRepository.create).not.toHaveBeenCalled();
      } finally {
        await cacheRedis.del(cacheKey);
      }
    });

    it('validates and persists the reply target for a new message', async () => {
      (conversationsRepository.findByIdForUser as jest.Mock).mockResolvedValue(mockConversation);
      (messagesRepository.findById as jest.Mock).mockResolvedValue({ id: 'parent-1', conversationId: 'conv-1', deletedAt: null });
      (messagesRepository.create as jest.Mock).mockResolvedValue(mockMessage);

      await conversationsService.sendMessage(buyerId, 'conv-1', { body: 'Reply', replyToMessageId: 'parent-1' });

      expect(messagesRepository.create).toHaveBeenCalledWith('conv-1', buyerId, 'Reply', null, null, null, null, 'parent-1');
    });

    it('sends without the quote when the reply target was deleted in the meantime', async () => {
      (conversationsRepository.findByIdForUser as jest.Mock).mockResolvedValue(mockConversation);
      (messagesRepository.findById as jest.Mock).mockResolvedValue({ id: 'parent-1', conversationId: 'conv-1', deletedAt: new Date() });
      (messagesRepository.create as jest.Mock).mockResolvedValue(mockMessage);

      await conversationsService.sendMessage(buyerId, 'conv-1', { body: 'Reply', replyToMessageId: 'parent-1' });

      expect(messagesRepository.create).toHaveBeenCalledWith('conv-1', buyerId, 'Reply', null, null, null, null, null);
    });

    it('rejects a reply target from another conversation', async () => {
      (conversationsRepository.findByIdForUser as jest.Mock).mockResolvedValue(mockConversation);
      (messagesRepository.findById as jest.Mock).mockResolvedValue({ id: 'parent-1', conversationId: 'another-conversation', deletedAt: null });

      await expect(conversationsService.sendMessage(buyerId, 'conv-1', { body: 'Reply', replyToMessageId: 'parent-1' })).rejects.toThrow(BadRequestError);
      expect(messagesRepository.create).not.toHaveBeenCalled();
    });

    it('rejects overlong text and captions before writing a message', async () => {
      (conversationsRepository.findByIdForUser as jest.Mock).mockResolvedValue(mockConversation);

      await expect(
        conversationsService.sendMessage(buyerId, 'conv-1', { body: 'x'.repeat(2001), imageUrl: 'https://media.example/image' }),
      ).rejects.toThrow(BadRequestError);
      expect(messagesRepository.create).not.toHaveBeenCalled();
    });

    it('creates the message and bumps the conversation updatedAt', async () => {
      (conversationsRepository.findByIdForUser as jest.Mock).mockResolvedValue(mockConversation);
      (messagesRepository.create as jest.Mock).mockResolvedValue(mockMessage);

      const result = await conversationsService.sendMessage(buyerId, 'conv-1', { body: 'Hi' });

      expect(messagesRepository.create).toHaveBeenCalledWith('conv-1', buyerId, 'Hi', null, null, null, null, null);
      // messagesRepository.create updates Conversation.updatedAt in the same transaction.
      expect(result).toEqual(mockMessage);

      const { publishNotificationEvent } = require('../../src/shared/realtime/notificationStream');
      expect(publishNotificationEvent).toHaveBeenCalledWith(
        sellerId,
        expect.objectContaining({ type: 'message:new', conversationId: 'conv-1' }),
      );
      expect(publishNotificationEvent).toHaveBeenCalledWith(
        buyerId,
        expect.objectContaining({ type: 'message:new', conversationId: 'conv-1' }),
      );
    });

    it('notifies the seller (not the sender) when the buyer sends a message', async () => {
      (conversationsRepository.findByIdForUser as jest.Mock).mockResolvedValue(mockConversation);
      (messagesRepository.create as jest.Mock).mockResolvedValue(mockMessage);

      await conversationsService.sendMessage(buyerId, 'conv-1', { body: 'Hi' });

      expect(notificationEvents.onNewMessage).toHaveBeenCalledWith(
        sellerId,
        'conv-1',
        mockConversation.buyer.name
      );
    });

    it('notifies the buyer (not the sender) when the seller sends a message', async () => {
      (conversationsRepository.findByIdForUser as jest.Mock).mockResolvedValue(mockConversation);
      (messagesRepository.create as jest.Mock).mockResolvedValue(mockMessage);

      await conversationsService.sendMessage(sellerId, 'conv-1', { body: 'Hi' });

      expect(notificationEvents.onNewMessage).toHaveBeenCalledWith(
        buyerId,
        'conv-1',
        mockConversation.seller.name
      );
    });

    it('still returns the created message when the notification write fails', async () => {
      (conversationsRepository.findByIdForUser as jest.Mock).mockResolvedValue(mockConversation);
      (messagesRepository.create as jest.Mock).mockResolvedValue(mockMessage);
      (notificationEvents.onNewMessage as jest.Mock).mockRejectedValue(new Error('db down'));

      const result = await conversationsService.sendMessage(buyerId, 'conv-1', { body: 'Hi' });

      expect(result).toEqual(mockMessage);
    });

    it('throws ForbiddenError when either party has blocked the other, even in an existing thread', async () => {
      (conversationsRepository.findByIdForUser as jest.Mock).mockResolvedValue(mockConversation);
      (blockedUsersService.isBlockedEitherDirection as jest.Mock).mockResolvedValue(true);

      await expect(conversationsService.sendMessage(buyerId, 'conv-1', { body: 'Hi' })).rejects.toThrow(
        ForbiddenError
      );
      expect(blockedUsersService.isBlockedEitherDirection).toHaveBeenCalledWith(buyerId, sellerId);
      expect(messagesRepository.create).not.toHaveBeenCalled();
    });
  });

  describe('setMessageReaction', () => {
    it('persists an idempotent reaction and publishes exact counts to both participants', async () => {
      (conversationsRepository.findByIdForUser as jest.Mock).mockResolvedValue(mockConversation);
      (messagesRepository.findById as jest.Mock).mockResolvedValue({ id: 'msg-1', conversationId: 'conv-1', deletedAt: null });
      (messagesRepository.findManyReactions as jest.Mock).mockResolvedValue([
        { userId: buyerId, emoji: '❤️' },
        { userId: sellerId, emoji: '❤️' },
        { userId: buyerId, emoji: '👍' },
      ]);

      const result = await conversationsService.setMessageReaction(buyerId, 'conv-1', 'msg-1', '❤️', true);

      expect(result).toEqual({ emoji: '❤️', count: 2, reactedByMe: true });
      expect(messagesRepository.setReaction).toHaveBeenCalledWith('msg-1', buyerId, '❤️', true);
      const { publishNotificationEvent } = require('../../src/shared/realtime/notificationStream');
      expect(publishNotificationEvent).toHaveBeenCalledWith(buyerId, expect.objectContaining({ type: 'message:reaction', messageId: 'msg-1', emoji: '❤️', count: 2, reactedByMe: true }));
      expect(publishNotificationEvent).toHaveBeenCalledWith(sellerId, expect.objectContaining({ type: 'message:reaction', messageId: 'msg-1', emoji: '❤️', count: 2, reactedByMe: true }));
    });

    it('rejects reactions on messages outside the conversation', async () => {
      (conversationsRepository.findByIdForUser as jest.Mock).mockResolvedValue(mockConversation);
      (messagesRepository.findById as jest.Mock).mockResolvedValue({ id: 'msg-2', conversationId: 'other-conversation', deletedAt: null });

      await expect(conversationsService.setMessageReaction(buyerId, 'conv-1', 'msg-2', '👍', true)).rejects.toThrow(NotFoundError);
      expect(messagesRepository.setReaction).not.toHaveBeenCalled();
    });
  });

  describe('getMessages', () => {
    const mockMessages = [{ id: 'msg-1' }, { id: 'msg-2' }];

    it('throws NotFoundError when the conversation does not exist', async () => {
      (conversationsRepository.findByIdForUser as jest.Mock).mockResolvedValue(null);

      await expect(conversationsService.getMessages(buyerId, 'conv-1', {})).rejects.toThrow(
        NotFoundError
      );
    });

    it('throws ForbiddenError when the caller is not a party to the conversation', async () => {
      (conversationsRepository.findByIdForUser as jest.Mock).mockResolvedValue(mockConversation);

      await expect(
        conversationsService.getMessages('stranger-1', 'conv-1', {})
      ).rejects.toThrow(ForbiddenError);
      expect(messagesRepository.findManyByConversationId).not.toHaveBeenCalled();
    });

    it('does not allow reading a conversation soft-deleted from this user inbox', async () => {
      (conversationsRepository.findByIdForUser as jest.Mock).mockResolvedValue({
        ...mockConversation,
        mySettings: { deletedAt: new Date(), archivedAt: new Date(), pinnedAt: null, mutedUntil: null },
      });

      await expect(conversationsService.getMessages(buyerId, 'conv-1', {})).rejects.toThrow(NotFoundError);
      expect(messagesRepository.findManyByConversationId).not.toHaveBeenCalled();
    });

    it('returns paginated messages with defaulted page/limit=30 meta', async () => {
      (conversationsRepository.findByIdForUser as jest.Mock).mockResolvedValue(mockConversation);
      (messagesRepository.findManyByConversationId as jest.Mock).mockResolvedValue({
        messages: mockMessages,
        total: 2,
        nextCursor: null,
      });
      (messagesRepository.markReadForRecipientWithDetails as jest.Mock).mockResolvedValue({
        count: 1,
        messageIds: ['msg-1'],
        readAt: new Date('2026-11-27T10:00:00.000Z'),
      });

      const result = await conversationsService.getMessages(buyerId, 'conv-1', {});

      expect(result.items).toEqual(mockMessages.map(message => ({ ...message, replyToMessage: null, reactions: [], isPinned: false, isStarredByMe: false })));
      expect(result.meta.limit).toBe(30);
      expect(result.meta.total).toBe(2);
      const { publishNotificationEvent } = require('../../src/shared/realtime/notificationStream');
      expect(publishNotificationEvent).toHaveBeenCalledWith(
        sellerId,
        expect.objectContaining({ type: 'message:read', conversationId: 'conv-1', messageIds: ['msg-1'] }),
      );
    });

    it('commits read receipts before fetching the page so the response cannot return stale readAt', async () => {
      const calls: string[] = [];
      (conversationsRepository.findByIdForUser as jest.Mock).mockResolvedValue(mockConversation);
      (messagesRepository.markReadForRecipientWithDetails as jest.Mock).mockImplementation(async () => {
        calls.push('mark-read');
        return { count: 0, messageIds: [], readAt: null };
      });
      (messagesRepository.findManyByConversationId as jest.Mock).mockImplementation(async () => {
        calls.push('fetch-page');
        return { messages: [], total: 0, nextCursor: null };
      });

      await conversationsService.getMessages(buyerId, 'conv-1', {});

      expect(calls).toEqual(['mark-read', 'fetch-page']);
    });

    it('marks the caller’s unread inbound messages as read as a side effect', async () => {
      (conversationsRepository.findByIdForUser as jest.Mock).mockResolvedValue(mockConversation);
      (messagesRepository.findManyByConversationId as jest.Mock).mockResolvedValue({
        messages: [],
        total: 0,
        nextCursor: null,
      });
      (messagesRepository.markReadForRecipientWithDetails as jest.Mock).mockResolvedValue({ count: 0, messageIds: [], readAt: null });

      await conversationsService.getMessages(buyerId, 'conv-1', {});

      expect(messagesRepository.markReadForRecipientWithDetails).toHaveBeenCalledWith('conv-1', buyerId);
    });

    it('does not repeat read-receipt work when loading older cursor pages', async () => {
      (conversationsRepository.findByIdForUser as jest.Mock).mockResolvedValue(mockConversation);
      (messagesRepository.findManyByConversationId as jest.Mock).mockResolvedValue({ messages: [], total: null, nextCursor: null });
      await conversationsService.getMessages(buyerId, 'conv-1', { before: 'cursor-token', cursor: true });
      expect(messagesRepository.markReadForRecipientWithDetails).not.toHaveBeenCalled();
      const { notificationsService } = require('../../src/modules/engagement/notifications');
      expect(notificationsService.markConversationNotificationsRead).not.toHaveBeenCalled();
    });

    it('strips body from soft-deleted messages but leaves the other fields intact', async () => {
      const liveMessage = { id: 'msg-1', body: 'still here', deletedAt: null };
      const deletedMessage = { id: 'msg-2', body: 'secret text', deletedAt: new Date('2026-08-01') };
      (conversationsRepository.findByIdForUser as jest.Mock).mockResolvedValue(mockConversation);
      (messagesRepository.findManyByConversationId as jest.Mock).mockResolvedValue({
        messages: [liveMessage, deletedMessage],
        total: 2,
        nextCursor: null,
      });
      (messagesRepository.markReadForRecipientWithDetails as jest.Mock).mockResolvedValue({ count: 0, messageIds: [], readAt: null });

      const result = await conversationsService.getMessages(buyerId, 'conv-1', {});

      expect(result.items[0]).toEqual({ ...liveMessage, replyToMessage: null, reactions: [], isPinned: false, isStarredByMe: false });
      expect(result.items[1]).toEqual({
        ...deletedMessage,
        body: '',
        imageUrl: null,
        audioUrl: null,
        fileUrl: null,
        fileName: null,
        fileMimeType: null,
        fileSize: null,
        replyToMessage: null,
        reactions: [],
        isPinned: false,
        isStarredByMe: false,
      });
    });
  });

  describe('deleteMessage', () => {
    const mockMessage = {
      id: 'msg-1',
      conversationId: 'conv-1',
      senderId: buyerId,
      body: 'Hi',
      deletedAt: null,
    } as any;

    it('throws NotFoundError when the conversation does not exist', async () => {
      (conversationsRepository.findByIdForUser as jest.Mock).mockResolvedValue(null);

      await expect(
        conversationsService.deleteMessage(buyerId, 'conv-1', 'msg-1')
      ).rejects.toThrow(NotFoundError);
    });

    it('throws ForbiddenError when the caller is not a party to the conversation', async () => {
      (conversationsRepository.findByIdForUser as jest.Mock).mockResolvedValue(mockConversation);

      await expect(
        conversationsService.deleteMessage('stranger-1', 'conv-1', 'msg-1')
      ).rejects.toThrow(ForbiddenError);
      expect(messagesRepository.findById).not.toHaveBeenCalled();
    });

    it('throws NotFoundError when the message does not exist', async () => {
      (conversationsRepository.findByIdForUser as jest.Mock).mockResolvedValue(mockConversation);
      (messagesRepository.findById as jest.Mock).mockResolvedValue(null);

      await expect(
        conversationsService.deleteMessage(buyerId, 'conv-1', 'msg-1')
      ).rejects.toThrow(NotFoundError);
    });

    it('throws NotFoundError when the message belongs to a different conversation', async () => {
      (conversationsRepository.findByIdForUser as jest.Mock).mockResolvedValue(mockConversation);
      (messagesRepository.findById as jest.Mock).mockResolvedValue({
        ...mockMessage,
        conversationId: 'other-conv',
      });

      await expect(
        conversationsService.deleteMessage(buyerId, 'conv-1', 'msg-1')
      ).rejects.toThrow(NotFoundError);
    });

    it('throws ForbiddenError when the caller is a party but not the sender', async () => {
      (conversationsRepository.findByIdForUser as jest.Mock).mockResolvedValue(mockConversation);
      (messagesRepository.findById as jest.Mock).mockResolvedValue(mockMessage); // sender is buyerId

      await expect(
        conversationsService.deleteMessage(sellerId, 'conv-1', 'msg-1')
      ).rejects.toThrow(ForbiddenError);
      expect(messagesRepository.softDelete).not.toHaveBeenCalled();
    });

    it('soft-deletes the message and returns it with body redacted', async () => {
      (conversationsRepository.findByIdForUser as jest.Mock).mockResolvedValue(mockConversation);
      (messagesRepository.findById as jest.Mock).mockResolvedValue(mockMessage);
      (messagesRepository.softDelete as jest.Mock).mockResolvedValue({
        ...mockMessage,
        deletedAt: new Date('2026-08-13'),
      });

      const result = await conversationsService.deleteMessage(buyerId, 'conv-1', 'msg-1');

      expect(messagesRepository.softDelete).toHaveBeenCalledWith('msg-1');
      expect(result.body).toBe('');
      expect(result.deletedAt).toBeTruthy();
    });

    it('is idempotent — calling delete on an already-deleted message does not call softDelete again', async () => {
      const alreadyDeleted = { ...mockMessage, deletedAt: new Date('2026-08-01'), body: 'old text' };
      (conversationsRepository.findByIdForUser as jest.Mock).mockResolvedValue(mockConversation);
      (messagesRepository.findById as jest.Mock).mockResolvedValue(alreadyDeleted);

      const result = await conversationsService.deleteMessage(buyerId, 'conv-1', 'msg-1');

      expect(messagesRepository.softDelete).not.toHaveBeenCalled();
      expect(result.body).toBe('');
    });
  });
});

describe('conversationsService.sendMessage media URL trust (MESSAGE_MEDIA_PROVIDER_UNSUPPORTED)', () => {
  // The service enforces Cloudinary trust only when an account is
  // configured (env.cloudinary.cloudName non-empty); .env.test leaves it
  // blank, so set it here and restore afterwards.
  const { env } = jest.requireActual('../../src/config/env') as typeof import('../../src/config/env');
  const mutableCloudinary = env.cloudinary as unknown as { cloudName: string };
  const originalCloudName = mutableCloudinary.cloudName;

  const mockMessage = {
    id: 'msg-1',
    conversationId: 'conv-1',
    senderId: buyerId,
    body: '📷',
    imageUrl: 'https://res.cloudinary.com/demo/image/upload/v1/chat/x.png',
    readAt: null,
    deletedAt: null,
    createdAt: new Date('2024-01-01T00:00:00.000Z'),
  } as any;

  beforeAll(() => {
    mutableCloudinary.cloudName = 'demo';
  });
  afterAll(() => {
    mutableCloudinary.cloudName = originalCloudName;
  });
  beforeEach(() => {
    jest.clearAllMocks();
    (blockedUsersService.isBlockedEitherDirection as jest.Mock).mockResolvedValue(false);
    (conversationsRepository.findByIdForUser as jest.Mock).mockResolvedValue(mockConversation);
  });

  it('rejects an arbitrary external imageUrl and writes nothing', async () => {
    await expect(
      conversationsService.sendMessage(buyerId, 'conv-1', {
        imageUrl: 'https://attacker.example/pixel.png',
      })
    ).rejects.toMatchObject({ code: 'MESSAGE_MEDIA_PROVIDER_UNSUPPORTED' });
    expect(messagesRepository.create).not.toHaveBeenCalled();
  });

  it('rejects a Cloudinary URL belonging to a different account', async () => {
    await expect(
      conversationsService.sendMessage(buyerId, 'conv-1', {
        imageUrl: 'https://res.cloudinary.com/otheraccount/image/upload/v1/chat/x.png',
      })
    ).rejects.toMatchObject({ code: 'MESSAGE_MEDIA_PROVIDER_UNSUPPORTED' });
    expect(messagesRepository.create).not.toHaveBeenCalled();
  });

  it('rejects a non-https URL', async () => {
    await expect(
      conversationsService.sendMessage(buyerId, 'conv-1', {
        imageUrl: 'http://res.cloudinary.com/demo/image/upload/v1/chat/x.png',
      })
    ).rejects.toMatchObject({ code: 'MESSAGE_MEDIA_PROVIDER_UNSUPPORTED' });
    expect(messagesRepository.create).not.toHaveBeenCalled();
  });

  it('accepts a canonical Cloudinary URL for the configured account', async () => {
    (messagesRepository.create as jest.Mock).mockResolvedValue(mockMessage);

    const result = await conversationsService.sendMessage(buyerId, 'conv-1', {
      imageUrl: 'https://res.cloudinary.com/demo/image/upload/v1/chat/x.png',
    });

    expect(messagesRepository.create).toHaveBeenCalledWith(
      'conv-1',
      buyerId,
      '📷',
      'https://res.cloudinary.com/demo/image/upload/v1/chat/x.png',
      null,
      null,
      null,
      null
    );
    expect(result.id).toBe('msg-1');
  });
});
