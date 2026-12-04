'use client';
import { reportBackgroundFailure } from '../../lib/backgroundTask';

import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { conversationsApi } from '@/api/conversations.api';
import { queryKeys } from '@/lib/queryKeys';
import { CACHE_TTL } from '@/lib/constants';
import {
  useAuthStore,
  selectIsAuthenticated,
  selectHasAccessToken,
  selectUser,
} from '@/store/auth.store';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import type { ConversationsQuery, MessagesQuery, ConversationListItem, Message } from '@/types/conversation.types';
import type { PaginatedResponse } from '@/types/api.types';
import {
  saveConversationsList,
  getConversationsList,
  saveMessagesForConversation,
  getMessagesForConversation,
  saveUnreadConversationCount,
  getUnreadConversationCount,
} from '@/lib/offlineMessagesStore';
import { offlineMeta } from '@/lib/apiPagination';
import { saveConversationMedia, getConversationMedia, cacheConversationMediaBlobs } from '@/lib/conversationMediaStore';

export function useMyConversations(params?: ConversationsQuery) {
  const isAuthenticated = useAuthStore(selectIsAuthenticated);
  const hasToken = useAuthStore(selectHasAccessToken);
  const userId = useAuthStore(selectUser)?.id ?? null;
  const isOnline = useOnlineStatus();

  return useQuery({
    queryKey: queryKeys.conversations.mine(params),
    queryFn: async ({ signal }) => {
      try {
        const data = await conversationsApi.getMine(params, { signal }).then((r) => r.data.data);
        // احفظ دائمًا عند نجاح الشبكة — بما فيها القائمة الفارغة —
        // حتى لا تبقى محادثات محذوفة ظاهرة أوفلاين (FIX OFFLINE-MSG-EMPTY-01).
        if (data?.items) {
          // FIX MSG-STORE-USER-PASS-MY-CONV-SAVE-01: userId passed so
          // the store's write-side user check actually runs.
          void saveConversationsList(data.items, userId);
        }
        return data;
      } catch (err) {
        if (signal.aborted) throw err;
        // The local snapshot contains only the cached inbox window and cannot
        // prove that a full-text, source, unread, or archive filter is complete.
        // Do not return unrelated rows or pretend a partial offline search is global.
        if (params?.q || params?.source || params?.unreadOnly || params?.archivedOnly || params?.includeArchived) {
          throw err;
        }
        const cached = await getConversationsList(userId);
        if (cached.length > 0) {
          return { items: cached, meta: offlineMeta(cached.length) };
        }
        throw err;
      }
    },
    staleTime: CACHE_TTL.conversations,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    // Live message previews arrive over SSE. No periodic inbox polling is
    // needed; explicit mutations and a reconnect/resync update the cache.
    // أونلاين: فقط مع توكن. أوفلاين: شغّل queryFn لإرجاع الكاش المحلي.
    enabled: isAuthenticated && (hasToken || !isOnline),
  });
}

/** GET /conversations/:id — single thread metadata (participants, ad). */
export function useConversation(id: string) {
  const isAuthenticated = useAuthStore(selectIsAuthenticated);
  const hasToken = useAuthStore(selectHasAccessToken);
  const userId = useAuthStore(selectUser)?.id ?? null;
  const isOnline = useOnlineStatus();
  const queryClient = useQueryClient();
  const cachedEntry = queryClient.getQueriesData<PaginatedResponse<ConversationListItem>>({
    queryKey: queryKeys.conversations.mineRoot(),
  }).find(([, data]) => data?.items?.some((item) => item.id === id));
  const cachedConversation = cachedEntry?.[1]?.items.find((item) => item.id === id);
  const cachedUpdatedAt = cachedEntry
    ? queryClient.getQueryState(cachedEntry[0])?.dataUpdatedAt
    : undefined;

  return useQuery({
    queryKey: queryKeys.conversations.detail(id),
    queryFn: async ({ signal }) => {
      try {
        return await conversationsApi.getById(id, { signal }).then((r) => r.data.data);
      } catch (err) {
        if (signal.aborted) throw err;
        // FIX MSG-STORE-USER-PASS-CONV-DETAIL-01: userId passed so the
        // store's read-side user check actually runs.
        const list = await getConversationsList(userId);
        const hit = list.find((c) => c.id === id);
        if (hit) return hit;
        throw err;
      }
    },
    staleTime: CACHE_TTL.conversations,
    initialData: cachedConversation,
    initialDataUpdatedAt: cachedUpdatedAt,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    enabled: isAuthenticated && Boolean(id) && (hasToken || !isOnline),
  });
}

/**
 * GET /conversations/:id/messages — مع IndexedDB للرسائل السابقة offline.
 * الترتيب المعروض تصاعدي (أقدم → أحدث) كما كان.
 */
