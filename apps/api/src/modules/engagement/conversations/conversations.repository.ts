import { prisma } from '../../../config/prisma';
import { Prisma, Conversation, Message } from '@prisma/client';
import { getPaginationParams } from '../../../shared/http/pagination';
import { isPrismaError } from '../../../shared/db/prismaErrors';
import { BadRequestError } from '../../../shared/errors/BadRequestError';
import { decodeMessageCursor, encodeMessageCursor } from '../../../shared/http/messageCursor';
import {
  extractCloudinaryPublicId,
  queueCloudinaryAssetCleanup,
} from '../../../shared/media/cloudinaryHelpers';

function isUnorderedPairUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { code?: unknown; meta?: unknown; message?: unknown };
  const diagnosticParts = [String(candidate.message ?? '')];
  try {
    diagnosticParts.push(JSON.stringify(candidate.meta ?? {}));
  } catch {
    // Some driver metadata can contain non-serializable values; the message
    // remains a useful fallback and this predicate must never mask the DB error.
  }
  return (
    (candidate.code === '23505' || candidate.code === 'P2010') &&
    diagnosticParts.join(' ').includes('conversations_unordered_pair_key')
  );
}

export type ConversationWithRelations = Prisma.ConversationGetPayload<{
  include: {
    ad: { select: { id: true; title: true; images: true; status: true } };
    serviceRequest: {
      select: {
        id: true;
        details: true;
        status: true;
        listing: { select: { id: true; title: true; images: true } };
      };
    };
    buyer: { select: { id: true; name: true; avatarUrl: true } };
    seller: { select: { id: true; name: true; avatarUrl: true } };
  };
}>;

/**
 * findManyForUser's own result type — ConversationWithRelations
 * plus a per-conversation unreadCount. Kept separate from
 * ConversationWithRelations itself (rather than adding _count there)
 * since findById/getConversationById (single-thread view) has no use
 * for it — that page already marks messages read via getMessages, and
 * a badge on a thread the caller is currently looking at doesn't mean
 * anything.
 */
/**
 * list rows carry the newest message for inbox preview.
 * Soft-deleted messages stay (body redacted in the service layer).
 */
export type ConversationListItem = ConversationWithRelations & {
  /** Whether the current viewer has blocked the other participant. */
  isBlockedByMe?: boolean;
  unreadCount: number;
  lastMessage: Message | null;
  mySettings: {
    pinnedAt: Date | null;
    archivedAt: Date | null;
    deletedAt: Date | null;
    mutedUntil: Date | null;
  } | null;
};

const conversationWithRelations = {
  // Epic 5: ad is nullable on the row itself (adId String?) — the
  // include still always resolves buyer/seller since those FKs are
  // required, but `ad` on the returned object will be null once the
  // linked Ad is deleted (onDelete: SetNull) or for a conversation that
  // was never ad-linked in the first place.
  ad: { select: { id: true, title: true, images: true, status: true } },
  // CHAT-LINK: same nullable-context idea as `ad` above, for a
  // conversation started from a ServiceRequest instead. Includes the
  // listing's own title/images one level down so the thread UI can
  // show "بخصوص: تصليح لابتوب" the same way it already shows an ad's
  // thumbnail, without a second round trip.
  serviceRequest: {
    select: {
      id: true,
      details: true,
      status: true,
      listing: { select: { id: true, title: true, images: true } },
    },
  },
  buyer: { select: { id: true, name: true, avatarUrl: true } },
  seller: { select: { id: true, name: true, avatarUrl: true } },
} as const;

