'use client';


/**
 * Unified live channel (SSE): notifications + chat messages.
 * Uses fetch + ReadableStream so Authorization: Bearer works.
 */

import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { API_BASE_URL } from '@/lib/constants';
import { useAuthStore, selectIsAuthenticated, selectAccessToken, selectUser } from '@/store/auth.store';
import { queryKeys } from '@/lib/queryKeys';
import { isNewestConversationMessagesQueryKey } from '@/lib/conversationMessageCache';
import { subscribeNetworkLifecycle } from '@/lib/networkLifecycle';
import type { Message, ConversationListItem } from '@/types/conversation.types';
import type { MessagingLiveEvent } from '@marketplat/contracts';
import type { PaginatedResponse } from '@/types/api.types';
import type { NotificationData } from '@/types/notification.types';
import { safeStorageGet, safeStorageRemove, safeStorageSet } from '@/lib/browserStorage';
import { markCachedMessageDeleted, markCachedMessagesRead, removeCachedConversation, upsertCachedMessage } from '@/lib/offlineMessagesStore';

export type LiveNotificationPayload = {
  type: 'notification';
  action: 'created' | 'updated' | 'read' | 'deleted';
  notificationId?: string;
  notificationType?: string;
  title?: string;
  body?: string;
  /** Per-type ids for deep links (see lib/notificationMeta.ts hrefFor). */
  data?: NotificationData | null;
};

export type LiveMessageNewPayload = Extract<MessagingLiveEvent, { type: 'message:new' }> & { message: Message };

export type LiveMessageDeletedPayload = Extract<MessagingLiveEvent, { type: 'message:deleted' }>;

export type LiveMessageReadPayload = Extract<MessagingLiveEvent, { type: 'message:read' }>;
export type LiveMessageReactionPayload = Extract<MessagingLiveEvent, { type: 'message:reaction' }>;

export type LiveConversationUpdatedPayload = Extract<MessagingLiveEvent, { type: 'conversation:updated' }>;

export type LiveStreamPayload =
  | LiveNotificationPayload
  | LiveMessageNewPayload
  | LiveMessageDeletedPayload
  | LiveMessageReadPayload
  | LiveMessageReactionPayload
  | LiveConversationUpdatedPayload;

type Options = {
  onEvent?: (event: LiveStreamPayload) => void;
};

/** Split complete SSE frames using every line-ending form allowed by the
 * event-stream format (LF, CRLF, or CR), retaining the incomplete tail.
 * Keeping this pure makes framing behavior independently testable.
 */
const MAX_SSE_CHUNK_BYTES = 512_000;
const MAX_SSE_FRAME_BYTES = 256_000;
const MAX_SSE_BUFFER_BYTES = 512_000;

function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

export function splitSseFrames(buffer: string): { frames: string[]; remainder: string } {
  const frames: string[] = [];
  let frameStart = 0;
  let previousLineEndingStart = -1;
  let previousLineEndingEnd = -1;

  // Scan line endings as tokens rather than a repeated regex group: a CRLF
  // pair is one line ending, not two, and may straddle fetch reader chunks.
  for (let i = 0; i < buffer.length;) {
    const char = buffer[i];
    if (char !== '\r' && char !== '\n') {
      i += 1;
      continue;
    }
    const length = char === '\r' && buffer[i + 1] === '\n' ? 2 : 1;
    if (previousLineEndingEnd === i) {
      frames.push(buffer.slice(frameStart, previousLineEndingStart));
      frameStart = i + length;
      previousLineEndingStart = -1;
      previousLineEndingEnd = -1;
    } else {
      previousLineEndingStart = i;
      previousLineEndingEnd = i + length;
    }
    i += length;
  }
  return { frames, remainder: buffer.slice(frameStart) };
}

/** Module-level flag so message queries can skip aggressive polling. */
let streamConnected = false;
export function isNotificationStreamConnected(): boolean {
  return streamConnected;
}

