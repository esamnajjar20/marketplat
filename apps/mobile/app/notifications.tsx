import type { ColorPalette } from '@/theme/tokens';
import { useAppTheme } from '@/theme/ThemeProvider';
import { AppIcon } from '@/components/Icons';
import { AppText as Text } from '@/components/ui/AppText';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { useCallback, useMemo, useRef, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { BrandRefreshControl } from '@/components/ui/BrandRefreshControl';
import { AppFlashList } from '@/components/ui/AppFlashList';
import { useFocusEffect } from 'expo-router';
import { pushOnce } from '@/lib/navigation';
import { ScreenFrame } from '@/components/ui/ScreenFrame';
import { useAuthActions, useAuthSession, useAuthStatus, useAuthUser } from '@/features/auth/AuthContext';
import {
  fetchNotificationsPage,
  markAllNotificationsRead,
  markNotificationRead,
  type AppNotification,
} from '@/features/messaging/messaging.api';
import { useUnreadCounts } from '@/features/messaging/useUnreadCounts';
import {
  AppHeader,
  Chip,
  EmptyState,
  ErrorState,
  LoadingState,
  SectionCard,
  SectionHeader,
} from '@/components/ui';
import { radius, sizes, spacing, typography, ux } from '@/theme/tokens';
import { formatNumber } from '@/lib/formatters';
import { NotificationRow } from '@/components/notifications/NotificationRow';
import { groupNotificationRows } from '@/components/notifications/notification-groups';
import { toAppHref } from '@/lib/typed-navigation';
import { usePaginatedList } from '@/hooks/usePaginatedList';
import { showToast } from '@/lib/toast';
import { COPY } from '@/lib/copy';
import { NOTIFICATION_CATEGORIES, NOTIFICATION_TYPE_META, resolveNotificationTarget } from '@marketplat/contracts';
import type { NotificationCategory, NotificationData, NotificationIconKey, NotificationType } from '@marketplat/contracts';
import { useNotificationLiveStream } from '@/features/notifications/useNotificationLiveStream';

const getConversationId = (data: unknown): string | undefined =>
  typeof data === 'object' && data !== null && 'conversationId' in data
    ? (data as { conversationId?: string }).conversationId
    : undefined;


function destination(item: AppNotification): string | null {
  const data = item.data && typeof item.data === 'object' && !Array.isArray(item.data)
    ? item.data as NotificationData
    : null;
  const target = resolveNotificationTarget(item.type, data);
  const id = target.id ? encodeURIComponent(target.id) : null;
  switch (target.kind) {
    case 'conversation': return id ? `/messages/${id}` : '/messages';
    case 'profile': return id ? `/profile/${id}` : '/profile';
    case 'following_feed': return '/following-feed';
    case 'ad': return id ? `/ads/${id}` : '/favorites';
    case 'product': return id ? `/products/${id}` : '/products';
    case 'service': return id ? `/services/${id}` : '/services';
    case 'store': return id ? `/stores/${id}` : '/stores';
    case 'saved_searches': return '/saved-searches';
    case 'store_members': return '/store-team';
    case 'request': return id ? `/requests/${id}` : '/requests';
    case 'service_request': return id ? `/service-requests/${id}` : '/notifications';
    case 'appointments': return '/appointments';
    case 'order': return id ? `/orders/${id}` : '/orders';
    case 'orders': return '/orders';
    case 'sale': return id ? `/sales/${id}` : '/my-sales';
    case 'installments': return '/installments';
    case 'debts': return '/debts';
    case 'sales': return '/my-sales';
    case 'store_promotions': return '/store-promotions';
    case 'dashboard': return '/my-ads';
    case 'store_analytics': return '/my-store-analytics';
    case 'service_analytics': return '/service-provider-analytics';
    case 'reports': return '/my-reports';
    case 'home': return '/';
    case 'favorites': return '/favorites';
    case 'notifications': {
      const legacyUrl = data?.url;
      return typeof legacyUrl === 'string' && legacyUrl.startsWith('/messages/') && !legacyUrl.startsWith('//')
        ? legacyUrl
        : '/notifications';
    }
    default: return '/notifications';
  }
}

const NOTIFICATION_GLYPH: Record<NotificationIconKey, Parameters<typeof AppIcon>[0]['name']> = {
  message: 'messages', user: 'user', following: 'following', tag: 'tag', megaphone: 'megaphone',
  chart: 'chart', search: 'search', store: 'store', package: 'package', clipboard: 'clipboard',
  service: 'service', calendar: 'calendar', shield: 'shield', wallet: 'wallet',
};

function notificationIsRead(item: AppNotification): boolean { return Boolean(item.readAt || item.isRead); }

function NotificationSeparator() {
  return <View style={separatorStyle} />;
}

const separatorStyle = { height: spacing.sm };
const getNotificationType = (item: AppNotification) => Object.prototype.hasOwnProperty.call(NOTIFICATION_TYPE_META, item.type)
  ? NOTIFICATION_TYPE_META[item.type as NotificationType] : undefined;

export default function NotificationsScreen() {
  const { colors } = useAppTheme();
  const styles = useMemo(() => createThemeStyles(colors), [colors]);

  const { user } = useAuthUser();
  const { csrfToken } = useAuthSession();
  const { isRestoring } = useAuthStatus();
  const { getAccessToken } = useAuthActions();
  const { counts, refresh: refreshUnreadCounts, adjustNotificationCount } = useUnreadCounts();
  const token = getAccessToken();
  const [activeCategory, setActiveCategory] = useState<'all' | NotificationCategory>('all');
  const list = usePaginatedList<AppNotification>({
    key: `notifications:${user?.id ?? 'guest'}:${activeCategory}`,
    pageSize: 50,
    enabled: Boolean(user && token && !isRestoring),
    fetchPage: async (page, signal) => {
      const currentToken = getAccessToken();
      if (!currentToken) throw new Error('سجّل الدخول لعرض إشعاراتك.');
      const result = await fetchNotificationsPage(currentToken, page, 50, false, signal, user?.id, activeCategory);
      return { items: result.items, meta: { page: result.page, totalPages: result.totalPages, total: result.total } };
    },
    getItemKey: (item) => item.id,
  });
  const [busy, setBusy] = useState(false);
  const hasFocusedRef = useRef(false);
  // Ids whose read PATCH is already in flight: two taps in the same frame both see the stale unread row.
  const markingRef = useRef<Set<string>>(new Set());
  const refreshListRef = useRef(list.refresh);
  const refreshCountsRef = useRef(refreshUnreadCounts);
  refreshListRef.current = list.refresh;
  refreshCountsRef.current = refreshUnreadCounts;

  useNotificationLiveStream({
    userId: user?.id,
    getToken: getAccessToken,
    refreshList: () => refreshListRef.current(),
    refreshUnreadCounts: () => refreshCountsRef.current(),
  });

  useFocusEffect(
    useCallback(() => {
      if (hasFocusedRef.current) void refreshListRef.current();
      hasFocusedRef.current = true;
    }, []),
  );

  const markAll = async () => {
    const token = getAccessToken();
    if (!token || busy) return;
    setBusy(true);
    try {
      await markAllNotificationsRead(token, csrfToken, user?.id);
      list.updateItems((current) => current.map((item) => ({ ...item, isRead: true, readAt: item.readAt || new Date().toISOString() })));
      adjustNotificationCount(-counts.notifications);
    } catch (e) {
      showToast('تعذر تحديث الإشعارات', e instanceof Error ? e.message : COPY.tryAgain, 'error');
    } finally {
      setBusy(false);
    }
  };

  const open = (item: AppNotification) => {
    const token = getAccessToken();
    const target = destination(item);
    if (!target) return;
    const unread = !notificationIsRead(item);
    const opensConversation = item.type === 'NEW_MESSAGE' && Boolean(getConversationId(item.data));
    if (unread && !opensConversation && token && !markingRef.current.has(item.id)) {
      markingRef.current.add(item.id);
      const readAt = new Date().toISOString();
      list.updateItems((current) => current.map((entry) => entry.id === item.id ? { ...entry, isRead: true, readAt } : entry));
      adjustNotificationCount(-1);
      // Navigation must not wait for a weak mobile connection.
      void markNotificationRead(item.id, token, csrfToken, user?.id).catch(() => {
        markingRef.current.delete(item.id);
        list.updateItems((current) => current.map((entry) => entry.id === item.id ? { ...entry, isRead: false, readAt: null } : entry));
        adjustNotificationCount(1);
      });
    }
    // Opening a thread fetches its newest message page; the backend marks all
    // NEW_MESSAGE notifications for that conversation read in one updateMany.
    // Avoid a duplicate per-row PATCH and its extra cache/SSE invalidation.
    // A target of this same screen would stack a duplicate notifications screen (badge reset to 0, extra back step).
    if (target !== '/notifications') pushOnce(toAppHref(target));
  };

  // دوال ثابتة: الصف memo و`open` يقرأ آخر نسخة عبر ref.
  const openRef = useRef(open);
  openRef.current = open;
  const onOpen = useCallback((item: AppNotification) => { void openRef.current(item); }, []);
  const timeline = useMemo(() => groupNotificationRows(list.items), [list.items]);
  const categoryLabel = NOTIFICATION_CATEGORIES.find(({ id }) => id === activeCategory)?.label;
  const renderItem = useCallback(({ item: { item, group } }: { item: typeof timeline[number] }) => {
    const type = getNotificationType(item);
    return <NotificationRow item={item} group={group} read={notificationIsRead(item)}
      icon={type ? NOTIFICATION_GLYPH[type.icon] : 'notification'} category={type?.category} typeLabel={type?.label} onOpen={onOpen} />;
  }, [onOpen]);
  const keyExtractor = useCallback(({ item }: typeof timeline[number]) => item.id, []);

  return (
    <ScreenFrame>
      <AppHeader title="الإشعارات" />
      {isRestoring ? <LoadingState message="جارٍ استعادة الجلسة…" /> : !user ? (
        <View style={styles.state}>
          <EmptyState icon="notification" title="إشعارات حسابك" description="سجّل الدخول لمتابعة رسائلك وطلباتك وتنبيهات السوق."
            actionLabel="تسجيل الدخول" onAction={() => pushOnce('/login')} />
        </View>
      ) : (
        <View style={styles.screen}>
          <View style={styles.summaryWrap}>
            <SectionCard style={styles.summary}>
              <View style={styles.summaryCopy}>
                <SectionHeader title="التحديثات" subtitle={counts.notifications > 0 ? `${formatNumber(counts.notifications)} غير مقروء` : 'رسائلك وطلباتك وتنبيهات السوق'} />
              </View>
              <Pressable accessibilityRole="button" accessibilityLabel="تحديد جميع الإشعارات كمقروءة"
                accessibilityHint="ينطبق على كل الفئات" disabled={busy || !token} accessibilityState={{ disabled: busy || !token, busy }}
                onPress={() => void markAll()} style={({ pressed }) => [styles.markAll, pressed && styles.pressed, (busy || !token) && styles.disabled]}>
                <AppIcon name="checkDouble" size={18} color={colors.brandOnSoft} />
                <Text strong size={13} style={styles.actionText}>{busy ? 'جارٍ التحديد…' : 'قراءة كل الفئات'}</Text>
              </Pressable>
            </SectionCard>
          </View>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.filters} contentContainerStyle={styles.filterContent}>
            {NOTIFICATION_CATEGORIES.map(({ id, label }) => (
              <Chip key={id} label={label} selected={activeCategory === id} onPress={() => setActiveCategory(id)} />
            ))}
          </ScrollView>
          {list.loading ? <LoadingState message="جارٍ تحميل الإشعارات…" /> : list.error && list.items.length === 0 ? (
            <View style={styles.state}>
              <ErrorState title="تعذر تحميل الإشعارات" description={list.error} onAction={() => void list.retry()} />
            </View>
          ) : (
            <AppFlashList data={timeline} keyExtractor={keyExtractor} renderItem={renderItem} style={styles.screen}
              contentContainerStyle={styles.list} ItemSeparatorComponent={NotificationSeparator}
              refreshControl={<BrandRefreshControl refreshing={list.refreshing} onRefresh={() => void list.refresh()} />}
              ListHeaderComponent={list.error ? <View style={styles.error}><ErrorState title="تعذر تحديث الإشعارات" description={list.error} onAction={() => void list.retry()} /></View> : undefined}
              ListFooterComponent={list.items.length > 0 ? (
                <View style={styles.footer}>
                  {list.loadMoreError ? <ErrorState title="تعذر تحميل الإشعارات الأقدم" description={list.loadMoreError} onAction={() => void list.retry()} /> : null}
                  {list.hasNextPage && !list.loadMoreError ? (
                    <Pressable accessibilityRole="button" disabled={list.loadingMore} accessibilityState={{ busy: list.loadingMore }}
                      onPress={() => void list.loadMore()} style={styles.loadMore}>
                      <Text style={styles.link}>{list.loadingMore ? 'جارٍ تحميل المزيد…' : 'تحميل إشعارات أقدم'}</Text>
                    </Pressable>
                  ) : null}
                </View>
              ) : undefined}
              ListEmptyComponent={activeCategory === 'all' ? (
                <EmptyState icon="notification" title="لا توجد إشعارات بعد" description="ستظهر هنا تحديثات حسابك ونشاطك في سوق غزة." />
              ) : (
                <EmptyState icon="notification" title="لا توجد إشعارات في هذه الفئة" description={categoryLabel} />
              )}
            />
          )}
        </View>
      )}
    </ScreenFrame>
  );
}