export const conversationsRepository = {
  /**
   * FEAT-CONV-DEDUP: a conversation belongs to the unordered pair of
   * participants, not to the direction in which they first contacted
   * each other. The PostgreSQL expression unique index on
   * LEAST(buyerId, sellerId), GREATEST(buyerId, sellerId) enforces that
   * invariant; this OR lookup finds the canonical directional row.
   * Prisma cannot address the expression index through findUnique, so
   * findFirst is intentional.
   */
  findByUserPair: (userAId: string, userBId: string): Promise<Conversation | null> =>
    prisma.conversation.findFirst({
      where: {
        OR: [
          { buyerId: userAId, sellerId: userBId },
          { buyerId: userBId, sellerId: userAId },
        ],
      },
    }),

  /** Raw insert — no dedup, no race handling. Use findOrCreate for the
   * idempotent start-a-conversation flow; this stays a thin primitive
   * mainly so tests can assert the exact row shape being written. */
  create: async (
    buyerId: string,
    sellerId: string,
    context: {
      adId?: string | null;
      serviceRequestId?: string | null;
      listingContext?: Prisma.InputJsonValue | null;
    } = {}
  ): Promise<Conversation> =>
    prisma.$transaction(async tx => {
      const conversation = await tx.conversation.create({
        data: {
          buyerId,
          sellerId,
          adId: context.adId ?? null,
          serviceRequestId: context.serviceRequestId ?? null,
          context: context.listingContext ?? undefined,
        },
      });
      await tx.conversationUserSetting.createMany({
        data: [
          { conversationId: conversation.id, userId: buyerId },
          { conversationId: conversation.id, userId: sellerId },
        ],
      });
      return conversation;
    }),

  /** Ensures both participants have a private settings row. */
  ensureUserSettings: async (conversationId: string, userIds: string[]): Promise<void> => {
    await prisma.conversationUserSetting.createMany({
      data: [...new Set(userIds)].map(userId => ({ conversationId, userId })),
      skipDuplicates: true,
    });
  },

  /** Restore a thread only for the user who explicitly starts it again. */
  restoreForUser: (conversationId: string, userId: string) =>
    prisma.conversationUserSetting.updateMany({
      where: {
        conversationId,
        userId,
        OR: [{ deletedAt: { not: null } }, { archivedAt: { not: null } }],
      },
      data: { deletedAt: null, archivedAt: null },
    }),

  /**
   * Idempotent start-a-conversation: reuse the existing thread for this
   * pair of users if one exists (either direction — see
   * findByUserPair), otherwise create one. Concurrent callers can both
   * pass the initial lookup and race into create() — the DB's
   * exact-direction @@unique and the raw unordered-pair expression
   * index reject concurrent duplicates. The latter may surface as a
   * PostgreSQL 23505/P2010 error; both are caught here and turned into
   * a refetch-and-return-existing instead of a user-facing error. Same
   * idempotent-create shape already used elsewhere in this codebase
   * (see blocked-users.service.ts's toggleBlock).
   *
   * context (adId / serviceRequestId) is only ever applied on the
   * branch that actually creates a new row — reusing an existing
   * conversation never mutates its stored context to match whatever
   * ad/request this particular call happened to come from, matching
   * adId's existing "initial context only" contract.
   */
  findOrCreate: async (
    buyerId: string,
    sellerId: string,
    context: {
      adId?: string | null;
      serviceRequestId?: string | null;
      listingContext?: Prisma.InputJsonValue | null;
    } = {}
  ): Promise<Conversation> => {
    // Lookup is direction-agnostic so A→B and B→A resolve to the same
    // thread. Insert keeps SEMANTIC roles: buyerId = initiator / customer,
    // sellerId = listing owner / provider. Do NOT alphabetize — metrics
    // jobs (updateSellerResponseMetrics) and trust UI depend on those
    // meanings. Database uniqueness is enforced for both exact order
    // (@@unique) and unordered pairs (the LEAST/GREATEST expression
    // index installed by the integrity migration). If concurrent
    // opposite-direction inserts race, the losing request refetches the
    // canonical thread in the catch block below.
    const existing = await conversationsRepository.findByUserPair(buyerId, sellerId);
    if (existing) {
      await conversationsRepository.ensureUserSettings(existing.id, [buyerId, sellerId]);
      return existing;
    }

    try {
      return await conversationsRepository.create(buyerId, sellerId, context);
    } catch (err) {
      if (!isPrismaError(err, 'P2002') && !isUnorderedPairUniqueViolation(err)) throw err;
      const winner = await conversationsRepository.findByUserPair(buyerId, sellerId);
      if (winner) {
        await conversationsRepository.ensureUserSettings(winner.id, [buyerId, sellerId]);
        return winner;
      }
      throw err;
    }
  },

  findById: (id: string): Promise<ConversationWithRelations | null> =>
    prisma.conversation.findUnique({ where: { id }, include: conversationWithRelations }),

  findByIdForUser: async (
    id: string,
    userId: string
  ): Promise<
    | (ConversationWithRelations & {
        mySettings: {
          pinnedAt: Date | null;
          archivedAt: Date | null;
          deletedAt: Date | null;
          mutedUntil: Date | null;
        } | null;
      })
    | null
  > => {
    const conversation = await prisma.conversation.findUnique({
      where: { id },
      include: {
        ...conversationWithRelations,
        // Fetch only the caller's settings in the same Prisma operation instead
        // of issuing a second conversationUserSetting.findUnique round trip.
        userSettings: {
          where: { userId },
          take: 1,
          select: { pinnedAt: true, archivedAt: true, deletedAt: true, mutedUntil: true },
        },
      },
    });
    if (!conversation) return null;
    const { userSettings, ...conversationData } = conversation;
    return { ...conversationData, mySettings: userSettings[0] ?? null };
  },

  /** Every conversation the caller is a party to, as either buyer or
   * seller, most-recently-active first (updatedAt is bumped atomically
   * by messagesRepository.create for every newly committed message).
   *
   * now also returns unreadCount per conversation — was
   * previously only available in aggregate across every conversation
   * via countUnreadConversationsForUser, with nothing telling the
   * frontend WHICH thread(s) in the list actually have unread
   * messages. _count with a nested `where` (rather than a separate
   * query per conversation) runs as one correlated subquery per row
   * inside the single findMany call — not an N+1 round trip — same
   * shape Prisma already generates for any relation count. */
  findManyForUser: async (
    userId: string,
    query: {
      page?: number;
      limit?: number;
      q?: string;
      unreadOnly?: boolean;
      source?: 'users' | 'stores';
      // the endpoint accepted these two flags
      // since setConversationFlags shipped (validation parsed them,
      // service forwarded them), but this function's signature narrowed
      // query to { page, limit } and the WHERE clause never touched
      // archivedAt. Net effect: archiving a conversation appeared to
      // work (the row was updated), but the thread stayed in the list
      // forever because no filter ever read the column. Now honored:
      //   - includeArchived: true  → include archived alongside active
      //   - archivedOnly: true     → only archived
      //   - default (neither)      → only non-archived
      // If both are passed, archivedOnly wins (strictest). Neither
      // filter touches the existing OR on buyerId/sellerId.
      includeArchived?: boolean;
      archivedOnly?: boolean;
      role?: 'buying' | 'selling';
    }
  ): Promise<{ conversations: ConversationListItem[]; total: number }> => {
    const {
      page = 1,
      limit = 20,
      includeArchived,
      archivedOnly,
      role,
      q,
      unreadOnly,
      source,
    } = query;
    const { skip, take } = getPaginationParams(page, limit);

    const andFilters: Prisma.ConversationWhereInput[] = [];

    if (unreadOnly) {
      andFilters.push({
        messages: {
          some: { senderId: { not: userId }, readAt: null, deletedAt: null },
        },
      });
    }

    if (q) {
      andFilters.push({
        OR: [
          { buyer: { is: { name: { contains: q, mode: 'insensitive' } } } },
          { seller: { is: { name: { contains: q, mode: 'insensitive' } } } },
          { ad: { is: { title: { contains: q, mode: 'insensitive' } } } },
          {
            serviceRequest: {
              is: { listing: { is: { title: { contains: q, mode: 'insensitive' } } } },
            },
          },
          { messages: { some: { body: { contains: q, mode: 'insensitive' }, deletedAt: null } } },
        ],
      });
    }

    if (source === 'stores') {
      andFilters.push({ context: { path: ['type'], equals: 'product' } });
    } else if (source === 'users') {
      // Include conversations without a listing context (SQL NULL or JSON null),
      // plus ad/service contexts; exclude product-originated store conversations.
      andFilters.push({
        OR: [
          { context: { equals: Prisma.DbNull } },
          { context: { equals: Prisma.JsonNull } },
          { NOT: { context: { path: ['type'], equals: 'product' } } },
        ],
      });
    }

    const where: Prisma.ConversationWhereInput = {
      ...(role === 'buying'
        ? { buyerId: userId }
        : role === 'selling'
          ? { sellerId: userId }
          : { OR: [{ buyerId: userId }, { sellerId: userId }] }),
      userSettings: {
        some: {
          userId,
          ...(archivedOnly
            ? { archivedAt: { not: null } }
            : includeArchived
              ? {}
              : { archivedAt: null }),
          deletedAt: null,
        },
      },
      ...(andFilters.length > 0 ? { AND: andFilters } : {}),
    };

    const [conversations, total] = await Promise.all([
      prisma.conversation.findMany({
        where,
        include: {
          ...conversationWithRelations,
          // soft-deleted messages must not keep a badge alive
          // after the sender retracted them before the recipient opened
          // the thread.
          _count: {
            select: {
              messages: {
                where: { senderId: { not: userId }, readAt: null, deletedAt: null },
              },
            },
          },
          // newest message for inbox preview (1 row, not N+1).
          messages: {
            // id tiebreaker: two messages in the same millisecond must not
            // flip which one is the inbox preview between requests.
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: 1,
          },
          userSettings: { where: { userId }, take: 1 },
        },
        orderBy: { updatedAt: 'desc' },
        skip,
        take,
      }),
      prisma.conversation.count({ where }),
    ]);

    return {
      conversations: conversations.map(({ _count, messages, userSettings, ...conversation }) => {
        const settings = userSettings?.[0];
        return {
          ...conversation,
          unreadCount: _count.messages,
          lastMessage: messages[0] ?? null,
          mySettings: settings
            ? {
                pinnedAt: settings.pinnedAt,
                archivedAt: settings.archivedAt,
                deletedAt: settings.deletedAt,
                mutedUntil: settings.mutedUntil,
              }
            : null,
        };
      }),
      total,
    };
  },

  getUserSetting: (conversationId: string, userId: string) =>
    prisma.conversationUserSetting.findUnique({
      where: { conversationId_userId: { conversationId, userId } },
    }),

  upsertUserSetting: (
    conversationId: string,
    userId: string,
    data: {
      pinnedAt?: Date | null;
      archivedAt?: Date | null;
      deletedAt?: Date | null;
      mutedUntil?: Date | null;
    }
  ) =>
    prisma.conversationUserSetting.upsert({
      where: { conversationId_userId: { conversationId, userId } },
      create: { conversationId, userId, ...data },
      update: data,
    }),

  deleteUserSetting: (conversationId: string, userId: string) =>
    prisma.conversationUserSetting.deleteMany({ where: { conversationId, userId } }),

  isMuted: async (conversationId: string, userId: string): Promise<boolean> => {
    const setting = await prisma.conversationUserSetting.findUnique({
      where: { conversationId_userId: { conversationId, userId } },
      select: { mutedUntil: true },
    });
    return Boolean(setting?.mutedUntil && setting.mutedUntil > new Date());
  },
};