type MessagesPage = {
  items: Message[];
  meta?: {
    total: number;
    page: number;
    limit: number;
    totalPages: number;
    hasNextPage: boolean;
    hasPrevPage: boolean;
  };
};

function appendMessageToCaches(
  queryClient: ReturnType<typeof useQueryClient>,
  conversationId: string,
  message: Message,
) {
  const pages = queryClient.getQueriesData<MessagesPage>({
    queryKey: queryKeys.conversations.messagesRoot(conversationId),
  });
  for (const [key, old] of pages) {
    // An incoming message belongs only to the newest window. Mutating older
    // cursor pages makes the same message reappear when history is paged.
    if (!isNewestConversationMessagesQueryKey(key) || !old?.items || old.items.some((item) => item.id === message.id)) continue;
    // Drop a matching optimistic row so SSE-first delivery does not leave
    // optimistic-* + server id both visible until the next invalidate.
    const withoutOptimistic = old.items.filter((item) => {
      if (!item.id.startsWith('optimistic-')) return true;
      if (item.senderId !== message.senderId) return true;
      return !((item.body || '') === (message.body || '') && (item.imageUrl || null) === (message.imageUrl || null));
    });
    const replacedOptimistic = withoutOptimistic.length < old.items.length;
    const items = [...withoutOptimistic, message].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
    queryClient.setQueryData<MessagesPage>(key, {
      ...old,
      items,
      meta: old.meta
        ? { ...old.meta, total: Math.max(0, (old.meta.total ?? old.items.length) + (replacedOptimistic ? 0 : 1)) }
        : old.meta,
    });
  }
}

/**
 * Apply an incoming message to inbox query caches. A message event already
 * contains the new preview and timestamp, so refetching every cached inbox
 * page is unnecessary when the conversation is present locally. A REST
 * reconciliation is retained when the row is not loaded (or a server-side
 * search/unread result may now include it).
 */
function updateConversationListsFromLiveMessage(
  queryClient: ReturnType<typeof useQueryClient>,
  conversationId: string,
  message: Message,
  currentUserId: string,
) {
  const incomingIsUnread =
    message.senderId !== currentUserId && !message.readAt && !message.deletedAt;
  let foundConversation = false;
  let shouldRefetchList = false;
  let unreadConversationBecameUnread = false;

  const listQueries = queryClient.getQueryCache().findAll({
    queryKey: queryKeys.conversations.mineRoot(),
  });

  for (const query of listQueries) {
    const cached = queryClient.getQueryData<PaginatedResponse<ConversationListItem>>(query.queryKey);
    if (!cached?.items) continue;
    const params = (query.queryKey[2] ?? {}) as {
      page?: number;
      q?: string;
      unreadOnly?: boolean;
      archivedOnly?: boolean;
      source?: 'users' | 'stores';
    };
    const index = cached.items.findIndex(item => item.id === conversationId);

    if (index < 0) {
      // A new message can move a row from a later page to page one. For a
      // search result, only reconcile when the new text can satisfy that
      // search; unread-only needs reconciliation only for an inbound event.
      if (
        // Archived-only views cannot gain a row from an ordinary new message.
        !params.archivedOnly && (
          // A new message can promote a later-page conversation to page one.
          ((!params.q && !params.unreadOnly && !params.source) && (params.page ?? 1) === 1) ||
          // Search also matches participant/listing names, which are not part
          // of the message event, so body-only matching would miss valid rows.
          Boolean(params.q) ||
          Boolean(params.source) ||
          (Boolean(params.unreadOnly) && incomingIsUnread)
        )
      ) {
        shouldRefetchList = true;
      }
      continue;
    }

    foundConversation = true;
    const current = cached.items[index];
    const currentTime = Date.parse(current?.lastMessage?.createdAt ?? current?.updatedAt ?? "");
    const incomingTime = Date.parse(message.createdAt);
    if (Number.isFinite(currentTime) && Number.isFinite(incomingTime) && incomingTime <= currentTime) {
      continue;
    }

    const previousUnread = (current?.unreadCount ?? 0) > 0;
    if (incomingIsUnread && !previousUnread) unreadConversationBecameUnread = true;
    const items = cached.items.map(item => item.id === conversationId
      ? {
          ...item,
          lastMessage: message,
          updatedAt: message.createdAt,
          unreadCount: item.unreadCount + (incomingIsUnread ? 1 : 0),
        }
      : item);
    items.sort((a, b) => {
      if (Boolean(a.mySettings?.pinnedAt) !== Boolean(b.mySettings?.pinnedAt)) {
        return a.mySettings?.pinnedAt ? -1 : 1;
      }
      return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
    });
    queryClient.setQueryData(query.queryKey, { ...cached, items });

    if ((params.page ?? 1) > 1 && !params.q && !params.unreadOnly && !params.archivedOnly) {
      shouldRefetchList = true;
    }
  }

  if (shouldRefetchList) {
    void queryClient.invalidateQueries({ queryKey: queryKeys.conversations.mineRoot() });
  }

  if (incomingIsUnread) {
    const unreadCount = queryClient.getQueryData<number>(queryKeys.conversations.unreadCount());
    if (unreadConversationBecameUnread && typeof unreadCount === 'number' && !shouldRefetchList && foundConversation) {
      queryClient.setQueryData<number>(queryKeys.conversations.unreadCount(), unreadCount + 1);
    } else if (!foundConversation || shouldRefetchList || typeof unreadCount !== 'number') {
      void queryClient.invalidateQueries({ queryKey: queryKeys.conversations.unreadCount() });
    }
  }
}

