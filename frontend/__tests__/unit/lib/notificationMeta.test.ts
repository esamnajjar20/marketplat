import { describe, it, expect } from 'vitest';
import { hrefFor, iconFor, labelFor, groupNotificationsByDay } from '@/lib/notificationMeta';
import { Bell } from 'lucide-react';
import { ROUTES } from '@/lib/constants';
import type { Notification } from '@/types/notification.types';
import { NOTIFICATION_CATEGORY_TYPES, NOTIFICATION_TYPE_META, NOTIFICATION_TYPES, resolveNotificationTarget } from '@marketplat/contracts';

function n(type: string, data: Record<string, string> | null = null): Notification {
  return { id: 'n1', type, data } as unknown as Notification;
}

describe('hrefFor — weekly reports (ROUTE-FIX-01)', () => {
  it('ad views report → /dashboard (same as the push url)', () => {
    expect(hrefFor(n('WEEKLY_AD_VIEWS_REPORT'))).toBe('/dashboard');
  });

  it('store views report → store analytics tab', () => {
    expect(hrefFor(n('WEEKLY_STORE_VIEWS_REPORT'))).toBe('/my-store?tab=analytics');
  });

  it('service views report → my-services analytics tab', () => {
    expect(hrefFor(n('WEEKLY_SERVICE_VIEWS_REPORT'))).toBe('/my-services?tab=analytics');
  });
});

describe('hrefFor — service requests & appointments', () => {
  it.each(['SERVICE_REQUEST_NEW', 'SERVICE_REQUEST_UPDATE', 'APPOINTMENT_UPDATE'])(
    '%s → the request detail page (same URL the push sends)',
    (type) => {
      expect(hrefFor(n(type, { requestId: 'req-1' }))).toBe('/service-requests/req-1');
    },
  );

  it('falls back to the notifications page when requestId is missing', () => {
    expect(hrefFor(n('SERVICE_REQUEST_UPDATE'))).toBe('/notifications');
  });
});


describe('hrefFor — ad lifecycle', () => {
  it.each(['AD_EXPIRING_SOON', 'AD_EXPIRED'])('%s → ad detail', (type) => {
    expect(hrefFor(n(type, { adId: 'ad-1' }))).toBe('/ads/ad-1');
  });
});


describe('notification contract parity', () => {
  it('has a label, icon and category for every notification type', () => {
    expect(Object.keys(NOTIFICATION_TYPE_META).sort()).toEqual([...NOTIFICATION_TYPES].sort());
    for (const meta of Object.values(NOTIFICATION_TYPE_META)) {
      expect(meta.label.trim()).not.toBe('');
      expect(meta.icon).toBeTruthy();
      expect(meta.category).toBeTruthy();
    }
  });

  it('partitions all notification types into exactly one category', () => {
    const allTypes = Object.values(NOTIFICATION_CATEGORY_TYPES).flat();
    expect(allTypes).toHaveLength(NOTIFICATION_TYPES.length);
    expect([...allTypes].sort()).toEqual([...NOTIFICATION_TYPES].sort());
  });

  it('maps all previously divergent notification families to shared targets', () => {
    expect(resolveNotificationTarget('NEW_FOLLOWER', { followerId: 'u1' })).toEqual({ kind: 'profile', id: 'u1' });
    expect(resolveNotificationTarget('FOLLOWED_USER_ACTIVITY', null)).toEqual({ kind: 'following_feed' });
    expect(resolveNotificationTarget('NEW_SERVICE_QUOTE', { serviceId: 's1' })).toEqual({ kind: 'service', id: 's1' });
    expect(resolveNotificationTarget('SERVICE_QUOTE_ACCEPTED', { listingId: 's2' })).toEqual({ kind: 'service', id: 's2' });
    expect(resolveNotificationTarget('STORE_NEW_PRODUCT', { productId: 'p1', storeId: 'st1' })).toEqual({ kind: 'product', id: 'p1' });
    expect(resolveNotificationTarget('PROMOTION', null)).toEqual({ kind: 'home' });
    expect(resolveNotificationTarget('SALES_DAILY_SUMMARY', null)).toEqual({ kind: 'sales' });
  });
});

describe('hrefFor — moderation report (admin queue)', () => {
  it('sends MODERATION_REPORT_RECEIVED to the admin reports tab, not "my reports"', () => {
    expect(hrefFor({ type: 'MODERATION_REPORT_RECEIVED', data: { reportId: 'r1' } })).toBe(ROUTES.admin.reports);
  });

  it('keeps MODERATION_DECISION on the user\'s own reports page', () => {
    expect(hrefFor({ type: 'MODERATION_DECISION', data: { reportId: 'r1' } })).toBe(ROUTES.myReports);
  });
});

describe('hrefFor — messages, favorites and sales receipts', () => {
  it('routes NEW_MESSAGE with a conversationId to the conversation', () => {
    expect(hrefFor({ type: 'NEW_MESSAGE', data: { conversationId: 'c1' } })).toBe(ROUTES.conversationDetail('c1'));
  });

  it('routes NEW_MESSAGE without a conversationId to the inbox', () => {
    expect(hrefFor({ type: 'NEW_MESSAGE', data: null })).toBe(ROUTES.messages);
  });

  it('routes a favorited-ad change to the ad, falling back to favorites', () => {
    expect(hrefFor({ type: 'FAV_AD_PRICE_CHANGED', data: { adId: 'a1' } })).toBe(ROUTES.adDetail('a1'));
    expect(hrefFor({ type: 'FAV_AD_PRICE_CHANGED', data: {} })).toBe(ROUTES.favorites);
  });

  it('routes a sales notification with a saleId to the receipt page, URI-encoded', () => {
    expect(hrefFor({ type: 'SALES_NEW_SALE' as never, data: { saleId: 's 1' } })).toBe(
      `/account/sales/${encodeURIComponent('s 1')}/receipt`,
    );
  });

  it('falls back to the notifications page for unknown future types', () => {
    expect(hrefFor({ type: 'SOME_FUTURE_TYPE' as never, data: null })).toBe(ROUTES.notifications);
  });
});

describe('iconFor / labelFor fallbacks', () => {
  it('falls back to Bell and a generic label for unknown types', () => {
    expect(iconFor('WHATEVER_NEXT')).toBe(Bell);
    expect(labelFor('WHATEVER_NEXT')).toBe('إشعار');
  });
});

describe('groupNotificationsByDay', () => {
  const make = (createdAt: string): Notification => ({ createdAt }) as Notification;

  it('buckets into اليوم / أمس in first-seen order', () => {
    const now = new Date();
    const today = now.toISOString();
    const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
    const groups = groupNotificationsByDay([make(today), make(yesterday), make(today)]);
    expect(groups.map((g) => g.label)).toEqual(['اليوم', 'أمس']);
    expect(groups[0].items).toHaveLength(2);
    expect(groups[1].items).toHaveLength(1);
  });

  it('returns an empty array for no notifications', () => {
    expect(groupNotificationsByDay([])).toEqual([]);
  });
});
