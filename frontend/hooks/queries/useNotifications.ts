'use client';

import { useEffect } from 'react';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { notificationsApi } from '@/api/notifications.api';
import { queryKeys } from '@/lib/queryKeys';
import { CACHE_TTL } from '@/lib/constants';
import { useAuthStore, selectIsAuthenticated, selectHasAccessToken, selectIsAuthResolving } from '@/store/auth.store';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
// import { pollingInterval } from '@/lib/polling'; // FIX: unused after disabling polling
import {
  getNotificationsCache,
  saveNotificationsItemsCache,
  saveUnreadCountCache,
} from '@/lib/notificationsCache';
import type { NotificationsQuery } from '@/types/notification.types';
import { offlineMeta } from '@/lib/apiPagination';

/**
 * GET /notifications — powers NotificationsDropdown's list.
 *
 * OFFLINE: تُبذَر أحدث نسخة محفوظة للعرض الأساسي بعد أول render في المتصفح.
 * عند انقطاع الاتصال فقط، يُشتق تبويب "غير مقروء" من هذه اللقطة المحلية؛ أما
 * أثناء الاتصال فيُرسل unreadOnly للخادم حتى لا تُخفى عناصر أقدم بسبب حدّ اللقطة.
 * وتُحدَّث النسخة المحلية تلقائيًا كلما نجح طلب العرض الأساسي من الخادم.
 */
export function useMyNotifications(params?: NotificationsQuery, options?: { enabled?: boolean }) {
  const isAuthenticated = useAuthStore(selectIsAuthenticated);
  const hasToken = useAuthStore(selectHasAccessToken);
  const isOnline = useOnlineStatus();
  // FIX NOTIFICATIONS-OFFLINE-CACHE-SCOPE-01: the cache-seeding
  // guard only checked unreadOnly, but NotificationsQuery
  // (types/notification.types.ts) also carries type and category
  // filters. A type-filtered first page (?type=MESSAGE, page 1) or
  // a category-filtered one (?category=messages, page 1) was being
  // written into the generic notifications cache, so a later
  // unfiltered offline open of /notifications showed only that
  // subset. Same class as ADS-OFFLINE-CACHE-SCOPE-01/-02 and
  // APPT-OFFLINE-CACHE-SCOPE-01.
  const isBaseView =
    !params?.unreadOnly &&
    !params?.type &&
    !params?.category;
  // The base snapshot is the only durable local list. While offline, seed an
  // unread-only query from that snapshot as well; online unread queries must
  // come from the server so older unread rows are not hidden by the 30-row cap.
  const canSeedOfflineView =
    !params?.type &&
    !params?.category &&
    (!params?.unreadOnly || !isOnline);
  const queryClient = useQueryClient();
  const queryKey = queryKeys.notifications.mine(params);
  const queryKeyJson = JSON.stringify(queryKey);

  // Hydration-safe offline seed: the browser-only notification snapshot is
  // applied after the first render, never as render-time initialData.
  useEffect(() => {
    if (!canSeedOfflineView) return;
    let stableKey: readonly unknown[];
    try { stableKey = JSON.parse(queryKeyJson) as readonly unknown[]; } catch { return; }
    if (queryClient.getQueryData(stableKey) !== undefined) return;
    const cached = getNotificationsCache();
    if (!cached?.items.length) return;
    const items = params?.unreadOnly
      ? cached.items.filter((item) => !item.readAt)
      : cached.items;
    const savedAt = Date.parse(cached.savedAt);
    queryClient.setQueryData(
      stableKey,
      { items, meta: offlineMeta(items.length) },
      { updatedAt: Number.isFinite(savedAt) && savedAt > 0 ? savedAt : Date.now() },
    );
  }, [canSeedOfflineView, isBaseView, params?.unreadOnly, queryClient, queryKeyJson]);

  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => notificationsApi.getMine(params, { signal }).then((r) => r.data.data),
    staleTime: CACHE_TTL.notifications,
    // SSE updates the inbox; poll is a slow backup, paused when hidden/offline.
    // refetchInterval: () => pollingInterval(CACHE_TTL.notifications, 8, true), // FIX: Disabled polling to save server resources
    enabled: (options?.enabled ?? true) && isAuthenticated && (hasToken || !isOnline),
  });

  useEffect(() => {
    if (isBaseView && query.data?.items) {
      saveNotificationsItemsCache(query.data.items);
    }
  }, [isBaseView, query.data]);

  return query;
}



