'use client';
import { HydrationSafeRelativeTime } from '@/components/shared/HydrationSafeRelativeTime';

import { useState, useEffect } from 'react';
import IntentPrefetchLink from '@/components/navigation/IntentPrefetchLink';
import {
  Bell,
  CheckCheck,
  ChevronDown,
  RefreshCw,
} from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from '@/components/shared/ui/DropdownMenu';
import { EmptyState } from '@/components/shared/feedback/EmptyState';
import { useMyNotifications, useUnreadNotificationCount } from '@/hooks/queries/useNotifications';
import {
  useMarkNotificationRead,
  useMarkAllNotificationsRead,
} from '@/hooks/mutations/useNotificationMutations';
import { ROUTES } from '@/lib/constants';
import { cn } from '@/lib/utils';
import type { Notification, NotificationType } from '@/types/notification.types';
import { hrefFor, iconFor, labelFor } from '@/lib/notificationMeta';
import { getBrowserNotificationPermission, isPushSupported } from '@/lib/pwa';
import { onPwaUpdateAvailable } from '@/components/pwa/UpdatePrompt';

function NotificationRow({
  notification,
  onNotificationClick,
}: {
  notification: Notification;
  onNotificationClick: (notification: Notification) => void;
}) {
  const Icon = iconFor(notification.type);
  const href = hrefFor(notification);
  const isUnread = !notification.readAt;

  function handleClick() {
    if (isUnread) onNotificationClick(notification);
  }

  const content = (
    <div
      className={cn(
        'notification-dropdown-row flex items-start gap-3 p-3.5 text-start transition-colors hover:bg-muted/50',
        isUnread && 'notification-dropdown-row-unread bg-primary/5',
      )}
    >
      <div
        className={cn(
          'notification-dropdown-icon flex h-9 w-9 shrink-0 items-center justify-center rounded-xl',
          isUnread ? 'notification-dropdown-icon-unread bg-primary/10 text-primary' : 'bg-muted text-muted-foreground',
        )}
      >
        <Icon className="h-4 w-4" />
      </div>
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex items-start justify-between gap-2">
          <p className={cn('notification-dropdown-title text-sm line-clamp-2', isUnread && 'font-semibold')}>
            {notification.title}
          </p>
          {isUnread && <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-primary" />}
        </div>
        <p className="notification-dropdown-body text-xs leading-relaxed text-muted-foreground line-clamp-2">{notification.body}</p>
        <p className="text-2xs text-muted-foreground">
          {<HydrationSafeRelativeTime date={notification.createdAt} />}
        </p>
      </div>
    </div>
  );

  if (href) {
    return (
      <IntentPrefetchLink href={href} onClick={handleClick} className="block" prefetch={false}>
        {content}
      </IntentPrefetchLink>
    );
  }

  return (
    <button type="button" onClick={handleClick} className="w-full">
      {content}
    </button>
  );
}

type NotificationGroupT =
  | { kind: 'single'; notification: Notification }
  | { kind: 'group'; type: NotificationType; notifications: Notification[] };

function groupNotifications(items: Notification[]): NotificationGroupT[] {
  const result: NotificationGroupT[] = [];
  let i = 0;
  while (i < items.length) {
    let j = i + 1;
    while (j < items.length && items[j]?.type === items[i]?.type) j++;
    const run = items.slice(i, j);
    if (run.length >= 3) {
      result.push({ kind: 'group', type: run[0]!.type, notifications: run });
    } else {
      for (const n of run) result.push({ kind: 'single', notification: n });
    }
    i = j;
  }
  return result;
}

function NotificationGroupRow({
  type,
  notifications,
  onNotificationClick,
}: {
  type: NotificationType;
  notifications: Notification[];
  onNotificationClick: (notification: Notification) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const Icon = iconFor(type);
  const unreadCount = notifications.filter((n) => !n.readAt).length;

  if (expanded) {
    return (
      <div>
        <button
          type="button"
          onClick={() => setExpanded(false)}
          className="flex w-full items-center gap-2 p-2 text-xs text-muted-foreground hover:bg-muted/50"
        >
          <ChevronDown className="h-3.5 w-3.5 rotate-180" />
          طي {labelFor(type)}
        </button>
        <div className="divide-y border-t">
          {notifications.map((n) => (
            <NotificationRow
              key={n.id}
              notification={n}
              onNotificationClick={onNotificationClick}
            />
          ))}
        </div>
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={() => setExpanded(true)}
      className={cn(
        'flex w-full items-start gap-2.5 p-3 text-start transition-colors hover:bg-muted/50',
        unreadCount > 0 && 'bg-primary/5',
      )}
    >
      <div
        className={cn(
          'flex h-8 w-8 shrink-0 items-center justify-center rounded-full',
          unreadCount > 0 ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground',
        )}
      >
        <Icon className="h-4 w-4" />
      </div>
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex items-start justify-between gap-2">
          <p className={cn('text-sm', unreadCount > 0 && 'font-medium')}>
            {labelFor(type)} ({notifications.length})
          </p>
          {unreadCount > 0 && <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-primary" />}
        </div>
        <p className="text-xs text-muted-foreground line-clamp-1">{notifications[0]!.body}</p>
        <p className="text-2xs text-muted-foreground">
          {<HydrationSafeRelativeTime date={notifications[0]!.createdAt} />}
        </p>
      </div>
      <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" />
    </button>
  );
}

export function NotificationBell() {
  const [open, setOpen] = useState(false);
  const { data: unreadCount = 0 } = useUnreadNotificationCount();
  const { data: notificationsPage, isLoading, isError, refetch } = useMyNotifications({ limit: 10 }, { enabled: open });
  const markRead = useMarkNotificationRead();
  const markAllRead = useMarkAllNotificationsRead();
  const [pwaReg, setPwaReg] = useState<ServiceWorkerRegistration | null>(null);
  const [pushDenied, setPushDenied] = useState(false);

  useEffect(() => {
    return onPwaUpdateAvailable(setPwaReg);
  }, []);

  useEffect(() => {
    if (!isPushSupported()) return;
    setPushDenied(getBrowserNotificationPermission() === 'denied');
  }, []);

  const items = notificationsPage?.items ?? [];
  const groups = groupNotifications(items);
  const displayUnread = unreadCount + (pwaReg ? 1 : 0);

  function handleNotificationClick(notification: Notification) {
    // Opening the thread calls GET /conversations/:id/messages, whose
    // backend lifecycle marks every NEW_MESSAGE notification for that
    // conversation read in one bulk update. Avoid one PATCH per sibling.
    if (notification.type === 'NEW_MESSAGE' && notification.data?.conversationId) return;
    markRead.mutate(notification.id);
  }

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <button type="button"
          className="relative flex h-10 w-10 items-center justify-center rounded-full outline-none ring-offset-background transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          aria-label="الإشعارات"
        >
          <Bell className="h-5 w-5" />
          {displayUnread > 0 && (
            <span className="absolute -top-0.5 -end-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-2xs font-medium text-destructive-foreground">
              {displayUnread > 99 ? '99+' : displayUnread}
            </span>
          )}
        </button>
      </DropdownMenuTrigger>

      <DropdownMenuContent align="end" className="notification-dropdown-panel w-[min(24rem,calc(100vw-1.5rem))] overflow-hidden rounded-2xl p-0 shadow-xl">
        <div className="notification-dropdown-header flex items-center justify-between gap-2 p-4">
          <DropdownMenuLabel className="p-0 font-normal">الإشعارات</DropdownMenuLabel>
          <div className="flex items-center gap-2">
          {pushDenied && (
            <IntentPrefetchLink
              href={ROUTES.settings.notifications}
              className="text-2xs text-warning-strong hover:underline dark:text-warning" prefetch={false}
            >
              الجهاز متوقف
            </IntentPrefetchLink>
          )}
          {unreadCount > 0 && (
            <button
              type="button"
              disabled={markAllRead.isPending}
              onClick={() => markAllRead.mutate()}
              className="flex items-center gap-1 text-xs text-primary hover:underline disabled:opacity-50"
            >
              <CheckCheck className="h-3.5 w-3.5" />
              تعليم الكل كمقروء
            </button>
          )}
          </div>
        </div>
        <DropdownMenuSeparator className="m-0" />

        <div className="notification-dropdown-scroll max-h-[min(28rem,70vh)] overflow-y-auto">
          {pwaReg && (
            <IntentPrefetchLink
              href="/update"
              className="flex w-full items-start gap-2.5 border-b bg-primary/5 p-3 text-start transition-colors hover:bg-primary/10" prefetch={false}
            >
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
                <RefreshCw className="h-4 w-4" />
              </div>
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex items-start justify-between gap-2">
                  <p className="text-sm font-medium">تحديث التطبيق متاح</p>
                  <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-primary" />
                </div>
                <p className="text-xs text-muted-foreground">
                  اضغط لعرض تفاصيل التحديث وتفعيله
                </p>
              </div>
            </IntentPrefetchLink>
          )}
          {isLoading ? (
            <div className="flex flex-col gap-0 divide-y" role="status" aria-label="جارٍ التحميل">
              {Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="flex items-start gap-2.5 p-3 loading-pulse">
                  <div className="h-8 w-8 shrink-0 rounded-full bg-muted" />
                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="h-3 w-2/3 rounded bg-muted" />
                    <div className="h-3 w-full rounded bg-muted/70" />
                    <div className="h-2 w-1/4 rounded bg-muted/50" />
                  </div>
                </div>
              ))}
            </div>
          ) : isError && items.length === 0 ? (
            <div className="flex flex-col items-center gap-2 px-4 py-7 text-center" role="alert">
              <p className="text-xs text-destructive">تعذّر تحميل الإشعارات.</p>
              <button type="button" onClick={() => void refetch()} className="text-xs font-semibold text-primary underline-offset-2 hover:underline">
                إعادة المحاولة
              </button>
            </div>
          ) : items.length === 0 && !pwaReg ? (
            <EmptyState
              className="py-8"
              icon={<Bell className="h-8 w-8" />}
              title="لا توجد إشعارات"
              description="ستظهر هنا التنبيهات عند وصول رسائل أو تحديثات تهمّك"
            />
          ) : items.length === 0 && pwaReg ? (
            null
          ) : (
            <div className="divide-y">
              {isError && (
                <div className="flex items-center justify-between gap-2 bg-destructive/5 px-3 py-2 text-xs text-destructive" role="alert">
                  <span>تعذّر تحديث القائمة؛ تعرض آخر نسخة محفوظة.</span>
                  <button type="button" onClick={() => void refetch()} className="font-semibold underline-offset-2 hover:underline">إعادة المحاولة</button>
                </div>
              )}
              {groups.map((g) =>
                g.kind === 'single' ? (
                  <NotificationRow
                    key={g.notification.id}
                    notification={g.notification}
                    onNotificationClick={handleNotificationClick}
                  />
                ) : (
                  <NotificationGroupRow
                    key={`${g.type}-${g.notifications[0]!.id}`}
                    type={g.type}
                    notifications={g.notifications}
                    onNotificationClick={handleNotificationClick}
                  />
                ),
              )}
            </div>
          )}
        </div>

        <DropdownMenuSeparator className="m-0" />
        <div className="notification-dropdown-footer p-2.5">
          <IntentPrefetchLink
            href={ROUTES.notifications}
            className="flex min-h-10 w-full items-center justify-center rounded-xl px-3 py-2 text-sm font-semibold text-primary transition-colors hover:bg-primary/8 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" prefetch={false}
          >
            عرض كل الإشعارات
          </IntentPrefetchLink>
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Shared by full notifications page. */
export { hrefFor, TYPE_ICON, TYPE_LABEL } from '@/lib/notificationMeta';