/**
 * Apply a read receipt to the cached inbox lists instead of refetching them
 * (the inbox query is the heaviest messaging read). Falls back to targeted
 * invalidation only for views that cannot be patched safely:
 *  - the conversation is in no cached list, or
 *  - an unread-only list must drop the row I just read.
 */
function applyReadReceiptToConversationLists(
  queryClient: ReturnType<typeof useQueryClient>,
  conversationId: string,
  messageIds: string[],
  readAt: string,
  readerId: string,
  currentUserId: string,
) {
  const iRead = readerId === currentUserId;
  const readIds = new Set(messageIds);
  let found = false;
  let becameRead = false;
  const staleKeys: (readonly unknown[])[] = [];

  const listQueries = queryClient.getQueryCache().findAll({
    queryKey: queryKeys.conversations.mineRoot(),
  });
  for (const query of listQueries) {
    const cached = queryClient.getQueryData<PaginatedResponse<ConversationListItem>>(query.queryKey);
    if (!cached?.items) continue;
    const item = cached.items.find(entry => entry.id === conversationId);
    if (!item) continue;
    found = true;
    const params = (query.queryKey[2] ?? {}) as { unreadOnly?: boolean };
    if (iRead && params.unreadOnly) {
      staleKeys.push(query.queryKey);
      continue;
    }
    const lastIsRead = Boolean(item.lastMessage && readIds.has(item.lastMessage.id));
    const wasUnread = iRead && item.unreadCount > 0;
    if (!wasUnread && !lastIsRead) continue;
    if (wasUnread) becameRead = true;
    queryClient.setQueryData(query.queryKey, {
      ...cached,
      items: cached.items.map(entry =>
        entry.id !== conversationId
          ? entry
          : {
              ...entry,
              unreadCount: iRead ? 0 : entry.unreadCount,
              lastMessage:
                entry.lastMessage && readIds.has(entry.lastMessage.id)
                  ? { ...entry.lastMessage, readAt }
                  : entry.lastMessage,
            },
      ),
    });
  }

  if (!found) {
    void queryClient.invalidateQueries({ queryKey: queryKeys.conversations.mineRoot() });
  } else {
    for (const key of staleKeys) void queryClient.invalidateQueries({ queryKey: key, exact: true });
  }

  // Only my own reads change my unread badge; the other party's read never does.
  if (iRead) {
    const unreadCount = queryClient.getQueryData<number>(queryKeys.conversations.unreadCount());
    if (found && becameRead && typeof unreadCount === 'number') {
      queryClient.setQueryData<number>(queryKeys.conversations.unreadCount(), Math.max(0, unreadCount - 1));
    } else if (!found || typeof unreadCount !== 'number' || staleKeys.length > 0) {
      void queryClient.invalidateQueries({ queryKey: queryKeys.conversations.unreadCount() });
    }
  }
}

