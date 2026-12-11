'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import IntentPrefetchLink from '@/components/navigation/IntentPrefetchLink';
import {
  Bell,
  CheckCheck,
  Settings,
  RefreshCw,
  WifiOff,
  Smartphone,
} from 'lucide-react';
import { useInfiniteMyNotifications, useUnreadNotificationCount } from '@/hooks/queries/useNotifications';
import {
  useMarkNotificationRead,
  useMarkAllNotificationsRead,
  useDeleteNotification,
  useMarkNotificationUnread,
} from '@/hooks/mutations/useNotificationMutations';
import { EmptyState } from '@/components/shared/feedback/EmptyState';
import { Button } from '@/components/shared/ui/Button';
import { FilterChipGroup } from '@/components/shared/filters/FilterChipGroup';
import {
  NOTIFICATION_CATEGORIES,
  groupNotificationsByDay,
  type NotificationCategoryId,
} from '@/lib/notificationMeta';
import { ROUTES } from '@/lib/constants';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import type { Notification } from '@/types/notification.types';
import { onPwaUpdateAvailable } from '@/components/pwa/UpdatePrompt';
import {
  getBrowserNotificationPermission,
  isPushSupported,
} from '@/lib/pwa';

import { Spinner } from '@/components/ui/spinner';
import { DeleteReadNotificationsAction } from '@/components/notifications/DeleteReadNotificationsAction';
import { VirtualNotificationList } from '@/components/notifications/VirtualNotificationList';
import { formatDateTimeMedium } from '@/lib/formatters';
const PAGE_SIZE = 20;
const NotificationRow = dynamic(
  () => import('@/components/notifications/NotificationRow').then((m) => m.NotificationRow),
  {
    loading: () => <div className="h-28 loading-pulse bg-muted/30" aria-hidden />,
  },
);

type ReadTab = 'all' | 'unread';

