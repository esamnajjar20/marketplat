'use client';

/**
 * Critical notification toasts.
 * Prefer live SSE events. Cached notification state remains available while
 * disconnected and reconnect/resync restores missed server state.
 */

import { useCallback } from 'react';
import {
  BadgeCheck, BellRing, CalendarClock, ClipboardList, Handshake, MessageCircle,
  ShieldAlert, ShoppingBag, Tag, UserPlus,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { useNotificationStream, type LiveStreamPayload } from '@/hooks/useNotificationStream';
import { ROUTES } from '@/lib/constants';
import { hrefFor } from '@/lib/notificationMeta';
import { signalNavigationStart } from '@/components/shared/NavigationProgress';
import type { NotificationType } from '@/types/notification.types';

// FIX NOTIF-TOAST-CRITICAL-SYNC-01: the Open Requests marketplace
// produces NEW_REQUEST_OFFER (offer arrived on my request) and
// REQUEST_OFFER_ACCEPTED (my offer was accepted) — the two most
// time-sensitive events in that flow, since a customer or provider
// waiting on the other side wants to know immediately. Missing from
// the set, they only surfaced in the notification list page.
const CRITICAL = new Set<string>([
  'NEW_MESSAGE',
  'FAV_AD_SOLD',
  'FAV_AD_PRICE_CHANGED',
  'NEW_REQUEST_OFFER',
  'REQUEST_OFFER_ACCEPTED',
  // New report in the moderation queue — only ever delivered to
  // moderators/admins, who need to see it without opening the queue.
  'MODERATION_REPORT_RECEIVED',
  // Same reasoning as the offers above: the other side of these flows is
  // waiting on a person (seller on a new order, provider on a new request,
  // customer on a quote/appointment answer), so they must not only surface in
  // the notifications page. Trim this list if it proves too noisy.
  'MARKETPLACE_ORDER_NEW',
  'MARKETPLACE_ORDER_UPDATE',
  'SERVICE_REQUEST_NEW',
  'SERVICE_REQUEST_UPDATE',
  'APPOINTMENT_UPDATE',
  'NEW_SERVICE_QUOTE',
  'SERVICE_QUOTE_ACCEPTED',
  'STORE_MEMBER_INVITED',
]);

const ICON_BY_TYPE: Partial<Record<NotificationType, typeof BellRing>> = {
  NEW_MESSAGE: MessageCircle,
  FAV_AD_SOLD: Tag,
  FAV_AD_PRICE_CHANGED: Tag,
  NEW_REQUEST_OFFER: Handshake,
  REQUEST_OFFER_ACCEPTED: BadgeCheck,
  MODERATION_REPORT_RECEIVED: ShieldAlert,
  MARKETPLACE_ORDER_NEW: ShoppingBag,
  MARKETPLACE_ORDER_UPDATE: ShoppingBag,
  SERVICE_REQUEST_NEW: ClipboardList,
  SERVICE_REQUEST_UPDATE: ClipboardList,
  APPOINTMENT_UPDATE: CalendarClock,
  NEW_SERVICE_QUOTE: Handshake,
  SERVICE_QUOTE_ACCEPTED: BadgeCheck,
  STORE_MEMBER_INVITED: UserPlus,
};

export function NotificationToasts() {
  const router = useRouter();

  const onEvent = useCallback(
    (event: LiveStreamPayload) => {
      // message:new is applied to ChatWindow via the stream hook cache update.
      // Toast only for notification events (avoid double noise while chatting).
      if (event.type !== 'notification') return;
      if (event.action !== 'created' && event.action !== 'updated') return;
      if (!event.notificationType || !CRITICAL.has(event.notificationType)) return;

      // A hidden tab pauses Sonner's timers, so toasts would pile up and then
      // replay one after another on return. The bell badge and the OS push
      // already cover a user who is away.
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;

      const type = event.notificationType as NotificationType;
      // Deep link from the event's own data; fall back to the old coarse
      // targets when an older server (or a uniform fan-out) sends no data.
      const href: string =
        hrefFor({ type, data: event.data ?? null }) ??
        (type === 'NEW_MESSAGE' ? ROUTES.messages : ROUTES.notifications);

      // Already looking at the target → the toast would only cover it.
      if (typeof window !== 'undefined') {
        try {
          const target = new URL(href, window.location.origin);
          // Admin sections are tabs of one path (/admin?tab=reports), so the
          // pathname alone would hide the toast from an admin on another tab.
          // When the target carries query params, they must match too.
          const sameQuery = Array.from(target.searchParams).every(
            ([key, value]) => new URLSearchParams(window.location.search).get(key) === value,
          );
          if (window.location.pathname === target.pathname && sameQuery) return;
        } catch {
          /* malformed href — show the toast */
        }
      }

      const NotificationIcon = ICON_BY_TYPE[type] ?? BellRing;

      toast(event.title ?? 'إشعار جديد', {
        // Same notification delivered twice (SSE replay after a reconnect)
        // updates the existing toast instead of stacking a duplicate.
        id: event.notificationId ? `notification-${event.notificationId}` : undefined,
        description: event.body,
        icon: (
          <span className="market-live-notification-icon" aria-hidden="true">
            <NotificationIcon size={19} strokeWidth={2.1} />
          </span>
        ),
        className: 'market-live-notification',
        duration: 5800,
        dismissible: true,
        descriptionClassName: 'market-live-notification-description',
        action: {
          label: 'عرض التفاصيل',
          onClick: () => {
            signalNavigationStart(href);
            router.push(href);
          },
        },
      });
    },
    [router],
  );

  useNotificationStream({ onEvent });
  return null;
}
