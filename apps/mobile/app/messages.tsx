import type { ColorPalette } from '@/theme/tokens';
import { useAppTheme } from '@/theme/ThemeProvider';
import { AppText as Text } from '@/components/ui/AppText';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { BrandRefreshControl } from '@/components/ui/BrandRefreshControl';
import { AppFlashList } from '@/components/ui/AppFlashList';
import { useFocusEffect } from 'expo-router';
import { pushOnce } from '@/lib/navigation';
import { ScreenFrame } from '@/components/ui/ScreenFrame';
import { useAuthActions, useAuthSession, useAuthUser } from '@/features/auth/AuthContext';
import { fetchConversationsPage, fetchUsersPresence, setConversationFlags, type ConversationItem, type UserPresence } from '@/features/messaging/messaging.api';
import { useUnreadCounts } from '@/features/messaging/useUnreadCounts';
import { useChatInboxLiveStream } from '@/features/messaging/useChatInboxLiveStream';
import type { ChatLiveEvent } from '@/features/messaging/chat-live-stream';
import { AppHeader, Chip, EmptyState, ErrorState, PrimaryButton, SearchBar, SkeletonList } from '@/components/ui';
import { spacing, typography, insets } from '@/theme/tokens';
import ConversationListItem from '@/features/messaging/ConversationListItem';

