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

/** A notification row with independent navigation and action controls. */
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

  const main = (
    <div className="flex min-w-0 flex-1 items-start gap-3">
      <div className={cn(
        'mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl',
        unread ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground',
      )}>
        <Icon className="h-4 w-4" aria-hidden="true" />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-3">
          <p className={cn('text-sm leading-snug text-foreground line-clamp-2', unread && 'font-bold')}>
            {n.title}
          </p>
          <span className="shrink-0 text-2xs-tight tabular-nums text-muted-foreground">
            <HydrationSafeRelativeTime date={n.createdAt} />
          </span>
        </div>
        {n.body && <p className="mt-1 text-sm-tight leading-relaxed text-muted-foreground line-clamp-2">{n.body}</p>}
      </div>
      {unread && <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-primary" aria-label="غير مقروء" />}
    </div>
  );

  return (
    <article className={cn(
      'px-4 py-3.5 transition-colors hover:bg-muted/60',
      unread && 'bg-primary-soft/35',
      '[content-visibility:auto] [contain-intrinsic-size:auto_88px]',
    )}>
      {href ? (
        <IntentPrefetchLink href={href} onClick={() => onOpen(n)} className="block rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" prefetch={false}>
          {main}
        </IntentPrefetchLink>
      ) : (
        <button type="button" className="block w-full rounded-lg text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => onOpen(n)}>
          {main}
        </button>
      )}
      <div className="mt-2 flex items-center gap-1 ps-12" aria-label="إجراءات الإشعار">
        {unread ? (
          <button
            type="button"
            className="inline-flex min-h-11 items-center gap-1 rounded-lg px-2 py-1 text-2xs-tight font-medium text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            disabled={markReadPending}
            onClick={() => onMarkRead(n.id)}
          >
            <MailOpen className="h-3 w-3" aria-hidden="true" />
            تعليم كمقروء
          </button>
        ) : (
          <button
            type="button"
            className="inline-flex min-h-11 items-center gap-1 rounded-lg px-2 py-1 text-2xs-tight font-medium text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            disabled={markUnreadPending}
            onClick={() => onMarkUnread(n.id)}
          >
            <Circle className="h-3 w-3" aria-hidden="true" />
            تعليم كغير مقروء
          </button>
        )}
        <button
          type="button"
          aria-label="حذف الإشعار"
          className="inline-flex min-h-11 items-center gap-1 rounded-lg px-2 py-1 text-2xs-tight font-medium text-muted-foreground hover:bg-destructive-soft hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          disabled={deletePending}
          onClick={() => onDelete(n.id)}
        >
          <Trash2 className="h-3 w-3" aria-hidden="true" />
          حذف
        </button>
      </div>
    </article>
  );
});