export function NotificationsPage() {
  const [readTab, setReadTab] = useState<ReadTab>('all');
  const [category, setCategory] = useState<NotificationCategoryId>('all');
  const [pwaReg, setPwaReg] = useState<ServiceWorkerRegistration | null>(null);
  // PHASE-A: device push permission for empty-state CTA + status chip
  const [pushPerm, setPushPerm] = useState<'granted' | 'denied' | 'default' | 'unsupported'>('default');
  const [pendingReadId, setPendingReadId] = useState<string | null>(null);
  const [pendingUnreadId, setPendingUnreadId] = useState<string | null>(null);
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const online = useOnlineStatus();

  useEffect(() => {
    return onPwaUpdateAvailable(setPwaReg);
  }, []);

  useEffect(() => {
    if (!isPushSupported()) {
      setPushPerm('unsupported');
      return;
    }
    setPushPerm(getBrowserNotificationPermission());
  }, []);

  // A failed or still-loading count fetch must not read as "كل شيء مقروء" —
  // same misleading-zero problem DashboardStats documents for its unread tile.
  // Show '—' instead: on error, and while the count is in flight, the chip is
  // the page's only count indicator, so a premature "all read" is a false claim.
  const { data: unreadCountData, isError: unreadCountError, isPending: unreadCountPending } = useUnreadNotificationCount();
  const unreadCount = unreadCountData ?? 0;

  // The first page can be seeded from the offline snapshot. Online unread pages
  // are fetched from the server, so older unread rows remain reachable.
  const queryParams = useMemo(
    () => ({
      limit: PAGE_SIZE,
      ...(readTab === 'unread' ? { unreadOnly: true } : {}),
      ...(category !== 'all' ? { category } : {}),
    }),
    [category, readTab],
  );

  const { data, isLoading, isFetchingNextPage, isError, refetch, dataUpdatedAt, hasNextPage, fetchNextPage } =
    useInfiniteMyNotifications(queryParams);
  const markRead = useMarkNotificationRead();
  const markUnread = useMarkNotificationUnread();
  const markAllRead = useMarkAllNotificationsRead();
  const deleteOne = useDeleteNotification();

  const items = useMemo(() => {
    const seen = new Set<string>();
    return (data?.pages ?? []).flatMap((page) => page.items).filter((item) => {
      if (seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    });
  }, [data?.pages]);
  const filteredByRead = useMemo(
    () => readTab === 'unread' ? items.filter((n) => !n.readAt) : items,
    [items, readTab],
  );
  // Keep each durable notification as its own actionable row. Collapsing
  // same-title rows into a synthetic item hid sibling IDs, leaving some rows
  // impossible to mark read or delete from the UI.
  const groups = useMemo(() => groupNotificationsByDay(filteredByRead), [filteredByRead]);
  const hasMore = Boolean(hasNextPage);
  const loadingMore = isFetchingNextPage;
  // VISUAL-BATCH5-02: a hung notifications request (saturation episodes)
  // left the skeletons up indefinitely — isError never fires without a
  // response. Same 15s slow-connection pattern as VISUAL-BATCH2-06 on
  // /orders and /search: inline notice + retry under the skeletons.
  const [slowLoad, setSlowLoad] = useState(false);
  useEffect(() => {
    if (!isLoading) {
      setSlowLoad(false);
      return;
    }
    const t = setTimeout(() => setSlowLoad(true), 15_000);
    return () => clearTimeout(t);
  }, [isLoading]);

  const showHardError = isError && items.length === 0;
  const showRefreshError = isError && items.length > 0;
  const showStaleNotice = !online && (items.length > 0 || unreadCount > 0);

  const onRowClick = useCallback((n: Notification) => {
    if (!n.readAt) {
      setPendingReadId(n.id);
      markRead.mutate(n.id, { onSettled: () => setPendingReadId(null) });
    }
  }, [markRead.mutate]);
  const onMarkRead = useCallback((id: string) => {
    setPendingReadId(id);
    markRead.mutate(id, { onSettled: () => setPendingReadId(null) });
  }, [markRead.mutate]);
  const onMarkUnread = useCallback((id: string) => {
    setPendingUnreadId(id);
    markUnread.mutate(id, { onSettled: () => setPendingUnreadId(null) });
  }, [markUnread.mutate]);
  const onDelete = useCallback((id: string) => {
    setPendingDeleteId(id);
    deleteOne.mutate(id, { onSettled: () => setPendingDeleteId(null) });
  }, [deleteOne.mutate]);

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <div className="rounded-[var(--radius-card)] border bg-card p-4 shadow-xs sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary/10 text-primary">
                <Bell className="h-4 w-4" aria-hidden />
              </div>
              <div>
                <h2 className="text-base font-semibold sm:text-lg">آخر التنبيهات</h2>
                <p className="mt-0.5 text-xs text-muted-foreground sm:text-sm">
                  التحديثات والطلبات والرسائل التي تحتاج انتباهك.
                </p>
              </div>
            </div>
          </div>
          <div className="shrink-0 rounded-full border border-border bg-muted/60 px-3 py-1.5 text-xs font-medium text-muted-foreground">
            {unreadCountError || unreadCountPending ? '—' : unreadCount > 0 ? `${unreadCount} غير مقروء` : 'كل شيء مقروء'}
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-end gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {unreadCount > 0 && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              loading={markAllRead.isPending}
              onClick={() => markAllRead.mutate()}
              className="min-h-11 gap-1.5"
            >
              <CheckCheck className="h-3.5 w-3.5" />
              تعليم الكل كمقروء
            </Button>
          )}
          <DeleteReadNotificationsAction />
          <Button asChild variant="ghost" size="sm" className="min-h-11 gap-1.5">
            <IntentPrefetchLink href={ROUTES.settings.notifications} prefetch={false}>
              <Settings className="h-3.5 w-3.5" />
              الإعدادات
            </IntentPrefetchLink>
          </Button>
        </div>
      </div>

      {showStaleNotice && (
        <p className="flex items-center gap-2 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning-strong dark:text-warning">
          <WifiOff className="h-3.5 w-3.5 shrink-0" />
          أنت دون اتصال — تُعرض آخر الإشعارات المحفوظة على جهازك
          {dataUpdatedAt
            ? ` (آخر تحديث: ${formatDateTimeMedium(dataUpdatedAt)})`
            : ''}
          .
        </p>
      )}

      {showRefreshError && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/25 bg-destructive/5 px-3 py-2 text-xs text-destructive" role="alert">
          <span>تعذّر تحديث الإشعارات؛ المعروض هو آخر محتوى تم تحميله.</span>
          <Button type="button" variant="outline" size="sm" onClick={() => void refetch()}>
            إعادة المحاولة
          </Button>
        </div>
      )}

      {/* فئات */}
      <FilterChipGroup
        label="فئات الإشعارات"
        value={category}
        options={NOTIFICATION_CATEGORIES.map((c) => ({ value: c.id, label: c.label }))}
        onChange={(next) => setCategory(next as NotificationCategoryId)}
        optionClassName="min-h-11 px-3 py-2 sm:min-h-10"
      />

      {/* الكل / غير مقروء */}
      <FilterChipGroup
        label="تصفية حالة الإشعارات"
        value={readTab}
        options={[
          { value: 'all', label: 'الكل' },
          { value: 'unread', label: category === 'all' && unreadCount > 0 ? `غير مقروء (${unreadCount})` : 'غير مقروء' },
        ]}
        onChange={(next) => setReadTab(next as ReadTab)}
        optionClassName="min-h-11 px-3 py-2 sm:min-h-10"
      />

      {/* PHASE-A: device permission hint when blocked */}
      {pushPerm === 'denied' && (
        <div className="mb-3 flex items-start gap-2 rounded-xl border border-warning/30 bg-warning/10 px-3 py-2.5 text-sm text-warning-strong dark:text-warning">
          <Smartphone className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="font-medium">إشعارات الجهاز متوقفة</p>
            <p className="text-xs opacity-90">
              المتصفح رفض الإذن. افتح إعدادات الموقع في المتصفح واسمح بالإشعارات، أو راجع{' '}
              <IntentPrefetchLink href={ROUTES.settings.notifications} className="underline underline-offset-2" prefetch={false}>
                إعدادات الإشعارات
              </IntentPrefetchLink>
              .
            </p>
          </div>
        </div>
      )}

      <div className="overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
        {isLoading ? (
          <div className="divide-y" role="status" aria-label="جارٍ التحميل">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="flex items-start gap-3 p-4 loading-pulse">
                <div className="h-10 w-10 shrink-0 rounded-full bg-muted" />
                <div className="min-w-0 flex-1 space-y-2">
                  <div className="h-3.5 w-1/3 rounded bg-muted" />
                  <div className="h-3 w-2/3 rounded bg-muted/70" />
                </div>
              </div>
            ))}
            {slowLoad ? (
              <div className="flex flex-wrap items-center justify-between gap-2 bg-warning/10 px-4 py-3 text-sm">
                <span>الاتصال أبطأ من المعتاد، ما زلنا نحاول تحميل الإشعارات…</span>
                <button
                  type="button"
                  className="shrink-0 rounded-md border border-warning/30 px-3 py-1.5 text-sm font-semibold"
                  onClick={() => void refetch()}
                >
                  إعادة المحاولة
                </button>
              </div>
            ) : null}
          </div>
        ) : showHardError ? (
          <div className="flex flex-col items-center gap-2 py-12 text-center">
            <p className="text-sm text-destructive">تعذّر تحميل الإشعارات</p>
            <Button type="button" size="sm" variant="outline" onClick={() => refetch()}>
              إعادة المحاولة
            </Button>
          </div>
        ) : filteredByRead.length === 0 && !pwaReg && !hasMore ? (
          <EmptyState
            className="py-12"
            icon={<Bell className="h-10 w-10" />}
            title={
              readTab === 'unread'
                ? 'لا توجد إشعارات غير مقروءة'
                : category !== 'all'
                  ? 'لا إشعارات في هذه الفئة'
                  : 'لا توجد إشعارات'
            }
            description={
              readTab === 'unread'
                ? 'كل شيء مقروء — ستظهر الإشعارات الجديدة هنا.'
                : category !== 'all'
                  ? 'جرّب فئة أخرى أو انتظر تنبيهات جديدة.'
                  : pushPerm === 'denied'
                    ? 'إذن إشعارات الجهاز مرفوض. فعّله من إعدادات المتصفح أو من إعدادات الحساب لتصلك التنبيهات على الجوال.'
                    : pushPerm === 'default' || pushPerm === 'unsupported'
                      ? 'ستظهر هنا التنبيهات عند وصول رسائل أو تحديثات. يمكنك أيضاً تفعيل إشعارات الجهاز لتصلك وأنت خارج الموقع.'
                      : 'ستظهر هنا التنبيهات عند وصول رسائل أو تحديثات تهمّك.'
            }
            action={
              <div className="flex flex-wrap items-center justify-center gap-2">
                {(pushPerm === 'default' || pushPerm === 'denied') && (
                  <Button asChild size="sm">
                    <IntentPrefetchLink href={ROUTES.settings.notifications} className="gap-1.5" prefetch={false}>
                      <Smartphone className="h-4 w-4" />
                      إعدادات الإشعارات
                    </IntentPrefetchLink>
                  </Button>
                )}
                <Button asChild size="sm" variant="outline">
                  <IntentPrefetchLink href={ROUTES.messages} prefetch={false}>الرسائل</IntentPrefetchLink>
                </Button>
                <Button asChild size="sm" variant="ghost">
                  <IntentPrefetchLink href={ROUTES.home} prefetch={false}>الرئيسية</IntentPrefetchLink>
                </Button>
              </div>
            }
          />
        ) : (
          <div>
            {pwaReg && (
              <IntentPrefetchLink
                href="/update"
                className="flex w-full items-start gap-3 border-b bg-primary/[0.04] p-4 text-start transition-colors hover:bg-primary/10" prefetch={false}
              >
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
                  <RefreshCw className="h-4 w-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold">تحديث التطبيق متاح</p>
                  <p className="mt-1 text-sm text-muted-foreground">
                    اضغط لعرض تفاصيل التحديث وتفعيله
                  </p>
                </div>
              </IntentPrefetchLink>
            )}

            <VirtualNotificationList
              groups={groups}
              footer={hasMore ? (
                <div className="flex justify-center border-t p-3">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={loadingMore}
                    onClick={() => { void fetchNextPage(); }}
                    className="gap-2"
                  >
                    {loadingMore ? <Spinner size="sm" /> : null}
                    تحميل المزيد
                  </Button>
                </div>
              ) : null}
              renderNotification={(n) => (
                <NotificationRow
                  notification={n}
                  onOpen={onRowClick}
                  onMarkRead={onMarkRead}
                  onMarkUnread={onMarkUnread}
                  onDelete={onDelete}
                  markReadPending={pendingReadId === n.id}
                  markUnreadPending={pendingUnreadId === n.id}
                  deletePending={pendingDeleteId === n.id}
                />
              )}
            />
          </div>
        )}

      </div>
    </div>
  );
}