function markDeletedInCaches(
  queryClient: ReturnType<typeof useQueryClient>,
  conversationId: string,
  messageId: string,
  deletedAt: string,
) {
  queryClient.setQueriesData<MessagesPage>(
    { queryKey: queryKeys.conversations.messagesRoot(conversationId) },
    (old) => {
      if (!old?.items) return old;
      return {
        ...old,
        items: old.items.map((m) => {
          if (m.id === messageId) {
            return { ...m, body: '', imageUrl: null, audioUrl: null, fileUrl: null, fileName: null, fileMimeType: null, fileSize: null, reactions: [], deletedAt };
          }
          if (m.replyToMessageId === messageId && m.replyToMessage) {
            return { ...m, replyToMessage: { ...m.replyToMessage, body: '', deletedAt } };
          }
          return m;
        }),
      };
    },
  );
}

export function updateMessageReactionInCaches(
  queryClient: ReturnType<typeof useQueryClient>,
  conversationId: string,
  messageId: string,
  emoji: string,
  count: number,
  reactedByMe: boolean,
) {
  queryClient.setQueriesData<MessagesPage>(
    { queryKey: queryKeys.conversations.messagesRoot(conversationId) },
    old => old?.items
      ? {
          ...old,
          items: old.items.map(message => {
            if (message.id !== messageId) return message;
            const reactions = (message.reactions ?? []).filter(item => item.emoji !== emoji);
            if (count > 0) reactions.push({ emoji, count, reactedByMe });
            return { ...message, reactions };
          }),
        }
      : old,
  );
}

function markReadInCaches(
  queryClient: ReturnType<typeof useQueryClient>,
  conversationId: string,
  messageIds: string[],
  readAt: string,
) {
  const ids = new Set(messageIds);
  queryClient.setQueriesData<MessagesPage>(
    { queryKey: queryKeys.conversations.messagesRoot(conversationId) },
    old => old?.items
      ? { ...old, items: old.items.map(message => ids.has(message.id) ? { ...message, readAt } : message) }
      : old,
  );
}

/** Anything the stream may have dropped while we were disconnected → refetch from the API (source of truth). */
function refetchAfterGap(queryClient: ReturnType<typeof useQueryClient>) {
  void queryClient.invalidateQueries({ queryKey: queryKeys.notifications.mineRoot() });
  void queryClient.invalidateQueries({ queryKey: queryKeys.notifications.unreadCount() });
  void queryClient.invalidateQueries({ queryKey: queryKeys.conversations.all() });
  void queryClient.invalidateQueries({ queryKey: queryKeys.serviceRequests.all() });
  void queryClient.invalidateQueries({ queryKey: queryKeys.appointments.all() });
  void queryClient.invalidateQueries({ queryKey: queryKeys.requests.all() });
  void queryClient.invalidateQueries({ queryKey: queryKeys.marketplaceOrders.root() });
  void queryClient.invalidateQueries({ queryKey: queryKeys.stores.memberInvites() });
}

/**
 * Notification types whose arrival also means a data list on screen is stale.
 * The notification row alone refreshes only the bell; without this an open
 * orders/offers/invites page stays outdated until a manual reload (polling is
 * disabled app-wide). Keys are invalidated once per debounce window.
 */