export function useConversationMedia(conversationId: string, enabled = true) {
  const isAuthenticated = useAuthStore(selectIsAuthenticated);
  const hasToken = useAuthStore(selectHasAccessToken);
  const userId = useAuthStore(selectUser)?.id ?? null;
  const isOnline = useOnlineStatus();
  return useQuery({
    queryKey: queryKeys.conversations.media(conversationId),
    queryFn: async ({ signal }) => {
      try {
        const items = await conversationsApi.getMedia(conversationId, 100, { signal }).then((r) => r.data.data ?? []);
        if (userId) {
          void saveConversationMedia(userId, conversationId, items).catch((error) => reportBackgroundFailure('frontend/hooks/queries/useConversations.ts', error));
          void cacheConversationMediaBlobs(userId, conversationId, items).catch((error) => reportBackgroundFailure('frontend/hooks/queries/useConversations.ts', error));
        }
        return items;
      } catch (error) {
        if (signal.aborted) throw error;
        if (userId) {
          const cached = await getConversationMedia(userId, conversationId).catch(() => []);
          if (cached.length) return cached;
        }
        throw error;
      }
    },
    staleTime: CACHE_TTL.conversationDetail,
    refetchOnWindowFocus: false,
    enabled: enabled && isAuthenticated && Boolean(conversationId) && (hasToken || !isOnline),
  });
}

export function useMessages(conversationId: string, params?: MessagesQuery) {
  const isAuthenticated = useAuthStore(selectIsAuthenticated);
  const hasToken = useAuthStore(selectHasAccessToken);
  const userId = useAuthStore(selectUser)?.id ?? null;
  const isOnline = useOnlineStatus();

  // Instant first paint: show the locally stored newest window while the
  // network request is in flight, then let the fresh response replace it.
  // Only for the newest window (older cursor pages are never seeded) and
  // keyed by conversation id so a stale seed can't leak across threads.
  const isNewestWindow = !params?.before;
  const [seed, setSeed] = useState<{ id: string; items: Message[] } | null>(null);
  useEffect(() => {
    if (!isNewestWindow || !conversationId || userId === null) return;
    let alive = true;
    void Promise.resolve(getMessagesForConversation(conversationId, userId))
      .then((items) => {
        if (alive && items && items.length > 0) setSeed({ id: conversationId, items });
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [conversationId, userId, isNewestWindow]);
  const placeholder =
    seed && seed.id === conversationId
      ? { items: seed.items, meta: offlineMeta(seed.items.length) }
      : undefined;

  return useQuery({
    queryKey: queryKeys.conversations.messages(conversationId, params),
    placeholderData: isNewestWindow ? placeholder : undefined,
    queryFn: async ({ signal }) => {
      try {
        const data = await conversationsApi
          .getMessages(conversationId, params, { signal })
          .then((r) => {
            const payload = r.data.data ?? {
              items: [],
              meta: offlineMeta(0),
            };
            return { ...payload, items: [...payload.items].reverse() };
          });
        // Cache only the authoritative newest window. Older cursor windows
        // are merged in ChatWindow and must not overwrite the local newest cache.
        if (params?.before !== '__disabled__') {
          void saveMessagesForConversation(conversationId, data.items, userId);
        }
        return data;
      } catch (err) {
        if (signal.aborted) throw err;
        // FIX MSG-STORE-USER-PASS-MESSAGES-GET-01: userId passed to the
        // read so the store's read-side user check actually runs.
        const cached = await getMessagesForConversation(conversationId, userId);
        if (cached && cached.length > 0) {
          return { items: cached, meta: offlineMeta(cached.length) };
        }
        throw err;
      }
    },
    staleTime: CACHE_TTL.messages,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    // SSE delivers new/deleted messages; resync invalidates this query only after a detected gap.
    enabled: isAuthenticated && Boolean(conversationId) && params?.before !== '__disabled__' && (hasToken || !isOnline),
  });
}

/** GET /conversations/unread-count — badge + تخزين محلي. */
export function useUnreadConversationCount() {
  const isAuthenticated = useAuthStore(selectIsAuthenticated);
  const hasToken = useAuthStore(selectHasAccessToken);
  const userId = useAuthStore(selectUser)?.id ?? null;
  const isOnline = useOnlineStatus();

  return useQuery({
    queryKey: queryKeys.conversations.unreadCount(),
    queryFn: async ({ signal }) => {
      try {
        const count = await conversationsApi
          .getUnreadCount({ signal })
          .then((r) => r.data.data?.count ?? 0);
        // FIX MSG-STORE-USER-PASS-UNREAD-SAVE-01: userId passed so the
        // store's write-side user check actually runs.
        void saveUnreadConversationCount(count, userId);
        return count;
      } catch (err) {
        if (signal.aborted) throw err;
        // FIX MSG-STORE-USER-PASS-UNREAD-GET-01: userId passed on read too.
        const cached = await getUnreadConversationCount(userId);
        if (cached != null) return cached;
        throw err;
      }
    },
    // FIX CONV-TTL-FALLBACK-CLEANUP-01: was
    // CACHE_TTL.conversationUnreadCount ?? CACHE_TTL.conversations.
    // conversationUnreadCount is a real constant (15_000) --
    // the ?? could only fire if someone renamed/deleted it,
    // silently falling back to a different semantic TTL.
    staleTime: CACHE_TTL.conversationUnreadCount,
    // HYDRATION-DEDUP: ProtectedSidebar and MessagesLink (desktop) and
    // BottomNav (mobile) all mount this hook on protected routes.
    // Without this flag each mounted navigation surface can trigger an
    // unnecessary immediate duplicate request. The cached count remains
    // available while offline; a refresh is explicit or caused by cache
    // invalidation when a relevant event is received.
    refetchOnMount: false,
    enabled: isAuthenticated && (hasToken || !isOnline),
  });
}
