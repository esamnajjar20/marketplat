'use client';
import { HydrationSafeRelativeTime } from '@/components/shared/HydrationSafeRelativeTime';

import { memo } from 'react';
import IntentPrefetchLink from '@/components/navigation/IntentPrefetchLink';
import { Circle, MailOpen, Trash2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { hrefFor, iconFor } from '@/lib/notificationMeta';
import type { Notification } from '@/types/notification.types';

type Props = {
  notification: Notification;
  onOpen: (notification: Notification) => void;
  onMarkRead: (id: string) => void;
  onMarkUnread: (id: string) => void;
  onDelete: (id: string) => void;
  markReadPending: boolean;
  markUnreadPending: boolean;
  deletePending: boolean;
};

/**
 * صف إشعار — مطابق لتصميم مركز الإشعارات (عنوان + نص + وقت).
 */
export const NotificationRow = memo(function NotificationRow({
  notification: n,
  onOpen,
  onMarkRead,
  onMarkUnread,
  onDelete,
  markReadPending,
  markUnreadPending,
  deletePending,
}: Props) {
  const href = hrefFor(n);
  const Icon = iconFor(n.type);
  const unread = !n.readAt;

  const inner = (
    <div
      className={cn(
        'flex items-start gap-3 px-4 py-3.5 transition-colors hover:bg-muted/60',
        unread && 'bg-primary-soft/35',
        '[content-visibility:auto] [contain-intrinsic-size:auto_88px]',
      )}
    >
      <div className={cn(
        'mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl',
        unread ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground',
      )}>
        <Icon className="h-4 w-4" aria-hidden="true" />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-3">
          <p
            className={cn(
              'text-sm leading-snug text-foreground line-clamp-2',
              unread && 'font-bold',
            )}
          >
            {n.title}
          </p>
          <span className="shrink-0 text-2xs-tight tabular-nums text-muted-foreground">
            <HydrationSafeRelativeTime date={n.createdAt} />
          </span>
        </div>
        {n.body && (
          <p className="mt-1 text-sm-tight leading-relaxed text-muted-foreground line-clamp-2">
            {n.body}
          </p>
        )}
        <div className="mt-2 flex items-center gap-1">
          {unread ? (
            <button
              type="button"
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-2xs-tight font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
              disabled={markReadPending}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onMarkRead(n.id);
              }}
            >
              <MailOpen className="h-3 w-3" />
              تعليم كمقروء
            </button>
          ) : (
            <button
              type="button"
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-2xs-tight font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
              disabled={markUnreadPending}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onMarkUnread(n.id);
              }}
            >
              <Circle className="h-3 w-3" />
              تعليم كغير مقروء
            </button>
          )}
          <button
            type="button"
            aria-label="حذف الإشعار"
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-2xs-tight font-medium text-muted-foreground hover:bg-destructive-soft hover:text-destructive"
            disabled={deletePending}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onDelete(n.id);
            }}
          >
            <Trash2 className="h-3 w-3" />
            حذف
          </button>
        </div>
      </div>
      {unread && (
        <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-primary" aria-label="غير مقروء" />
      )}
    </div>
  );

  return (
    <div>
      {href ? (
        <IntentPrefetchLink href={href} onClick={() => onOpen(n)} className="block" prefetch={false}>
          {inner}
        </IntentPrefetchLink>
      ) : (
        <button type="button" className="w-full text-start" onClick={() => onOpen(n)}>
          {inner}
        </button>
      )}
    </div>
  );
});