const LIVE_DATA_KEYS_BY_TYPE: Record<string, readonly (readonly unknown[])[]> = {
  MARKETPLACE_ORDER_NEW: [queryKeys.marketplaceOrders.root(), queryKeys.marketplaceOrders.detailRoot()],
  MARKETPLACE_ORDER_UPDATE: [queryKeys.marketplaceOrders.root(), queryKeys.marketplaceOrders.detailRoot()],
  NEW_REQUEST_OFFER: [['requests']],
  REQUEST_OFFER_ACCEPTED: [['requests']],
  STORE_MEMBER_INVITED: [['stores', 'member-invites']],
};

const RECONNECT_BASE_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;
const SSE_HEARTBEAT_TIMEOUT_MS = 45_000;
// A healthy stream should live longer than the ~30s idle limit observed on
// some hosting paths. Short clean closes still need backoff; otherwise a 200
// response followed by an immediate EOF reconnects forever at the base delay.
const SSE_STABLE_CONNECTION_MS = 25_000;
const NOTIFICATION_REFRESH_DEBOUNCE_MS = 180;
const SSE_LAST_EVENT_STORAGE_KEY = 'marketplat:sse:last-event-id';

export function useNotificationStream(options?: Options) {
  const isAuthenticated = useAuthStore(selectIsAuthenticated);
  const accessToken = useAuthStore(selectAccessToken);
  const userId = useAuthStore(selectUser)?.id ?? null;
  // FIX N4: boolean presence only — avoids SSE restart on every refresh rotation.
  const hasAccessToken = Boolean(accessToken);
  const queryClient = useQueryClient();
  const [connected, setConnected] = useState(false);
  const onEventRef = useRef(options?.onEvent);
  const accessTokenRef = useRef(accessToken);
  const isAuthenticatedRef = useRef(isAuthenticated);

  // SW-SSE-TOKEN-REF-01: keep the refs fresh without triggering the
  // SSE effect. The connection itself only cares about "is this user
  // logged in at all" — not which specific access token is currently
  // in the store. Reading the token from a ref on the retry tick lets
  // the same connection survive every 14-minute rotation of the access
  // token, which previously tore down the SSE stream and re-established
  // it (a 1-3 second window of missed events, six times an hour).
  useEffect(() => {
    onEventRef.current = options?.onEvent;
  }, [options?.onEvent]);

  useEffect(() => {
    accessTokenRef.current = accessToken;
  }, [accessToken]);

  useEffect(() => {
    isAuthenticatedRef.current = isAuthenticated;
  }, [isAuthenticated]);

  useEffect(() => {
    if (!isAuthenticated) {
      setConnected(false);
      streamConnected = false;
      return;
    }

    const sessionUserId = userId;
    const ac = new AbortController();
    let closed = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    // Resume point: id of the last event applied. Sent as Last-Event-ID so the
    // server replays what we missed; absent on the very first connect.
    let lastEventId: string | undefined;
    try {
      lastEventId = safeStorageGet(SSE_LAST_EVENT_STORAGE_KEY, 'session') ?? undefined;
    } catch {
      lastEventId = undefined;
    }
    let everConnected = false;
    let failures = 0;
    let connectionStartedAt = 0;
    let notificationRefreshTimer: ReturnType<typeof setTimeout> | undefined;
    // Poll only as a low-frequency safety net while SSE is unavailable.
    // Healthy streams remain event-driven; background/offline tabs do no work.
    const disconnectedFallbackTimer = setInterval(() => {
      if (
        closed ||
        streamConnected ||
        !accessTokenRef.current ||
        document.visibilityState === 'hidden' ||
        !navigator.onLine ||
        useAuthStore.getState().user?.id !== sessionUserId
      ) return;
      void queryClient.invalidateQueries({ queryKey: queryKeys.notifications.mineRoot() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.notifications.unreadCount() });
    }, 90_000);
    let pendingServiceDataRefresh = false;
    const pendingLiveDataKeys = new Map<string, readonly unknown[]>();
    const flushNotificationRefresh = () => {
      if (useAuthStore.getState().user?.id !== sessionUserId) {
        pendingServiceDataRefresh = false;
        pendingLiveDataKeys.clear();
        return;
      }
      // Coalesce rapid created/updated/read/deleted events. The database is
      // the source of truth, so one reconciliation after the burst is enough.
      void queryClient.invalidateQueries({ queryKey: queryKeys.notifications.mineRoot() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.notifications.unreadCount() });
      if (pendingServiceDataRefresh) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.serviceRequests.all() });
        void queryClient.invalidateQueries({ queryKey: queryKeys.appointments.all() });
      }
      for (const key of pendingLiveDataKeys.values()) {
        void queryClient.invalidateQueries({ queryKey: key });
      }
      pendingLiveDataKeys.clear();
      pendingServiceDataRefresh = false;
    };
    const scheduleNotificationRefresh = (notificationType?: string) => {
      if (
        notificationType === 'SERVICE_REQUEST_NEW' ||
        notificationType === 'SERVICE_REQUEST_UPDATE' ||
        notificationType === 'APPOINTMENT_UPDATE'
      ) {
        pendingServiceDataRefresh = true;
      }
      for (const key of LIVE_DATA_KEYS_BY_TYPE[notificationType ?? ''] ?? []) {
        pendingLiveDataKeys.set(JSON.stringify(key), key);
      }
      if (notificationRefreshTimer) return;
      notificationRefreshTimer = setTimeout(() => {
        notificationRefreshTimer = undefined;
        if (closed || ac.signal.aborted) {
          pendingServiceDataRefresh = false;
          pendingLiveDataKeys.clear();
          return;
        }
        flushNotificationRefresh();
      }, NOTIFICATION_REFRESH_DEBOUNCE_MS);
    };
    const nextDelay = () =>
      Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** Math.min(failures, 5)) *
      (0.75 + Math.random() * 0.5); // jitter: don't reconnect a whole fleet in lockstep

    async function connect() {
      if (closed) return;
      // Read the token fresh on every connect/reconnect from the ref,
      // so a rotation mid-stream does not require tearing down.
      const token = accessTokenRef.current;
      if (!token) {
        // FIX N4-SSE-OFFLINE-BOOT: app may start offline with
        // isAuthenticated=true and accessToken='' (auth.store
        // onRehydrateStorage). Previously we returned with no timer, so
        // when the real token arrived the effect did not re-run (deps
        // are only isAuthenticated + queryClient). Schedule a soft
        // retry so connect picks up the token after AuthHydration
        // finishes without requiring a full page reload.
        if (!closed && isAuthenticatedRef.current) {
          retryTimer = setTimeout(connect, nextDelay());
        }
        return;
      }
      try {
        const res = await fetch(`${API_BASE_URL}/notifications/stream`, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'text/event-stream',
            ...(lastEventId ? { 'Last-Event-ID': lastEventId } : {}),
          },
          signal: ac.signal,
          credentials: 'include',
        });
        if (!res.ok || !res.body) {
          throw new Error(`stream HTTP ${res.status}`);
        }
        setConnected(true);
        streamConnected = true;
        connectionStartedAt = Date.now();
        // Reconnect with no resume point (first drop before any id, or after a
        // server restart) cannot be replayed → refetch once to be safe.
        if (everConnected && !lastEventId) refetchAfterGap(queryClient);
        everConnected = true;

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (!closed) {
          let heartbeatTimer: ReturnType<typeof setTimeout> | undefined;
          const heartbeatTimeout = new Promise<never>((_, reject) => {
            heartbeatTimer = setTimeout(() => reject(new Error('SSE heartbeat timeout')), SSE_HEARTBEAT_TIMEOUT_MS);
          });
          let result: ReadableStreamReadResult<Uint8Array>;
          try {
            result = await Promise.race([reader.read(), heartbeatTimeout]);
          } catch (error) {
            await reader.cancel().catch(() => undefined);
            throw error;
          } finally {
            if (heartbeatTimer) clearTimeout(heartbeatTimer);
          }
          const { done, value } = result;
          if (done) break;
          if (value.byteLength > MAX_SSE_CHUNK_BYTES) {
            throw new Error('SSE network chunk exceeded the client safety limit');
          }
          buffer += decoder.decode(value, { stream: true });
          const { frames, remainder } = splitSseFrames(buffer);
          buffer = remainder;
          for (const chunk of frames) {
            if (utf8ByteLength(chunk) > MAX_SSE_FRAME_BYTES) {
              throw new Error('SSE frame exceeded the client safety limit');
            }
            const lines = chunk.split(/\r\n|\r|\n/);
            let eventName = 'message';
            let eventId: string | undefined;
            const dataLines: string[] = [];
            for (const line of lines) {
              if (line.startsWith('event:')) eventName = line.slice(6).trim();
              else if (line.startsWith('id:')) eventId = line.slice(3).trim();
              else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
            }
            if (eventName === 'resync') {
              if (useAuthStore.getState().user?.id !== sessionUserId) {
                continue;
              }
              // FIX-F3-RESYNC-01: clear lastEventId; otherwise every reconnect
              // re-sends the same stale id and the server re-emits resync+refetch.
              lastEventId = undefined;
              try { safeStorageRemove(SSE_LAST_EVENT_STORAGE_KEY, 'session'); } catch { /* storage unavailable */ }
              // Server could not prove the replay was complete → drop caches' trust.
              refetchAfterGap(queryClient);
              continue;
            }
            if (!dataLines.length) continue;
            if (eventName !== 'notification' && eventName !== 'message') continue;

            try {
              // A tab can switch accounts without briefly becoming
              // unauthenticated. Never apply an event from the old SSE
              // connection to the new account's React Query cache.
              if (useAuthStore.getState().user?.id !== sessionUserId) {
                continue;
              }
              const payload = JSON.parse(dataLines.join('\n')) as LiveStreamPayload;

              if (payload.type === 'message:new') {
                appendMessageToCaches(queryClient, payload.conversationId, payload.message);
                void upsertCachedMessage(payload.conversationId, payload.message, sessionUserId);
                updateConversationListsFromLiveMessage(
                  queryClient,
                  payload.conversationId,
                  payload.message,
                  sessionUserId,
                );
              } else if (payload.type === 'message:deleted') {
                markDeletedInCaches(
                  queryClient,
                  payload.conversationId,
                  payload.messageId,
                  payload.deletedAt,
                );
                void markCachedMessageDeleted(payload.conversationId, payload.messageId, payload.deletedAt, sessionUserId);
                void queryClient.invalidateQueries({ queryKey: queryKeys.conversations.mineRoot() });
                void queryClient.invalidateQueries({ queryKey: queryKeys.conversations.unreadCount() });
              } else if (payload.type === 'message:reaction') {
                updateMessageReactionInCaches(queryClient, payload.conversationId, payload.messageId, payload.emoji, payload.count, payload.reactedByMe);
              } else if (payload.type === 'message:read') {
                markReadInCaches(queryClient, payload.conversationId, payload.messageIds, payload.readAt);
                void markCachedMessagesRead(payload.conversationId, payload.messageIds, payload.readAt, sessionUserId);
                applyReadReceiptToConversationLists(
                  queryClient,
                  payload.conversationId,
                  payload.messageIds,
                  payload.readAt,
                  payload.readerId,
                  sessionUserId,
                );
              } else if (payload.type === 'conversation:updated') {
                if (payload.action === 'deleted') {
                  // A per-user inbox delete also invalidates the local offline
                  // snapshot; otherwise offline navigation could resurrect it.
                  void removeCachedConversation(payload.conversationId, sessionUserId);
                }
                void queryClient.invalidateQueries({ queryKey: queryKeys.conversations.mineRoot() });
                void queryClient.invalidateQueries({ queryKey: queryKeys.conversations.unreadCount() });
              } else if (payload.type === 'notification') {
                // Event callbacks/toasts remain immediate; only the REST
                // reconciliation is debounced across a burst of notifications.
                scheduleNotificationRefresh(payload.notificationType);
                // A new report must show up in the open admin queue and its
                // badges without a manual refresh (admin polling is disabled).
                if (payload.action === 'created' && payload.notificationType === 'MODERATION_REPORT_RECEIVED') {
                  void queryClient.invalidateQueries({ queryKey: queryKeys.admin.reportsRoot() });
                  void queryClient.invalidateQueries({ queryKey: queryKeys.admin.opsQueue() });
                  void queryClient.invalidateQueries({ queryKey: queryKeys.admin.stats() });
                }
              }

              // FIX-F1-ORDER-01: advance lastEventId only after the handler
              // succeeds; otherwise a throw silently loses the event forever.
              onEventRef.current?.(payload);
              if (eventId) {
                lastEventId = eventId;
                try { safeStorageSet(SSE_LAST_EVENT_STORAGE_KEY, eventId, 'session'); } catch { /* storage unavailable */ }
              }
            } catch {
              /* ignore */
            }
          }
          if (utf8ByteLength(buffer) > MAX_SSE_BUFFER_BYTES) {
            throw new Error('SSE frame exceeded the client safety limit');
          }
        }
      } catch {
        setConnected(false);
        streamConnected = false;
        if (!closed && !ac.signal.aborted) {
          // Only reset the failure streak after a genuinely stable connection.
          // A quick HTTP 200 followed by EOF/timeout is not a healthy session.
          if (connectionStartedAt && Date.now() - connectionStartedAt >= SSE_STABLE_CONNECTION_MS) {
            failures = 0;
          }
          failures += 1;
          retryTimer = setTimeout(connect, nextDelay());
        }
        connectionStartedAt = 0;
        return;
      }
      setConnected(false);
      streamConnected = false;
      if (!closed && !ac.signal.aborted) {
        // Some hosting paths close an SSE stream cleanly after a short idle
        // window. Treat a short-lived clean EOF as a reconnect failure too,
        // so we back off instead of creating repeated 1s/2s reconnect loops.
        if (connectionStartedAt && Date.now() - connectionStartedAt >= SSE_STABLE_CONNECTION_MS) {
          failures = 0;
        }
        failures += 1;
        retryTimer = setTimeout(connect, nextDelay());
      }
      connectionStartedAt = 0;
    }

    const onOnline = () => {
      if (!closed && !streamConnected) {
        if (retryTimer) clearTimeout(retryTimer);
        retryTimer = setTimeout(connect, 0);
      }
    };
    const unsubscribeNetwork = subscribeNetworkLifecycle((event) => {
      if (event.type === 'online' || event.type === 'resume') onOnline();
    });

    void connect();

    return () => {
      unsubscribeNetwork();
      closed = true;
      ac.abort();
      clearInterval(disconnectedFallbackTimer);
      if (retryTimer) clearTimeout(retryTimer);
      if (notificationRefreshTimer) {
        clearTimeout(notificationRefreshTimer);
        notificationRefreshTimer = undefined;
        // Do not lose a delivered event just because the stream component
        // unmounted before its debounce window elapsed (unless account changed).
        flushNotificationRefresh();
      }
      pendingServiceDataRefresh = false;
      pendingLiveDataKeys.clear();
      setConnected(false);
      streamConnected = false;
    };
    // SW-SSE-TOKEN-REF-01 + FIX N4-SSE-OFFLINE-BOOT:
    // hasAccessToken (boolean) re-runs the effect when token appears
    // after offline boot, without restarting on every token rotation.
  }, [isAuthenticated, queryClient, hasAccessToken, userId]);

  return { connected };
}