const createThemeStyles = (colors: ColorPalette) => StyleSheet.create({
  screen: { flex: 1 },
  summaryWrap: { paddingHorizontal: spacing.lg, paddingTop: spacing.md },
  summary: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: spacing.sm, padding: spacing.md },
  summaryCopy: { flexGrow: 1, flexBasis: 130, minWidth: 0 },
  markAll: {
    minHeight: sizes.touchTarget, flexDirection: 'row', alignItems: 'center', gap: spacing.xs,
    paddingHorizontal: spacing.sm, paddingVertical: spacing.xs, borderRadius: radius.control, backgroundColor: colors.brandSoft,
  },
  actionText: { color: colors.brandOnSoft },
  pressed: { opacity: ux.pressedOpacity },
  disabled: { opacity: ux.disabledOpacity },
  filters: { flexGrow: 0, flexShrink: 0 },
  filterContent: { paddingHorizontal: spacing.lg, paddingVertical: spacing.sm, gap: spacing.xs, alignItems: 'center' },
  state: { padding: spacing.lg },
  error: { marginBottom: spacing.md },
  list: { paddingHorizontal: spacing.lg, paddingBottom: spacing.xl },
  footer: { marginTop: spacing.md },
  loadMore: { minHeight: sizes.touchTargetLg, alignItems: 'center', justifyContent: 'center' },
  link: { color: colors.brand, ...typography.captionStrong },
});