/** Paginated notification centre: fetches only the next page on demand. */
export function useInfiniteMyNotifications(
  params: Omit<NotificationsQuery, 'page' | 'limit'> & { limit?: number },
  options?: { enabled?: boolean },
) {
  const isAuthenticated = useAuthStore(selectIsAuthenticated);
  const hasToken = useAuthStore(selectHasAccessToken);
  const isOnline = useOnlineStatus();
  const queryClient = useQueryClient();
  const limit = params.limit ?? 20;
  const queryKey = ['notifications', 'me', 'infinite', { ...params, limit }] as const;
  const queryKeyJson = JSON.stringify(queryKey);
  const isBaseView = !params.unreadOnly && !params.type && !params.category;
  // Never seed an online query from the capped offline snapshot: doing so
  // could make a fresh cache look like the complete server-side list.
  const canSeedOfflineView = !isOnline && !params.type && !params.category;

  useEffect(() => {
    if (!canSeedOfflineView || queryClient.getQueryData(queryKey)) return;
    const cached = getNotificationsCache();
    if (!cached?.items.length) return;
    const items = params.unreadOnly ? cached.items.filter((item) => !item.readAt) : cached.items;
    const savedAt = Date.parse(cached.savedAt);
    queryClient.setQueryData(queryKey, {
      pages: [{ items, meta: offlineMeta(items.length) }],
      pageParams: [1],
    }, { updatedAt: Number.isFinite(savedAt) && savedAt > 0 ? savedAt : Date.now() });
  // queryKeyJson keeps the effect stable across equivalent parameter objects.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canSeedOfflineView, queryClient, queryKeyJson]);

  const query = useInfiniteQuery({
    queryKey,
    initialPageParam: 1,
    queryFn: ({ pageParam, signal }) => notificationsApi
      .getMine({ ...params, page: Number(pageParam), limit }, { signal })
      .then((response) => {
        const page = response.data.data;
        if (!page) throw new Error('Unexpected empty notifications response');
        return page;
      }),
    getNextPageParam: (lastPage) => lastPage.meta?.hasNextPage
      ? (lastPage.meta.page ?? 1) + 1
      : undefined,
    staleTime: CACHE_TTL.notifications,
    enabled: (options?.enabled ?? true) && isAuthenticated && (hasToken || !isOnline),
  });

  useEffect(() => {
    const firstPageItems = query.data?.pages[0]?.items;
    if (isBaseView && firstPageItems) saveNotificationsItemsCache(firstPageItems);
  }, [isBaseView, query.data?.pages]);

  return query;
}

/** GET /notifications/unread-count — powers NotificationBell's badge.
 * OFFLINE: تُبذَر من آخر عدد محفوظ محليًا بعد أول render، وتُحدَّث النسخة
 * المحلية كلما نجح طلب جديد. */
export function useUnreadNotificationCount() {
  const isAuthenticated = useAuthStore(selectIsAuthenticated);
  const isAuthResolving = useAuthStore(selectIsAuthResolving);
  const hasToken = useAuthStore(selectHasAccessToken);
  const isOnline = useOnlineStatus();
  const queryClient = useQueryClient();
  const queryKey = queryKeys.notifications.unreadCount();
  const queryKeyJson = JSON.stringify(queryKey);

  // Keep the first SSR/client render deterministic while retaining offline
  // badge availability as soon as hydration has completed.
  useEffect(() => {
    let stableKey: readonly unknown[];
    try { stableKey = JSON.parse(queryKeyJson) as readonly unknown[]; } catch { return; }
    if (queryClient.getQueryData(stableKey) !== undefined) return;
    const cached = getNotificationsCache();
    if (!cached || typeof cached.unreadCount !== 'number') return;
    const savedAt = Date.parse(cached.savedAt);
    queryClient.setQueryData(
      stableKey,
      cached.unreadCount,
      { updatedAt: Number.isFinite(savedAt) && savedAt > 0 ? savedAt : Date.now() },
    );
  }, [queryClient, queryKeyJson]);

  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => notificationsApi.getUnreadCount({ signal }).then((r) => r.data.data?.count ?? 0),
    staleTime: CACHE_TTL.notifications,
    // refetchInterval: () => pollingInterval(CACHE_TTL.notifications, 8, true), // FIX: Disabled polling to save server resources
    // HYDRATION-DEDUP: see useUnreadConversationCount for why.
    refetchOnMount: false,
    enabled: isAuthenticated && !isAuthResolving && (hasToken || !isOnline),
  });

  useEffect(() => {
    if (typeof query.data === 'number') {
      saveUnreadCountCache(query.data);
      // PWA icon badge — best-effort; no-op if Badging API missing
      void import('@/lib/appBadge')
        .then(({ setAppBadgeCount }) => {
          setAppBadgeCount(query.data as number);
        })
        .catch(() => { /* UNHANDLED-CATCH-FIX — badge is best-effort */ });
    }
  }, [query.data]);

  return query;
}

