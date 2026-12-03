/**
 * Conversation / Message types — Epic 5 (messaging). Mirrors backend's
 * actual Prisma models and conversations.repository.ts's includes,
 * verified directly against the real backend module (not against the
 * pre-Epic-5 "لا يوجد Prisma Models" note in messages/page.tsx's own
 * comment, which is now stale).
 */

export interface ConversationContext {
  type: 'ad' | 'product' | 'service';
  id: string;
  title: string;
  imageUrl: string | null;
  url: string;
}

export interface ConversationParticipant {
  id: string;
  name: string;
  avatarUrl: string | null;
}

/** The linked ad's summary — null once the ad is deleted (onDelete:
 * SetNull on Conversation.adId) or for a conversation that was never
 * ad-linked to begin with. */
export interface ConversationAdSummary {
  id: string;
  title: string;
  images: string[];
  status: 'ACTIVE' | 'SOLD' | 'DELETED';
}

/** CHAT-LINK: mirrors ConversationAdSummary's nullable-context shape,
 * for a conversation started from a ServiceRequest instead of an ad. */
export interface ConversationServiceRequestSummary {
  id: string;
  details: string;
  status: 'PENDING' | 'ACCEPTED' | 'REJECTED' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED';
  listing: { id: string; title: string; images: string[] };
}

export interface ConversationUserSettings {
  pinnedAt: string | null;
  archivedAt: string | null;
  deletedAt: string | null;
  mutedUntil: string | null;
}

export interface Conversation {
  id: string;
  adId: string | null;
  serviceRequestId: string | null;
  buyerId: string;
  sellerId: string;
  pinnedAt: string | null;
  archivedAt: string | null;
  context?: ConversationContext | null;
  createdAt: string;
  updatedAt: string;
  ad: ConversationAdSummary | null;
  serviceRequest: ConversationServiceRequestSummary | null;
  buyer: ConversationParticipant;
  seller: ConversationParticipant;
  mySettings?: ConversationUserSettings | null;
  /** Whether the authenticated viewer has blocked the other participant. */
  isBlockedByMe?: boolean;
  /** Presence for the other participant, bundled with GET /conversations/:id. */
  otherPartyPresence?: { online: boolean; lastSeenAt: string | null };
}

/**
 * GET /conversations (the list) returns this shape — plain
 * Conversation plus a per-thread unreadCount, mirroring the backend's
 * ConversationListItem. Kept separate from Conversation itself since
 * GET /conversations/:id (a single thread) has no unreadCount — that
 * page marks messages read as a side effect of GET .../messages
 * instead, so a badge on the thread you're currently viewing wouldn't
 * mean anything.
 */
export interface ConversationListItem extends Conversation {
  unreadCount: number;
  /** Newest message in the thread (body already redacted if soft-deleted). */
  lastMessage: Message | null;
}

/** A single emoji's state on a message, from the viewer's perspective. */
export interface MessageReactionState {
  emoji: string;
  count: number;
  reactedByMe: boolean;
}

export interface Message {
  id: string;
  conversationId: string;
  senderId: string;
  body: string;
  /** Optional image attachment URL (Cloudinary). */
  imageUrl: string | null;
  audioUrl?: string | null;
  fileUrl?: string | null;
  fileName?: string | null;
  fileMimeType?: string | null;
  fileSize?: number | null;
  readAt: string | null;
  // Soft-delete marker — mirrors backend's Message.deletedAt. When set,
  // `body` has already been redacted to '' by the backend (see
  // conversations.service.ts's redactIfDeleted) — the frontend never
  // needs to blank it itself, only decide how to render the placeholder.
  deletedAt: string | null;
  createdAt: string;
  isPinned?: boolean;
  isStarredByMe?: boolean;
  replyToMessageId?: string | null;
  replyToMessage?: { id: string; senderId: string; body: string; deletedAt: string | null; createdAt: string } | null;
  reactions?: MessageReactionState[];
}

// ── Payloads ─────────────────────────────────────────────────────

/** POST /conversations — always ad-scoped from the current UI's only
 * entry point (SellerCard's "مراسلة البائع"). Reopens the existing
 * thread for that (ad, caller, seller) triple if one already exists. */
// Exactly one of adId or userId — mirrors the backend's refine() guard.
// adId: SellerCard's "مراسلة البائع" (ad-scoped). userId: PublicProfileHeader's
// "مراسلة" (direct, no ad in context).
export type StartConversationPayload =
  | { adId: string; userId?: never; serviceRequestId?: never }
  | { userId: string; adId?: never; serviceRequestId?: never; context?: { type: 'product' | 'service'; id: string } }
  | { serviceRequestId: string; adId?: never; userId?: never };


/** POST /conversations/:id/messages. */
export interface SendMessagePayload {
  body?: string;
  imageUrl?: string;
  replyToMessageId?: string;
}

export interface ConversationsQuery {
  page?: number;
  limit?: number;
  /** Server-side inbox search across participants, linked listings and message text. */
  q?: string;
  /** Return only conversations with at least one unread inbound message. */
  unreadOnly?: boolean;
  /** Filter by conversation origin: product/store context or other conversations. */
  source?: 'users' | 'stores';
  includeArchived?: boolean;
  archivedOnly?: boolean;
  role?: 'buying' | 'selling';
}

export interface MessagesQuery {
  page?: number;
  limit?: number;
  /** Opaque cursor for loading the next older message window. */
  before?: string;
  /** Skip the full-thread COUNT when the caller only needs the next cursor. */
  cursor?: boolean;
}