type Filter = 'all' | 'unread' | 'archived';
type SourceFilter = 'all' | 'users' | 'stores';
export default function MessagesScreen() {
  const { colors } = useAppTheme();
  const styles = useMemo(() => createThemeStyles(colors), [colors]);

  const { user } = useAuthUser();
  const { accessToken, csrfToken } = useAuthSession();
  const { getAccessToken } = useAuthActions();
  const { counts, refresh, adjustMessageCount } = useUnreadCounts();
  const [items, setItems] = useState<ConversationItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>('all');
  const [busyFlagId, setBusyFlagId] = useState<string | null>(null);
  const [presenceById, setPresenceById] = useState<Record<string, UserPresence>>({});
  const pageRef = useRef(1);
  const moreRequest = useRef(false);
  const moreRequestId = useRef(0);
  const requestId = useRef(0);
  const accessTokenRef = useRef(accessToken);
  const load = useCallback(async (refresh = false) => {
    const currentRequestId = ++requestId.current;
    const token = getAccessToken();
    if (!token) { setItems([]); setHasMore(false); pageRef.current = 1; moreRequestId.current += 1; moreRequest.current = false; setLoadingMore(false); setLoading(false); setRefreshing(false); setError('سجّل الدخول لعرض محادثاتك.'); return; }
    if (refresh) setRefreshing(true); else setLoading(true);
    setError(null); setHasMore(false); setLoadMoreError(null); pageRef.current = 1; moreRequestId.current += 1; moreRequest.current = false; setLoadingMore(false);
    if (debouncedSearch.length > 0 && debouncedSearch.length < 3) {
      if (currentRequestId === requestId.current) {
        setItems([]);
        setLoading(false);
        setRefreshing(false);
      }
      return;
    }
    try {
      const result = await fetchConversationsPage(token, 1, {
        ...(filter === 'archived' ? { archivedOnly: true } : {}),
        ...(filter === 'unread' ? { unreadOnly: true } : {}),
        ...(sourceFilter !== 'all' ? { source: sourceFilter } : {}),
        ...(debouncedSearch.length >= 3 ? { q: debouncedSearch } : {}),
      });
      if (currentRequestId === requestId.current) { setItems(result.items); setHasMore(result.hasMore); pageRef.current = result.page; }
    } catch (e) { if (currentRequestId === requestId.current) setError(e instanceof Error ? e.message : 'تعذر تحميل المحادثات.'); }
    finally { if (currentRequestId === requestId.current) { setLoading(false); setRefreshing(false); } }
  }, [getAccessToken, filter, sourceFilter, debouncedSearch]);
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);
  useFocusEffect(useCallback(() => { void load(); return () => { requestId.current += 1; moreRequestId.current += 1; moreRequest.current = false; }; }, [load]));
  const handleInboxEvent = useCallback((event: ChatLiveEvent): boolean => {
    if (event.type === 'resync') return true;

    if (event.type === 'message:new') {
      const current = items.find(item => item.id === event.conversationId);
      if (!current) {
        // Do not fetch for unrelated events while the archive is open, or
        // for a locally excluded self-message in the unread-only view.
        if (filter === 'archived') return false;
        if (filter === 'unread' && event.message.senderId === user?.id) return false;
        // Search/source filters can match participant or listing context that the
        // event does not carry, so always reconcile with the server.
        return true;
      }

      if (current.lastMessage?.id === event.message.id) return false;
      const currentLastTime = Date.parse(current.lastMessage?.createdAt ?? current.updatedAt ?? '');
      const incomingTime = Date.parse(event.message.createdAt);
      if (Number.isFinite(currentLastTime) && Number.isFinite(incomingTime) && incomingTime <= currentLastTime) return false;

      const isUnread = event.message.senderId !== user?.id && !event.message.readAt && !event.message.deletedAt;
      const wasUnread = (current.unreadCount ?? 0) > 0;
      setItems(previous => previous
        .map(item => item.id === event.conversationId
          ? {
              ...item,
              lastMessage: event.message,
              updatedAt: event.message.createdAt,
              unreadCount: (item.unreadCount ?? 0) + (isUnread ? 1 : 0),
            }
          : item)
        .sort((a, b) => Number(Boolean(b.mySettings?.pinnedAt)) - Number(Boolean(a.mySettings?.pinnedAt)) ||
          new Date(b.updatedAt || b.lastMessage?.createdAt || 0).getTime() - new Date(a.updatedAt || a.lastMessage?.createdAt || 0).getTime()));
      if (isUnread && !wasUnread) adjustMessageCount(1);
      return false;
    }

    if (event.type === 'message:read') {
      if (event.readerId !== user?.id) return false;
      const current = items.find(item => item.id === event.conversationId);
      if (!current || !(current.unreadCount ?? 0)) return false;
      const nextUnread = Math.max(0, (current.unreadCount ?? 0) - event.messageIds.length);
      setItems(previous => previous.map(item => item.id === event.conversationId
        ? { ...item, unreadCount: nextUnread }
        : item));
      if (nextUnread === 0) adjustMessageCount(-1);
      return false;
    }

    if (event.type === 'message:deleted') {
      const current = items.find(item => item.id === event.conversationId);
      // If the preview was deleted, the previous surviving message must become
      // the preview. Reconcile this uncommon event instead of showing a stale
      // deleted-message placeholder as the conversation's newest activity.
      return Boolean(current && current.lastMessage?.id === event.messageId);
    }

    if (event.type === 'conversation:updated') {
      if (event.action === 'deleted') {
        setItems(previous => previous.filter(item => item.id !== event.conversationId));
        return false;
      }
      return true;
    }

    return false;
  }, [items, filter, user?.id, adjustMessageCount]);
  useChatInboxLiveStream({
    userId: user?.id,
    getToken: getAccessToken,
    refreshInbox: () => load(true),
    refreshUnreadCounts: refresh,
    onEvent: handleInboxEvent,
  });
  const loadMore = useCallback(async () => {
    const token = getAccessToken();
    if (!token || !hasMore || loadingMore || moreRequest.current) return;
    const parentRequestId = requestId.current; const requestedPage = pageRef.current + 1; const currentMoreRequestId = ++moreRequestId.current; moreRequest.current = true; setLoadingMore(true); setLoadMoreError(null);
    try { const result = await fetchConversationsPage(token, requestedPage, { ...(filter === 'archived' ? { archivedOnly: true } : {}), ...(filter === 'unread' ? { unreadOnly: true } : {}), ...(sourceFilter !== 'all' ? { source: sourceFilter } : {}), ...(debouncedSearch.length >= 3 ? { q: debouncedSearch } : {}) }); if (parentRequestId !== requestId.current) return; setItems(current => { const byId = new Map(current.map(item => [item.id, item])); for (const item of result.items) { const old = byId.get(item.id); byId.set(item.id, old ? { ...old, ...item } : item); } return [...byId.values()]; }); pageRef.current = result.page; setHasMore(result.hasMore); }
    catch (e) { if (parentRequestId === requestId.current) setLoadMoreError(e instanceof Error ? e.message : 'تعذر تحميل المزيد من المحادثات.'); }
    finally { if (currentMoreRequestId === moreRequestId.current) { moreRequest.current = false; if (parentRequestId === requestId.current) setLoadingMore(false); } }
  }, [getAccessToken, hasMore, loadingMore, filter, sourceFilter, debouncedSearch]);
  useEffect(() => { accessTokenRef.current = accessToken; }, [accessToken]);

  const visibleItems = useMemo(() => {
    if (debouncedSearch.length > 0 && debouncedSearch.length < 3) return [];
    return [...items].sort((a,b) => Number(Boolean(b.mySettings?.pinnedAt)) - Number(Boolean(a.mySettings?.pinnedAt)) || new Date(b.updatedAt || b.lastMessage?.createdAt || 0).getTime() - new Date(a.updatedAt || a.lastMessage?.createdAt || 0).getTime());
  }, [items, debouncedSearch]);

  // Presence is fetched in one bounded request for the visible conversation page.
  // The backend caps this endpoint at 50 ids, so older pages are not eagerly queried.
  const presenceIds = useMemo(() => Array.from(new Set(items
    .map(item => item.buyerId === user?.id ? item.sellerId : item.buyerId)
    .filter(id => Boolean(id && id !== user?.id)))).sort().slice(0, 50), [items, user?.id]);
  const presenceIdsKey = presenceIds.join(',');
  useEffect(() => {
    const token = getAccessToken();
    if (!token || !presenceIdsKey || (debouncedSearch.length > 0 && debouncedSearch.length < 3)) {
      setPresenceById({});
      return;
    }
    const controller = new AbortController();
    void fetchUsersPresence(token, presenceIdsKey.split(',').filter(Boolean), controller.signal)
      .then(result => { if (!controller.signal.aborted) setPresenceById(result); })
      .catch(() => { if (!controller.signal.aborted) setPresenceById({}); });
    return () => controller.abort();
  }, [getAccessToken, presenceIdsKey, debouncedSearch.length]);
  const changeFlag = useCallback(async (item: ConversationItem, flags: { pinned?: boolean; archived?: boolean; mutedUntil?: string | null }) => {
    const tokenSnapshot = getAccessToken();
    if (!tokenSnapshot || busyFlagId) return;
    setBusyFlagId(item.id);
    setError(null);
    try {
      await setConversationFlags(item.id, flags, tokenSnapshot, csrfToken);
      // Abort state update if the session changed while the request was in-flight.
      // The ref reflects the latest session; don't apply stale request results after a session change.
      if (accessTokenRef.current !== tokenSnapshot) return;
      // الأرشفة/إلغاؤها تنقل المحادثة بين العرضين: أزلها من القائمة الحالية بدل تركها ظاهرة.
      if (flags.archived !== undefined && (filter === 'archived') === !flags.archived) {
        setItems(current => current.filter(row => row.id !== item.id));
        return;
      }
      setItems(current => current.map(row => row.id !== item.id ? row : { ...row, mySettings: { ...(row.mySettings || {}), ...(flags.pinned !== undefined ? { pinnedAt: flags.pinned ? new Date().toISOString() : null } : {}), ...(flags.archived !== undefined ? { archivedAt: flags.archived ? new Date().toISOString() : null } : {}), ...(flags.mutedUntil !== undefined ? { mutedUntil: flags.mutedUntil } : {}) } }));
    } catch (e) { setError(e instanceof Error ? e.message : 'تعذر تحديث إعدادات المحادثة.'); }
    finally { setBusyFlagId(null); }
  }, [getAccessToken, csrfToken, busyFlagId, filter]);

  const openConversation = useCallback((conversationId: string) => {
    pushOnce({ pathname: '/messages/[id]', params: { id: conversationId } });
  }, []);
  // دوال ثابتة الهوية حتى لا ينكسر memo في ConversationListItem عند كل render.
  const changeFlagRef = useRef(changeFlag);
  changeFlagRef.current = changeFlag;
  const onTogglePin = useCallback((row: ConversationItem) => {
    void changeFlagRef.current(row, { pinned: !row.mySettings?.pinnedAt });
  }, []);
  const onToggleArchive = useCallback((row: ConversationItem) => {
    void changeFlagRef.current(row, { archived: !row.mySettings?.archivedAt });
  }, []);
  const onToggleMute = useCallback((row: ConversationItem) => {
    const muted = Boolean(row.mySettings?.mutedUntil && Date.parse(row.mySettings.mutedUntil) > Date.now());
    void changeFlagRef.current(row, { mutedUntil: muted ? null : new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString() });
  }, []);
  const renderConversation = useCallback(({ item }: { item: ConversationItem }) => (
    <ConversationListItem
      item={item}
      currentUserId={user?.id}
      isOnline={Boolean(presenceById[item.buyerId === user?.id ? item.sellerId : item.buyerId]?.online)}
      onPress={openConversation}
      busy={busyFlagId === item.id}
      onTogglePin={onTogglePin}
      onToggleArchive={onToggleArchive}
      onToggleMute={onToggleMute}
    />
  ), [openConversation, user?.id, presenceById, busyFlagId, onTogglePin, onToggleArchive, onToggleMute]);
  const keyExtractor = useCallback((item: ConversationItem) => item.id, []);
  const onRefresh = useCallback(() => { void load(true); }, [load]);
  const listHeader = useMemo(() => (
    <View style={styles.headerContent}>
      <SearchBar
        value={search}
        onChangeText={setSearch}
        onSubmit={() => setDebouncedSearch(search.trim())}
        placeholder="ابحث عن شخص أو رسالة…"
        accessibilityLabel="البحث في المحادثات"
      />
      <View style={styles.filters}>
        {([
          ['all', 'الكل'],
          ['unread', 'غير مقروءة'],
          ['archived', 'الأرشيف'],
        ] as const).map(([value, label]) => (
          <Chip
            key={value}
            label={label}
            selected={filter === value}
            onPress={() => setFilter(value)}
          />
        ))}
      </View>
      <View style={styles.filters}>
        {([
          ['all', 'كل المصادر'],
          ['users', 'أشخاص'],
          ['stores', 'متاجر'],
        ] as const).map(([value, label]) => (
          <Chip
            key={value}
            label={label}
            selected={sourceFilter === value}
            onPress={() => setSourceFilter(value)}
          />
        ))}
      </View>
      {error ? <Text style={styles.moreError}>{error}</Text> : null}
    </View>
  ), [error, filter, search, sourceFilter, styles.filters, styles.headerContent, styles.moreError]);
  const listFooter = useMemo(() => (
    <View style={styles.footer}>
      {hasMore ? (
        <PrimaryButton
          label={loadingMore ? 'جاري التحميل…' : 'تحميل المزيد'}
          variant="secondary"
          busy={loadingMore}
          onPress={() => { void loadMore(); }}
        />
      ) : null}
      {loadingMore ? <Text style={styles.footerStatus} accessibilityLiveRegion="polite">جارٍ تحميل المحادثات…</Text> : null}
      {loadMoreError ? <Text style={styles.moreError}>{loadMoreError}</Text> : null}
    </View>
  ), [hasMore, loadMore, loadMoreError, loadingMore, styles.footer, styles.footerStatus, styles.moreError]);
  const listEmpty = useMemo(() => (
    debouncedSearch.length > 0 && debouncedSearch.length < 3
      ? <EmptyState title="اكتب ثلاثة أحرف على الأقل" description="يبدأ البحث من ثلاثة أحرف لتقليل الاستعلامات الواسعة." />
      : <EmptyState title="لا توجد محادثات" description="ابدأ مراسلة بائع من صفحة الإعلان أو المنتج." />
  ), [debouncedSearch]);

  return (
    <ScreenFrame>
      <AppHeader
        title={counts.messages > 0
          ? `المحادثات (${counts.messages > 99 ? '99+' : counts.messages})`
          : 'المحادثات'}
        right={
          <Pressable accessibilityRole="button" onPress={() => pushOnce('/notifications')} hitSlop={8}>
            <Text style={styles.link}>
              الإشعارات
              {counts.notifications > 0
                ? ` (${counts.notifications > 99 ? '99+' : counts.notifications})`
                : ''}
            </Text>
          </Pressable>
        }
      />

      {!user ? (
        <EmptyState
          title="سجّل الدخول أولًا"
          actionLabel="تسجيل الدخول"
          onAction={() => pushOnce('/login')}
        />
      ) : loading && items.length === 0 ? (
        <SkeletonList count={5} />
      ) : error && !items.length ? (
        <ErrorState title="تعذر تحميل المحادثات" description={error} onAction={() => void load()} />
      ) : (
        <AppFlashList
          data={visibleItems}
          renderItem={renderConversation}
          keyExtractor={keyExtractor}
          ListHeaderComponent={listHeader}
          ListEmptyComponent={listEmpty}
          ListFooterComponent={listFooter}
          contentContainerStyle={styles.content}
          ItemSeparatorComponent={ConversationSeparator}
          keyboardShouldPersistTaps="handled"
          refreshControl={
            <BrandRefreshControl refreshing={refreshing} onRefresh={onRefresh} />
          }
          // بعد فشل التحميل لا نعيد المحاولة تلقائيًا (حلقة طلبات)؛ زر «تحميل المزيد» يعيدها يدويًا.
          onEndReached={() => { if (hasMore && !loadingMore && !loadMoreError) void loadMore(); }}
          onEndReachedThreshold={0.35}
          accessibilityLabel="قائمة المحادثات"
        />
      )}
    </ScreenFrame>
  );
}

function ConversationSeparator() {
  const { colors } = useAppTheme();
  const styles = useMemo(() => createThemeStyles(colors), [colors]);

  return <View style={styles.separator} />;
}

const createThemeStyles = (colors: ColorPalette) => StyleSheet.create({
  link: { color: colors.brand, ...typography.captionStrong },
  // FlashList: padding فقط (لا flexGrow ولا gap).
  content: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
    paddingBottom: insets.listBottom,
  },
  headerContent: {
    gap: spacing.md,
    paddingBottom: spacing.md,
  },
  filters: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  separator: { height: spacing.sm },
  footer: {
    gap: spacing.sm,
    paddingTop: spacing.md,
    paddingBottom: spacing.sm,
  },
  footerStatus: {
    ...typography.caption,
    color: colors.muted,
    textAlign: 'center',
  },
  moreError: {
    ...typography.caption,
    color: colors.danger,
    textAlign: 'right',
  },
});