export const messagesRepository = {
  create: (
    conversationId: string,
    senderId: string,
    body: string,
    imageUrl?: string | null,
    audioUrl?: string | null,
    file?: { url: string; name: string; mimeType: string; size: number } | null,
    clientOperationId?: string | null,
    replyToMessageId?: string | null
  ): Promise<Message> =>
    // The message row and per-user inbox restoration are one atomic write.
    // A new message re-surfaces a conversation that either participant had
    // deleted or archived; it must never be created while the inbox still
    // considers that conversation hidden.
    prisma.$transaction(async tx => {
      const message = await tx.message.create({
        data: {
          conversationId,
          senderId,
          body,
          imageUrl: imageUrl ?? null,
          audioUrl: audioUrl ?? null,
          fileUrl: file?.url ?? null,
          fileName: file?.name ?? null,
          fileMimeType: file?.mimeType ?? null,
          fileSize: file?.size ?? null,
          clientOperationId: clientOperationId ?? null,
          replyToMessageId: replyToMessageId ?? null,
        },
        include: {
          replyToMessage: {
            select: { id: true, senderId: true, body: true, deletedAt: true, createdAt: true },
          },
        },
      });
      // Only touch rows that are actually hidden: in the common case (both
      // inboxes active) this matches nothing and skips two row writes per message.
      await tx.conversationUserSetting.updateMany({
        where: {
          conversationId,
          OR: [{ deletedAt: { not: null } }, { archivedAt: { not: null } }],
        },
        data: { deletedAt: null, archivedAt: null },
      });
      // A new message makes a retained thread active again. Clear the Go
      // retention marker in the same transaction so it can be archived again
      // only after another full idle-retention window.
      // Keep the parent last-activity timestamp in this same transaction;
      // callers must not issue a second post-commit touch write.
      await tx.conversation.update({
        where: { id: conversationId },
        data: { retentionArchivedAt: null, updatedAt: new Date() },
      });
      return message;
    }),

  findBySenderAndOperationId: (
    senderId: string,
    clientOperationId: string
  ): Promise<Message | null> =>
    prisma.message.findUnique({
      where: { senderId_clientOperationId: { senderId, clientOperationId } },
      include: {
        replyToMessage: {
          select: { id: true, senderId: true, body: true, deletedAt: true, createdAt: true },
        },
      },
    }),

  findById: (id: string): Promise<Message | null> => prisma.message.findUnique({ where: { id } }),

  /** Soft-delete and durably enqueue attached media cleanup in one DB
   * transaction. The message row remains for the conversation placeholder,
   * while Go deletes only the explicitly referenced Cloudinary public IDs. */
  softDelete: (id: string): Promise<Message> =>
    prisma.$transaction(async tx => {
      const deleted = await tx.message.update({
        where: { id },
        data: { deletedAt: new Date() },
      });
      const assets: Array<{ publicId: string; resourceType: 'image' | 'video' | 'raw' }> = [];
      const imagePublicId = deleted.imageUrl ? extractCloudinaryPublicId(deleted.imageUrl) : null;
      const audioPublicId = deleted.audioUrl ? extractCloudinaryPublicId(deleted.audioUrl) : null;
      const filePublicId = deleted.fileUrl
        ? extractCloudinaryPublicId(deleted.fileUrl, { preserveExtension: true })
        : null;
      if (imagePublicId) assets.push({ publicId: imagePublicId, resourceType: 'image' });
      if (audioPublicId) assets.push({ publicId: audioPublicId, resourceType: 'video' });
      if (filePublicId) assets.push({ publicId: filePublicId, resourceType: 'raw' });
      for (const asset of assets) {
        await queueCloudinaryAssetCleanup(asset.publicId, asset.resourceType, tx);
      }
      return deleted;
    }),

  findMediaByConversationId: (conversationId: string, limit = 100): Promise<Message[]> =>
    prisma.message.findMany({
      where: {
        conversationId,
        deletedAt: null,
        OR: [{ imageUrl: { not: null } }, { audioUrl: { not: null } }, { fileUrl: { not: null } }],
      },
      orderBy: { createdAt: 'desc' },
      take: Math.min(Math.max(limit, 1), 100),
    }),

  pinMessage: (messageId: string, pinnedById: string): Promise<void> =>
    prisma.messagePin
      .upsert({
        where: { messageId },
        create: { messageId, pinnedById },
        update: { pinnedById, createdAt: new Date() },
      })
      .then(() => undefined),

  unpinMessage: (messageId: string): Promise<void> =>
    prisma.messagePin.deleteMany({ where: { messageId } }).then(() => undefined),

  starMessage: (messageId: string, userId: string): Promise<void> =>
    prisma.messageStar
      .upsert({
        where: { messageId_userId: { messageId, userId } },
        create: { messageId, userId },
        update: {},
      })
      .then(() => undefined),

  unstarMessage: (messageId: string, userId: string): Promise<void> =>
    prisma.messageStar.deleteMany({ where: { messageId, userId } }).then(() => undefined),

  setReaction: (
    messageId: string,
    userId: string,
    emoji: string,
    active: boolean
  ): Promise<void> =>
    active
      ? prisma.messageReaction
          .upsert({
            where: { messageId_userId_emoji: { messageId, userId, emoji } },
            create: { messageId, userId, emoji },
            update: {},
          })
          .then(() => undefined)
      : prisma.messageReaction
          .deleteMany({ where: { messageId, userId, emoji } })
          .then(() => undefined),

  findManyReactions: (messageId: string) =>
    prisma.messageReaction.findMany({
      where: { messageId },
      select: { userId: true, emoji: true },
    }),

  findManyByConversationId: async (
    conversationId: string,
    query: { page?: number; limit?: number; before?: string; cursor?: boolean },
    viewerId?: string
  ): Promise<{ messages: Message[]; total: number | null; nextCursor: string | null }> => {
    const limit = Math.min(Math.max(query.limit ?? 30, 1), 100);
    const cursor = query.before ? decodeMessageCursor(query.before) : null;
    const where: Prisma.MessageWhereInput = { conversationId };

    if (query.before && !cursor) {
      throw new BadRequestError('Invalid message cursor', 'INVALID_MESSAGE_CURSOR');
    }
    if (cursor) {
      where.OR = [
        { createdAt: { lt: cursor.createdAt } },
        { createdAt: cursor.createdAt, id: { lt: cursor.id } },
      ];
    }

    const rowsPromise = prisma.message.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      include: {
        pin: true,
        replyToMessage: {
          select: { id: true, senderId: true, body: true, deletedAt: true, createdAt: true },
        },
        reactions: { select: { userId: true, emoji: true } },
        ...(viewerId ? { stars: { where: { userId: viewerId }, select: { userId: true } } } : {}),
      },
    });
    // Cursor clients navigate using nextCursor, not total/totalPages. Avoid a
    // full conversation COUNT for every newest-window and older-history request.
    const [rows, total] = await Promise.all([
      rowsPromise,
      query.cursor || query.before
        ? Promise.resolve(null)
        : prisma.message.count({ where: { conversationId } }),
    ]);

    const hasMore = rows.length > limit;
    const messages = hasMore ? rows.slice(0, limit) : rows;
    const last = messages[messages.length - 1];
    return {
      messages,
      total,
      nextCursor:
        hasMore && last ? encodeMessageCursor({ createdAt: last.createdAt, id: last.id }) : null,
    };
  },

  /** Marks every unread message in the thread not sent by the caller as
   * read — used when the caller opens/polls a conversation they're a
   * party to. Returns the count actually updated (0 is a normal,
   * expected outcome: nothing unread, or caller has no unread messages
   * from the other party). */
  markReadForRecipient: (
    conversationId: string,
    recipientId: string
  ): Promise<Prisma.BatchPayload> =>
    prisma.message.updateMany({
      where: { conversationId, senderId: { not: recipientId }, readAt: null, deletedAt: null },
      data: { readAt: new Date() },
    }),

  /**
   * Mark unread inbound messages as read and return precisely the rows
   * transitioned by this operation. PostgreSQL UPDATE ... RETURNING avoids
   * a read/update race and gives SSE consumers stable message IDs.
   */
  markReadForRecipientWithDetails: async (
    conversationId: string,
    recipientId: string
  ): Promise<{ count: number; messageIds: string[]; readAt: Date | null }> =>
    prisma.$transaction(async tx => {
      const changed = await tx.$queryRaw<Array<{ id: string; readAt: Date }>>`
        UPDATE "messages"
        SET "readAt" = CURRENT_TIMESTAMP
        WHERE "conversationId" = ${conversationId}
          AND "senderId" <> ${recipientId}
          AND "readAt" IS NULL
          AND "deletedAt" IS NULL
        RETURNING "id", "readAt"
      `;
      return {
        count: changed.length,
        messageIds: changed.map(row => row.id),
        readAt: changed[0]?.readAt ?? null,
      };
    }),

  /** Count of conversations with at least one unread (non-deleted)
   * inbound message — powers the nav badge via GET /conversations/unread-count. */
  countUnreadConversationsForUser: (userId: string): Promise<number> =>
    prisma.conversation.count({
      where: {
        OR: [{ buyerId: userId }, { sellerId: userId }],
        userSettings: { some: { userId, deletedAt: null } },
        messages: {
          some: { senderId: { not: userId }, readAt: null, deletedAt: null },
        },
      },
    }),
};
