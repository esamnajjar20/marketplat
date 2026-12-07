import { reportBackgroundFailure } from '../../../shared/jobs/backgroundTask';
import { Notification, NotificationType, Prisma } from '@prisma/client';
import {
  notificationsRepository,
  PushSubscriptionInput,
  RegisterFcmTokenInput,
} from './notifications.repository';
import { NotFoundError } from '../../../shared/errors/NotFoundError';
import { buildPaginationMeta } from '../../../shared/http/pagination';
import { PaginatedResult } from '../../../shared/types/pagination.types';
import { notificationDispatcher } from '../../../shared/notifications/notificationDispatcher';
import { prisma } from '../../../config/prisma';
import { TooManyRequestsError } from '../../../shared/errors/TooManyRequestsError';
import { pushSubscriptionsRepository } from '../../../shared/notifications/pushSubscriptionsRepository';
import { fcmDeviceTokensRepository } from '../../../shared/notifications/fcmDeviceTokensRepository';
import {
  deviceFingerprint,
  labelForNativePlatform,
  labelFromUserAgent,
} from '../../../shared/auth/deviceLabel';
import { NOTIFICATION_CATEGORY_TYPES } from './notifications.validation';
import type { NotificationCategory } from './notifications.validation';
import { readNotificationPreference } from '@marketplat/contracts';
import { notificationsListCache } from '../../../shared/cache/personalListCache';
import type { NotificationContentPreferenceKey } from '@marketplat/contracts';

export type DeviceKind = 'web' | 'native';

export interface NotificationDevice {
  id: string;
  kind: DeviceKind;
  /** User-visible name; null on rows registered before labels existed. */
  label: string | null;
  /** 'android' | 'ios' for native rows, null for browsers. */
  platform: string | null;
  /** sha256(endpoint|token) prefix — lets a client recognise its own row without the credential. */
  fingerprint: string;
  createdAt: Date;
  lastSeenAt: Date;
}

/** Keys stored on User.notificationPreferences — must stay aligned with
 * frontend NotificationPreferences and users.validation.ts. */
type PrefKey = NotificationContentPreferenceKey;

function readPref(raw: unknown, key: PrefKey): boolean {
  return readNotificationPreference(raw, key);
}

/** Returns the subset of userIds whose notificationPreferences allow `key`. */
async function filterUserIdsByPref(userIds: string[], key: PrefKey): Promise<string[]> {
  if (userIds.length === 0) return [];
  const unique = Array.from(new Set(userIds));
  const rows = await prisma.user.findMany({
    where: { id: { in: unique } },
    select: { id: true, notificationPreferences: true },
  });
  return rows.filter(u => readPref(u.notificationPreferences, key)).map(u => u.id);
}

// FIX NOTIF-USER-PREF-HOT-PATH-01: dedicated single-user path instead
// of reusing filterUserIdsByPref's batch shape (Array.from(new Set([x]))
// + findMany + filter + map). This is called on every new message, new
// quote, quote accepted, new offer, offer accepted, and store invite —
// the six hottest notification paths in the app — so the small
// inefficiencies added up. findUnique + readPref is one indexed lookup
// plus a single key read; no Set construction, no array iteration,
// no accidental "returns false for a missing user" being inferred from
// an empty array after a full round trip through the batch helper.
async function userAllowsPref(userId: string, key: PrefKey): Promise<boolean> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { notificationPreferences: true },
  });
  if (!user) return false;
  return readPref(user.notificationPreferences, key);
}

// Per-process cooldown (best-effort; resets on restart / not shared across instances).
const TEST_PUSH_COOLDOWN_MS = 20_000;
const testPushLastSent = new Map<string, number>();

export const notificationsService = {
  getMyNotifications: async (
    userId: string,
    query: {
      page?: number;
      limit?: number;
      unreadOnly?: boolean;
      type?: string;
      category?: string;
    }
  ): Promise<PaginatedResult<Notification>> => {
    let types: NotificationType[] | undefined;
    if (query.type) {
      types = [query.type as NotificationType];
    } else if (query.category) {
      // Keep category filtering in sync with request validation and the UI.
      // A missing category must never silently remove the filter and return all notifications.
      const category = query.category as NotificationCategory;
      types = [...(NOTIFICATION_CATEGORY_TYPES[category] ?? [])] as NotificationType[];
    }
    const listQuery = {
      page: query.page,
      limit: query.limit,
      unreadOnly: query.unreadOnly,
      types,
    };
    // PERSONAL-LIST-CACHE-01: cache the raw repository page per user+query;
    // invalidated centrally in notificationLifecycle on every notification
    // transition, so the 10s TTL is only the backstop.
    type NotificationsPage = Awaited<ReturnType<typeof notificationsRepository.findManyForUser>>;
    let page = await notificationsListCache.get<NotificationsPage>(userId, listQuery);
    if (!page) {
      page = await notificationsRepository.findManyForUser(userId, {
        page: query.page,
        limit: query.limit,
        unreadOnly: query.unreadOnly,
        types,
      });
      // Fire-and-forget: a cache write failure must never delay the response.
      void notificationsListCache.set(userId, listQuery, page);
    }
    const { notifications, total } = page;
    return {
      items: notifications,
      meta: buildPaginationMeta(total, query.page ?? 1, query.limit ?? 20),
    };
  },

  userAllowsPreference: userAllowsPref,

  createSellerAlert: async (
    userId: string,
    key: PrefKey,
    type: NotificationType,
    title: string,
    body: string,
    data?: Prisma.InputJsonValue
  ) => {
    if (!(await userAllowsPref(userId, key))) return null;
    const notification = await notificationsRepository.create({ userId, type, title, body, data });
    void notificationDispatcher.pushUsers([userId], { title, body, url: '/account/sales', tag: type, type });
    return notification;
  },

  createSellerAlertOnce: async (
    userId: string,
    key: PrefKey,
    type: NotificationType,
    title: string,
    body: string,
    since: Date,
    data?: Prisma.InputJsonValue
  ) => {
    if (!(await userAllowsPref(userId, key))) return null;
    const existing = await prisma.notification.findFirst({
      where: { userId, type, title, createdAt: { gte: since } },
      select: { id: true },
    });
    if (existing) return null;
    const notification = await notificationsRepository.create({ userId, type, title, body, data });
    void notificationDispatcher.pushUsers([userId], { title, body, url: '/account/sales', tag: type, type });
    return notification;
  },

  getUnreadCount: (userId: string): Promise<number> =>
    notificationsRepository.countUnreadForUser(userId),

  markRead: async (userId: string, id: string): Promise<void> => {
    const result = await notificationsRepository.markRead(id, userId);
    if (result.count === 0) {
      throw new NotFoundError('Notification not found', 'NOTIFICATION_NOT_FOUND');
    }
  },

  markUnread: async (userId: string, id: string): Promise<void> => {
    const result = await notificationsRepository.markUnread(id, userId);
    if (result.count === 0) {
      throw new NotFoundError('Notification not found', 'NOTIFICATION_NOT_FOUND');
    }
  },

  markAllRead: async (userId: string): Promise<number> => {
    const result = await notificationsRepository.markAllRead(userId);
    return result.count;
  },

  /**
   * Admin-only manual broadcast (POST /admin/notifications/broadcast) —
   * covers the PROMOTION type ("عروض وتخفيضات" / "نشرة أخبار سوق غزة").
   * There is deliberately no automatic trigger for this type; someone
   * on the team decides to send one and does so explicitly. userIds is
   * required rather than an implicit "everyone" to keep the blast
   * radius of a mistaken call bounded and explicit at the call site —
   * the controller resolves "all active users" into a concrete id list
   * before calling this, it isn't a magic empty-array meaning.
   */
  broadcastPromotion: async (
    userIds: FanOutRecipientSource,
    title: string,
    body: string
  ): Promise<number> => {
    let totalCreated = 0;

    // Both explicit lists and the "all active users" iterator flow through
    // the same bounded pipeline. The iterator is keyset-paged in the admin
    // service, so the broadcast never loads the whole user table in memory.
    for await (const batch of recipientBatches(userIds)) {
      const recipients = await filterUserIdsByPref(Array.from(new Set(batch)), 'promotions');
      if (recipients.length === 0) continue;

      const result = await notificationsRepository.createMany(
        recipients.map(userId => ({ userId, type: 'PROMOTION' as const, title, body }))
      );
      totalCreated += result.count;

      // Apply backpressure: finish the current page's push dispatch before
      // reading the next database page. Failures are logged, not propagated,
      // because in-app notification rows have already been committed.
      await notificationDispatcher
        .pushUsers(recipients, {
          title,
          body,
          url: '/notifications',
          tag: 'platform-promotion',
          type: 'PROMOTION',
        })
        .catch(error =>
          reportBackgroundFailure(
            'apps/api/src/modules/engagement/notifications/notifications.service.ts',
            error
          )
        );
    }

    return totalCreated;
  },

  /** FIX PWA-PUSH-01: called from POST /notifications/push-subscriptions
   * — see notifications.repository.ts's upsertPushSubscription for why
   * this is an upsert-on-endpoint rather than a plain create. */
  subscribeToPush: (
    userId: string,
    input: PushSubscriptionInput,
    userAgent?: string
  ): Promise<void> =>
    notificationsRepository
      .upsertPushSubscription(userId, input, labelFromUserAgent(userAgent))
      .then(() => undefined),

  /** FIX PWA-PUSH-01: called from DELETE /notifications/push-subscriptions
   * — best-effort, see repository method's own doc comment on why a
   * 0-row result isn't treated as NotFound here (unlike markRead). */
  unsubscribeFromPush: (userId: string, endpoint: string): Promise<void> =>
    notificationsRepository.deletePushSubscription(userId, endpoint).then(() => undefined),

  /**
   * POST /notifications/push-test — explicit "send me a test" from settings.
   * Bypasses quiet hours (the user asked for it) but is rate-limited per user.
   * Returns how many devices were targeted; 0 means nothing is registered, so
   * the UI can say so instead of waiting for a banner that will never come.
   * Note: "targeted" ≠ "delivered" — the push service gives no device receipt.
   */
  sendTestPush: async (userId: string): Promise<{ devices: number }> => {
    const now = Date.now();
    const last = testPushLastSent.get(userId) ?? 0;
    if (now - last < TEST_PUSH_COOLDOWN_MS) {
      throw new TooManyRequestsError('Test push was sent recently', 'TEST_PUSH_COOLDOWN');
    }
    const [web, native] = await Promise.all([
      pushSubscriptionsRepository.findManyByUserId(userId),
      fcmDeviceTokensRepository.findManyByUserId(userId),
    ]);
    const devices = web.length + native.length;
    if (devices === 0) return { devices: 0 };
    testPushLastSent.set(userId, now);
    if (testPushLastSent.size > 5000) {
      for (const [k, t] of testPushLastSent)
        if (now - t > TEST_PUSH_COOLDOWN_MS) testPushLastSent.delete(k);
    }
    await notificationDispatcher.pushUser(userId, {
      title: 'إشعار تجريبي',
      body: 'إذا ظهر لك هذا الإشعار فإشعارات هذا الجهاز تعمل.',
      url: '/notifications',
      tag: 'push-test',
      urgent: true,
      bypassQuietHours: true,
      type: 'TEST',
    });
    return { devices };
  },

  /** NEW — called from POST /notifications/fcm-tokens (Capacitor native
   * push registration). Mirrors subscribeToPush above. */
  registerFcmToken: (userId: string, input: RegisterFcmTokenInput): Promise<void> =>
    notificationsRepository
      .upsertFcmDeviceToken(userId, input, labelForNativePlatform(input.platform))
      .then(() => undefined),

  /** GET /notifications/devices — every browser + native registration of the caller, newest activity first. */
  listDevices: async (userId: string): Promise<NotificationDevice[]> => {
    const [web, native] = await Promise.all([
      pushSubscriptionsRepository.listForUser(userId),
      fcmDeviceTokensRepository.listForUser(userId),
    ]);
    const devices: NotificationDevice[] = [
      ...web.map(d => ({
        id: d.id,
        kind: 'web' as const,
        label: d.label,
        platform: null,
        fingerprint: deviceFingerprint(d.endpoint),
        createdAt: d.createdAt,
        lastSeenAt: d.lastSeenAt,
      })),
      ...native.map(d => ({
        id: d.id,
        kind: 'native' as const,
        label: d.label,
        platform: d.platform,
        fingerprint: deviceFingerprint(d.token),
        createdAt: d.createdAt,
        lastSeenAt: d.lastSeenAt,
      })),
    ];
    return devices.sort((a, b) => b.lastSeenAt.getTime() - a.lastSeenAt.getTime());
  },

  /** PATCH /notifications/devices/:kind/:id — rename one of the caller's devices. */
  renameDevice: async (
    userId: string,
    kind: DeviceKind,
    id: string,
    label: string
  ): Promise<void> => {
    const repo = kind === 'web' ? pushSubscriptionsRepository : fcmDeviceTokensRepository;
    const result = await repo.renameForUser(userId, id, label);
    if (result.count === 0) throw new NotFoundError('Device not found', 'DEVICE_NOT_FOUND');
  },

  /** DELETE /notifications/devices/:kind/:id — stop pushing to one of the caller's devices. */
  removeDevice: async (userId: string, kind: DeviceKind, id: string): Promise<void> => {
    const repo = kind === 'web' ? pushSubscriptionsRepository : fcmDeviceTokensRepository;
    const result = await repo.deleteByIdForUser(userId, id);
    if (result.count === 0) throw new NotFoundError('Device not found', 'DEVICE_NOT_FOUND');
  },

  /** NEW — called from DELETE /notifications/fcm-tokens. Mirrors
   * unsubscribeFromPush above (best-effort, 0-row result not treated as error). */
  unregisterFcmToken: (userId: string, token: string): Promise<void> =>
    notificationsRepository.deleteFcmDeviceToken(userId, token).then(() => undefined),

  /** Opens a chat thread → clear NEW_MESSAGE bell rows for that conversation. */
  markConversationNotificationsRead: (userId: string, conversationId: string) =>
    notificationsRepository.markUnreadNewMessagesForConversation(userId, conversationId),

  deleteNotification: async (userId: string, id: string): Promise<void> => {
    const result = await notificationsRepository.deleteForUser(id, userId);
    if (result.count === 0) {
      throw new NotFoundError('Notification not found', 'NOTIFICATION_NOT_FOUND');
    }
  },

  deleteAllRead: async (userId: string): Promise<number> => {
    const result = await notificationsRepository.deleteAllReadForUser(userId);
    return result.count;
  },

  /**
   * Admin snapshot: volume by type + unread share over the last N days.
   * Read-only aggregates for the analytics dashboard.
   */
  getAdminStats: async (days = 30) => {
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    // Compute totals and per-type counts in one database round trip. The
    // totals CTE always returns one row, so an empty window still reports
    // total=0/unread=0 and an empty byType array.
    const rows = await prisma.$queryRaw<
      Array<{
        total: bigint;
        unread: bigint;
        type: string | null;
        typeCount: bigint | null;
      }>
    >`
      WITH totals AS (
        SELECT
          COUNT(*) AS total,
          COUNT(*) FILTER (WHERE "readAt" IS NULL) AS unread
        FROM "notifications"
        WHERE "createdAt" >= ${since}
      ), by_type AS (
        SELECT "type"::text AS type, COUNT(*) AS type_count
        FROM "notifications"
        WHERE "createdAt" >= ${since}
        GROUP BY "type"
      )
      SELECT
        totals.total AS total,
        totals.unread AS unread,
        by_type.type AS type,
        by_type.type_count AS "typeCount"
      FROM totals
      LEFT JOIN by_type ON TRUE
    `;
    const totalInWindow = Number(rows[0]?.total ?? 0n);
    const unreadTotal = Number(rows[0]?.unread ?? 0n);
    const byType = rows
      .filter(
        (row): row is typeof row & { type: string; typeCount: bigint } =>
          row.type !== null && row.typeCount !== null
      )
      .map(row => ({ type: row.type as NotificationType, count: Number(row.typeCount) }))
      .sort((a, b) => b.count - a.count);
    return {
      days,
      total: totalInWindow,
      unread: unreadTotal,
      readRate:
        totalInWindow === 0
          ? null
          : Math.round(((totalInWindow - unreadTotal) / totalInWindow) * 1000) / 10,
      byType,
    };
  },
};

/**
 * Event-triggered generators — called from other modules' services, not
 * from this module's own controller. Kept here (rather than as inline
 * repository calls scattered in conversations.service.ts / ads.service.ts)
 * so every notification-producing event is discoverable from one file.
 * Each is fire-and-forget from the caller's perspective: a notification
 * failing to write should never fail the underlying action (a message
 * still sends even if the notification insert has a transient error) —
 * so callers should not await these inside the same transaction as the
 * primary write, and should swallow/log rather than propagate a failure.
 */

// FIX SEC-4.5: onFavoritedAdPriceChanged, onSavedSearchMatched, and
// onStoreNewProduct all repeated the same shape — bail out on an empty
// recipient list, fire a push, then createMany the in-app rows —
// differing only in whether the push/notification content is the same
// for every recipient (price-changed, new-product: one shared
// notificationDispatcher.pushUsers call) or varies per recipient (saved-search
// match, which needs each recipient's own savedSearchId/label in the
// tag and copy: one notificationDispatcher.pushUser call each). This helper
// covers the "same content for everyone" shape; onSavedSearchMatched's
// per-recipient variant is left inline since collapsing it in here
// would just move the branching rather than remove it.
type FanOutRecipientSource = string[] | AsyncIterable<string[]>;
const NOTIFICATION_FAN_OUT_BATCH_SIZE = 500;

async function* recipientBatches(source: FanOutRecipientSource): AsyncGenerator<string[]> {
  if (typeof (source as AsyncIterable<string[]>)[Symbol.asyncIterator] === 'function') {
    for await (const batch of source as AsyncIterable<string[]>) {
      for (let offset = 0; offset < batch.length; offset += NOTIFICATION_FAN_OUT_BATCH_SIZE) {
        const chunk = batch.slice(offset, offset + NOTIFICATION_FAN_OUT_BATCH_SIZE);
        if (chunk.length > 0) yield chunk;
      }
    }
    return;
  }
  const ids = Array.from(new Set(source as string[]));
  for (let offset = 0; offset < ids.length; offset += NOTIFICATION_FAN_OUT_BATCH_SIZE) {
    yield ids.slice(offset, offset + NOTIFICATION_FAN_OUT_BATCH_SIZE);
  }
}

async function fanOutSameContentNotification(
  userIds: FanOutRecipientSource,
  type: NotificationType,
  content: { title: string; body: string; data: Prisma.InputJsonValue },
  pushUrl: string,
  pushTag: string,
  prefKey?: PrefKey,
  pushImage?: string,
  idempotencySeed?: string
): Promise<{ count: number }> {
  const { title, body, data } = content;
  let totalCreated = 0;

  // Process one bounded recipient page at a time. Preference reads, push
  // requests, inserts, cache invalidations and SSE publication therefore
  // remain bounded even for stores/ads with very large audiences.
  for await (const batch of recipientBatches(userIds)) {
    const uniqueBatch = Array.from(new Set(batch));
    const recipients = prefKey ? await filterUserIdsByPref(uniqueBatch, prefKey) : uniqueBatch;
    if (recipients.length === 0) continue;

    const inserted = await notificationsRepository.createMany(
      recipients.map(userId => ({
        userId, type, title, body, data,
        ...(idempotencySeed ? { idempotencyKey: `failed-task:${idempotencySeed}:${userId}` } : {}),
      }))
    );
    totalCreated += inserted.count;
    const deliveredRecipients = idempotencySeed ? inserted.createdUserIds : recipients;

    // Wait for this bounded push slice before pulling the next recipient
    // page. This applies backpressure instead of accumulating one detached
    // network fan-out promise for every page of a very large audience.
    if (deliveredRecipients.length > 0) await notificationDispatcher
      .pushUsers(deliveredRecipients, {
        title,
        body,
        url: pushUrl,
        tag: pushTag,
        type,
        ...(pushImage ? { image: pushImage } : {}),
      })
      .catch(error =>
        reportBackgroundFailure(
          'apps/api/src/modules/engagement/notifications/notifications.service.ts',
          error
        )
      );
  }

  return { count: totalCreated };
}

type ServiceRequestActor = 'customer' | 'provider';

/** Arabic copy per status. `to` is the party being notified. */
const SERVICE_REQUEST_COPY: Record<
  string,
  Partial<Record<ServiceRequestActor, { title: string; body: (t: string) => string }>>
> = {
  ACCEPTED: {
    customer: {
      title: 'تم قبول طلبك',
      body: t => `قبل مقدم الخدمة طلبك على "${t}" — اطّلع على السعر المقترح`,
    },
  },
  REJECTED: {
    customer: { title: 'تم رفض طلبك', body: t => `اعتذر مقدم الخدمة عن طلبك على "${t}"` },
  },
  IN_PROGRESS: {
    customer: { title: 'بدأ تنفيذ طلبك', body: t => `بدأ مقدم الخدمة العمل على طلبك "${t}"` },
  },
  COMPLETED: {
    customer: { title: 'اكتمل طلبك', body: t => `اكتمل طلبك "${t}" — يمكنك الآن تقييم الخدمة` },
  },
  // CANCELLED is symmetrical: the recipient is whoever did NOT cancel.
  CANCELLED: {
    customer: { title: 'تم إلغاء الطلب', body: t => `ألغى مقدم الخدمة الطلب على "${t}"` },
    provider: { title: 'تم إلغاء الطلب', body: t => `ألغى العميل طلبه على "${t}"` },
  },
};

const formatGazaDateTime = (d: Date): string => {
  try {
    return new Intl.DateTimeFormat('ar', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: 'Asia/Gaza',
    }).format(d);
  } catch {
    return d.toISOString();
  }
};

/** Running unread-message count stored on a NEW_MESSAGE row's `data.count`. */
const unreadMessageCount = (data: unknown): number => {
  const raw =
    data && typeof data === 'object' ? (data as Record<string, unknown>).count : undefined;
  return typeof raw === 'number' && Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : 1;
};

export const notificationEvents = {
  /** Notify both parties after a fresh marketplace product order is committed. */
  onMarketplaceOrderCreated: async (input: {
    orderId: string;
    buyerId: string;
    sellerId: string;
    storeName: string;
    total: number | string;
    currency: string;
  }): Promise<void> => {
    const events = [
      {
        userId: input.sellerId,
        type: NotificationType.MARKETPLACE_ORDER_NEW,
        title: 'طلب شراء جديد',
        body: `استلم متجرك طلب شراء جديد بقيمة ${input.total} ${input.currency}`,
        event: 'NEW',
      },
      {
        userId: input.buyerId,
        type: NotificationType.MARKETPLACE_ORDER_UPDATE,
        title: 'تم استلام طلبك',
        body: `استلم متجر "${input.storeName}" طلبك، ويمكنك متابعة حالته من التفاصيل`,
        event: 'CREATED',
      },
    ] as const;

    const results = await Promise.allSettled(
      events.map(async event => {
        if (!(await userAllowsPref(event.userId, 'storeUpdates'))) return;
        const data = { orderId: input.orderId, status: 'PENDING', event: event.event };
        await notificationsRepository.create({
          userId: event.userId,
          type: event.type,
          title: event.title,
          body: event.body,
          data,
        });
        void notificationDispatcher
          .pushUser(event.userId, {
            title: event.title,
            body: event.body,
            url: `/orders/${input.orderId}`,
            tag: `marketplace-order-${input.orderId}-${event.event.toLowerCase()}`,
            type: event.type,
          })
          .catch(error =>
            reportBackgroundFailure(
              'apps/api/src/modules/engagement/notifications/notifications.service.ts',
              error
            )
          );
      })
    );
    for (const result of results) {
      if (result.status === 'rejected') {
        reportBackgroundFailure(
          'apps/api/src/modules/engagement/notifications/notifications.service.ts',
          result.reason
        );
      }
    }
  },

  /** Notify the other party whenever a marketplace order changes state. */
  onMarketplaceOrderChanged: async (input: {
    orderId: string;
    buyerId: string;
    sellerId: string;
    actorId: string;
    status: string;
    storeName: string;
  }): Promise<void> => {
    const recipientId = input.actorId === input.buyerId ? input.sellerId : input.buyerId;
    if (!(await userAllowsPref(recipientId, 'storeUpdates'))) return;
    const statusCopy: Record<string, { title: string; label: string }> = {
      CONFIRMED: { title: 'تم تأكيد طلبك', label: 'تم تأكيد الطلب' },
      PROCESSING: { title: 'بدأ تجهيز الطلب', label: 'بدأ تجهيز الطلب' },
      SHIPPED: { title: 'تم شحن الطلب', label: 'تم شحن الطلب' },
      DELIVERED: { title: 'تم تسليم الطلب', label: 'تم تسليم الطلب' },
      CANCELLED: { title: 'تم إلغاء الطلب', label: 'تم إلغاء الطلب' },
    };
    const copy = statusCopy[input.status] ?? {
      title: 'تحديث طلب الشراء',
      label: 'تم تحديث حالة الطلب',
    };
    const buyerIsRecipient = recipientId === input.buyerId;
    const body = buyerIsRecipient
      ? `${copy.label} لدى متجر "${input.storeName}". افتح تفاصيل الطلب لمتابعته.`
      : `${copy.label} رقم ${input.orderId}. افتح تفاصيل الطلب لمراجعته.`;
    const data = { orderId: input.orderId, status: input.status, event: input.status };
    const type = NotificationType.MARKETPLACE_ORDER_UPDATE;
    await notificationsRepository.create({
      userId: recipientId,
      type,
      title: copy.title,
      body,
      data,
    });
    void notificationDispatcher
      .pushUser(recipientId, {
        title: copy.title,
        body,
        url: `/orders/${input.orderId}`,
        tag: `marketplace-order-${input.orderId}-${input.status.toLowerCase()}`,
        type,
      })
      .catch(error =>
        reportBackgroundFailure(
          'apps/api/src/modules/engagement/notifications/notifications.service.ts',
          error
        )
      );
  },
  /** Seller-facing lifecycle warning, emitted once per ad. */
  onAdExpiringSoon: async (
    userId: string,
    adId: string,
    adTitle: string,
    expiresAt: Date
  ): Promise<void> => {
    const title = 'إعلانك يقترب من الانتهاء';
    const body = `سينتهي إعلان "${adTitle}" خلال 7 أيام تقريبًا`;
    const data = { adId, expiresAt: expiresAt.toISOString(), event: 'expiring' };
    await notificationsRepository.create({ userId, type: 'AD_EXPIRING_SOON', title, body, data });
    void notificationDispatcher
      .pushUser(userId, {
        title,
        body,
        url: `/ads/${adId}`,
        tag: `ad-expiry-${adId}`,
        type: 'AD_EXPIRING_SOON',
      })
      .catch(error =>
        reportBackgroundFailure(
          'apps/api/src/modules/engagement/notifications/notifications.service.ts',
          error
        )
      );
  },

  /** Seller-facing terminal lifecycle event. */
  onAdExpired: async (userId: string, adId: string, adTitle: string): Promise<void> => {
    const title = 'انتهى إعلانك';
    const body = `انتهت مدة نشر "${adTitle}". يمكنك تجديده من إعلاناتك.`;
    const data = { adId, event: 'expired' };
    await notificationsRepository.create({ userId, type: 'AD_EXPIRED', title, body, data });
    void notificationDispatcher
      .pushUser(userId, {
        title,
        body,
        url: `/ads/${adId}`,
        tag: `ad-expired-${adId}`,
        type: 'AD_EXPIRED',
      })
      .catch(error =>
        reportBackgroundFailure(
          'apps/api/src/modules/engagement/notifications/notifications.service.ts',
          error
        )
      );
  },

  /** Moderation queue: every moderator/admin gets a durable in-app row and a push. */
  onModerationReportReceived: async (input: {
    reportId: string;
    targetType: string;
    targetId: string;
    targetLabel: string;
    autoHidden: boolean;
  }): Promise<{ count: number }> => {
    const moderators = await prisma.user.findMany({
      where: { role: { in: ['MODERATOR', 'ADMIN', 'SUPER_ADMIN'] } },
      select: { id: true },
    });
    const userIds = moderators.map(m => m.id);
    if (userIds.length === 0) return { count: 0 };
    const title = input.autoHidden ? 'تم إخفاء محتوى تلقائيًا' : 'بلاغ جديد يحتاج مراجعة';
    const body = `${input.targetLabel} تلقى بلاغًا جديدًا${input.autoHidden ? ' وتم إخفاؤه مؤقتًا' : ''}`;
    const data = {
      reportId: input.reportId,
      targetType: input.targetType,
      targetId: input.targetId,
    };
    void notificationDispatcher
      .pushUsers(userIds, {
        title,
        body,
        url: '/admin?tab=reports',
        tag: `report-${input.reportId}`,
        type: 'MODERATION_REPORT_RECEIVED',
      })
      .catch(error =>
        reportBackgroundFailure(
          'apps/api/src/modules/engagement/notifications/notifications.service.ts',
          error
        )
      );
    return notificationsRepository.createMany(
      userIds.map(userId => ({
        userId,
        type: 'MODERATION_REPORT_RECEIVED' as const,
        title,
        body,
        data,
      }))
    );
  },

  /** Report outcome for the reporter and, for ad reports, the affected owner. */
  onModerationDecision: async (input: {
    userIds: string[];
    reportId: string;
    targetType: string;
    targetId: string;
    status: string;
    targetTitle: string;
  }): Promise<{ count: number }> => {
    const resolved = input.status === 'RESOLVED';
    const title = resolved ? 'تمت مراجعة البلاغ' : 'تمت مراجعة البلاغ';
    const body = resolved
      ? `تم اتخاذ إجراء بشأن البلاغ المتعلق بـ"${input.targetTitle}"`
      : `تمت مراجعة البلاغ المتعلق بـ"${input.targetTitle}" دون إجراء نشر جديد`;
    const data = {
      reportId: input.reportId,
      targetType: input.targetType,
      targetId: input.targetId,
      status: input.status,
    };
    void notificationDispatcher
      .pushUsers(input.userIds, {
        title,
        body,
        url: '/notifications',
        tag: `moderation-${input.reportId}`,
        type: 'MODERATION_DECISION',
      })
      .catch(error =>
        reportBackgroundFailure(
          'apps/api/src/modules/engagement/notifications/notifications.service.ts',
          error
        )
      );
    return notificationsRepository.createMany(
      input.userIds.map(userId => ({
        userId,
        type: 'MODERATION_DECISION' as const,
        title,
        body,
        data,
      }))
    );
  },

  /** Social follow: notify a user that another user followed them. */
  onNewFollower: async (recipientUserId: string, followerUserId: string) => {
    if (!(await userAllowsPref(recipientUserId, 'followUpdates'))) return null;
    const follower = await prisma.user.findUnique({
      where: { id: followerUserId },
      select: { name: true },
    });
    if (!follower) return null;
    const title = 'متابع جديد';
    const body = `${follower.name} بدأ بمتابعتك`;
    return fanOutSameContentNotification(
      [recipientUserId],
      NotificationType.NEW_FOLLOWER,
      { title, body, data: { followerId: followerUserId } },
      `/profile/${followerUserId}`,
      `follow-${followerUserId}`,
      'followUpdates'
    );
  },

  /** Social follow: shared activity notification for followers of a target. */
  onFollowedActivity: async (
    userIds: string[],
    input: { title: string; body: string; data: Prisma.InputJsonValue; type?: NotificationType }
  ) =>
    fanOutSameContentNotification(
      userIds,
      input.type ?? NotificationType.FOLLOWED_USER_ACTIVITY,
      input,
      '/?feed=following',
      'followed-activity',
      'followUpdates'
    ),

  /** conversations.service.ts's sendMessage calls this after a message is created — notifies the OTHER party in the thread, never the sender. */
  onNewMessage: async (recipientUserId: string, conversationId: string, senderName: string) => {
    // Independent lookups: run in parallel (one round trip instead of two).
    const [conversationMute, allowsPref] = await Promise.all([
      prisma.conversationUserSetting.findUnique({
        where: { conversationId_userId: { conversationId, userId: recipientUserId } },
        select: { mutedUntil: true, deletedAt: true },
      }),
      userAllowsPref(recipientUserId, 'newMessage'),
    ]);
    if (
      conversationMute?.deletedAt ||
      (conversationMute?.mutedUntil && conversationMute.mutedUntil > new Date())
    )
      return null;
    if (!allowsPref) return null;
    const title = 'رسالة جديدة';
    const body = `${senderName} أرسل لك رسالة`;
    // The in-app row is written first: it carries the running count of
    // unread messages in this conversation (see createOrRefreshNewMessage),
    // which the push banner needs for its grouped copy. A failed row write
    // therefore no longer sends a push that points at nothing.
    const row = await notificationsRepository.createOrRefreshNewMessage({
      userId: recipientUserId,
      conversationId,
      title,
      body,
    });
    const count = unreadMessageCount(row.data);
    void notificationDispatcher
      .pushUser(recipientUserId, {
        title: count > 1 ? `${count} رسائل جديدة` : title,
        body: count > 1 ? `${count} رسائل من ${senderName}` : body,
        url: `/messages/${conversationId}`,
        tag: `conversation-${conversationId}`,
        urgent: true,
        type: 'NEW_MESSAGE',
      })
      .catch(error =>
        reportBackgroundFailure(
          'apps/api/src/modules/engagement/notifications/notifications.service.ts',
          error
        )
      );
    return row;
  },

  /** ads.service.ts's updateAd calls this after a price change on an ad
   * that has at least one favoriter — one notification per favoriter,
   * fanned out via createMany. */
  onFavoritedAdPriceChanged: (
    favoriterUserIds: FanOutRecipientSource,
    adId: string,
    adTitle: string,
    imageUrl?: string,
    idempotencySeed?: string
  ): Promise<{ count: number }> =>
    fanOutSameContentNotification(
      favoriterUserIds,
      'FAV_AD_PRICE_CHANGED',
      { title: 'تغيّر سعر إعلان في المفضلة', body: `تم تحديث سعر "${adTitle}"`, data: { adId } },
      `/ads/${adId}`,
      `ad-${adId}`,
      'favAdUpdated',
      imageUrl,
      idempotencySeed
    ),

  /** ads.service.ts's updateAd calls this after an ACTIVE -> SOLD
   * transition on an ad that has at least one favoriter — same
   * one-row-per-favoriter fan-out shape as onFavoritedAdPriceChanged,
   * just keyed by the SOLD transition instead of a price change (and
   * fired from the same justSold block that already handles the
   * SellerProfile stat bump, guarded the same way: only on that exact
   * transition, never re-fired on a later no-op update). */
  onFavoritedAdSold: (
    favoriterUserIds: FanOutRecipientSource,
    adId: string,
    adTitle: string,
    imageUrl?: string,
    idempotencySeed?: string
  ): Promise<{ count: number }> =>
    fanOutSameContentNotification(
      favoriterUserIds,
      'FAV_AD_SOLD',
      { title: 'تم بيع إعلان في المفضلة', body: `تم بيع "${adTitle}"`, data: { adId } },
      `/ads/${adId}`,
      `ad-${adId}`,
      'favAdUpdated',
      imageUrl,
      idempotencySeed
    ),

  /** Legacy saved-searches.service.ts direct-dispatch helpers call this
   * after finding every SavedSearch a newly created ad/product/service listing
   * matches. Normal publishing now writes a transactional outbox scan event;
   * Go creates the same per-search durable notification and push intents —
   * one notification
   * per (user, savedSearch) match, fanned out via createMany. A user
   * with two saved searches that both match the same entity gets two
   * notifications, one per search, since each carries a different
   * savedSearchId/label context ("your search 'iPhone in Deir al-Balah'
   * matched a new ad" reads differently from "your search 'used
   * laptops under 500' matched a new ad" even for the same underlying
   * ad) — the same one-row-per-recipient shape as
   * onFavoritedAdPriceChanged, just keyed by search match instead of
   * favorite, and NOT folded into fanOutSameContentNotification because
   * the push/notification content genuinely differs per recipient here
   * (each needs its own savedSearchId/label), unlike that helper's
   * single-shared-content assumption.
   *
   * PLATFORM-WIDE-01: `entity` replaces the old (adId, adTitle) pair so
   * this one function serves all three saved-search types — the
   * link/wording only depends on entity.type, everything else about the
   * fan-out is identical regardless of what kind of listing matched.
   * `data` keeps the old `adId` key for type 'ad' (existing clients/
   * notification-history UI already read that key) and adds
   * productId/listingId for the other two types rather than a generic
   * `entityId`, so a notification's `data` shape stays self-describing
   * without needing `type` cross-referenced to know which key to
   * read. */
  onSavedSearchMatched: async (
    matches: { userId: string; savedSearchId: string; label: string }[],
    entity: { type: 'ad' | 'product' | 'service'; id: string; title: string }
  ): Promise<{ count: number }> => {
    if (matches.length === 0) return { count: 0 };
    // Bound preference queries and push bursts for broad search matches.
    const allowedIds = new Set<string>();
    const distinctUserIds = Array.from(new Set(matches.map(match => match.userId)));
    for (let offset = 0; offset < distinctUserIds.length; offset += NOTIFICATION_FAN_OUT_BATCH_SIZE) {
      const allowed = await filterUserIdsByPref(
        distinctUserIds.slice(offset, offset + NOTIFICATION_FAN_OUT_BATCH_SIZE),
        'savedSearch'
      );
      for (const id of allowed) allowedIds.add(id);
    }
    matches = matches.filter(match => allowedIds.has(match.userId));
    if (matches.length === 0) return { count: 0 };

    const { url, entityData, title } = ((): {
      url: string;
      entityData: Record<string, string>;
      title: string;
    } => {
      switch (entity.type) {
        case 'product':
          return {
            url: `/products/${entity.id}`,
            entityData: { productId: entity.id },
            title: 'منتج جديد يطابق بحثك المحفوظ',
          };
        case 'service':
          return {
            // ROUTE-FIX-01: was /service-listings/:id — no such frontend page (404).
            url: `/services/${entity.id}`,
            entityData: { listingId: entity.id },
            title: 'خدمة جديدة تطابق بحثك المحفوظ',
          };
        case 'ad':
        default:
          return {
            url: `/ads/${entity.id}`,
            entityData: { adId: entity.id },
            title: 'إعلان جديد يطابق بحثك المحفوظ',
          };
      }
    })();

    // FIX PWA-PUSH-01: one push per match, same one-row-per-recipient
    // reasoning as the in-app notification below — a user with two
    // matching saved searches gets two pushes, each naming its own
    // search label, not one generic push. AUDIT-FIX 2.1: safe to leave
    // un-awaited, same reasoning as fanOutSameContentNotification above.
    // FIX NOTIF-PUSH-CATCH: every other fire-and-forget push call in
    // this file terminates with .catch(() => {}) — this one did not,
    // so a rejection from any of the notifyUser promises would surface
    // as an unhandled rejection at the process level (Node 15+ warns;
    // some deployments configure it to crash). Same contract as the
    // other handlers: push failure must never affect the notification
    // row we are about to write.
    let totalCreated = 0;
    for (let offset = 0; offset < matches.length; offset += NOTIFICATION_FAN_OUT_BATCH_SIZE) {
      const batch = matches.slice(offset, offset + NOTIFICATION_FAN_OUT_BATCH_SIZE);
      const notificationInputs = batch.map(({ userId, savedSearchId, label }) => ({
        userId,
        type: 'SAVED_SEARCH_MATCH' as const,
        title,
        body: `"${entity.title}" يطابق بحثك المحفوظ "${label}"`,
        data: { ...entityData, savedSearchId },
      }));
      totalCreated += (await notificationsRepository.createMany(notificationInputs)).count;
      // Persist first, then send this page's push work and wait before the
      // next page. One 500-match group is the maximum in-flight fan-out.
      await Promise.all(
        batch.map(({ userId, savedSearchId, label }) =>
          notificationDispatcher.pushUser(userId, {
            title,
            body: `"${entity.title}" يطابق بحثك المحفوظ "${label}"`,
            url,
            tag: `saved-search-${savedSearchId}`,
            type: 'SAVED_SEARCH_MATCH',
          })
        )
      ).catch(error =>
        reportBackgroundFailure(
          'apps/api/src/modules/engagement/notifications/notifications.service.ts',
          error
        )
      );
    }
    return { count: totalCreated };
  },

  /** products.service.ts's createProduct calls this after a new product
   * is published — one notification per store follower, fanned out via
   * createMany. Same shape as onFavoritedAdPriceChanged, just keyed by
   * store follow instead of ad favorite. */
  onStoreNewProduct: (
    followerUserIds: FanOutRecipientSource,
    storeId: string,
    storeName: string,
    productName: string
  ): Promise<{ count: number }> =>
    fanOutSameContentNotification(
      followerUserIds,
      'STORE_NEW_PRODUCT',
      {
        title: 'منتج جديد',
        body: `متجر "${storeName}" أضاف منتجًا جديدًا: ${productName}`,
        data: { storeId },
      },
      `/stores/${storeId}`,
      `store-${storeId}`,
      'storeUpdates'
    ),

  /** myPromotionsExpiring.ts's processStarted calls this alongside (not
   * instead of) the existing owner-facing PROMOTION_STATUS_CHANGE
   * notification, on the same SCHEDULED -> ACTIVE transition — one
   * notification per store follower. See STORE_PROMOTION_STARTED's
   * schema.prisma doc comment for why this is a separate type from
   * that one. */
  onStorePromotionStarted: (
    followerUserIds: FanOutRecipientSource,
    storeId: string,
    productName: string,
    promotionTitle: string,
    promotionId: string,
    productId: string
  ): Promise<{ count: number }> =>
    fanOutSameContentNotification(
      followerUserIds,
      'STORE_PROMOTION_STARTED',
      {
        title: 'عرض جديد',
        body: `عرض جديد على "${productName}": ${promotionTitle}`,
        data: { storeId, promotionId, productId },
      },
      `/products/${productId}`,
      `store-promotion-${promotionId}`,
      'storeUpdates'
    ),

  /** products.service.ts's updateProduct calls this after an
   * OUT_OF_STOCK -> (IN_STOCK | LIMITED) transition — one notification
   * per store follower. See STORE_PRODUCT_RESTOCKED's schema.prisma doc
   * comment for why followers (not a per-product wishlist) are the
   * audience for this first cut. Links to the store page, not a
   * product detail page — there is no public /products/:id route in
   * this frontend (only /my-store/products/:id/edit, owner-only), same
   * constraint onStorePromotionStarted above is already working within. */
  onStoreProductRestocked: (
    followerUserIds: FanOutRecipientSource,
    storeId: string,
    productId: string,
    productName: string
  ): Promise<{ count: number }> =>
    fanOutSameContentNotification(
      followerUserIds,
      'STORE_PRODUCT_RESTOCKED',
      {
        title: 'عودة للمخزون',
        body: `عاد المنتج "${productName}" للمخزون`,
        data: { storeId, productId },
      },
      `/products/${productId}`,
      `store-restock-${productId}`,
      'storeUpdates'
    ),

  /** store-members.service.ts's inviteMember calls this after a
   * PENDING member row is created — notifies the invited user. FIX
   * (audit #21): was TODO'd, never actually implemented. */
  onStoreMemberInvited: async (
    targetUserId: string,
    storeId: string,
    memberId: string,
    storeName: string
  ) => {
    if (!(await userAllowsPref(targetUserId, 'storeUpdates'))) return null;
    const title = 'دعوة انضمام لمتجر';
    const body = `تمت دعوتك للانضمام إلى فريق متجر "${storeName}"`;
    void notificationDispatcher
      .pushUser(targetUserId, {
        title,
        body,
        url: '/my-store?tab=members',
        tag: `store-invite-${memberId}`,
        type: 'STORE_MEMBER_INVITED',
      })
      .catch(error =>
        reportBackgroundFailure(
          'apps/api/src/modules/engagement/notifications/notifications.service.ts',
          error
        )
      );
    return notificationsRepository.create({
      userId: targetUserId,
      type: 'STORE_MEMBER_INVITED',
      title,
      body,
      data: { storeId, memberId },
    });
  },

  /** Open Requests: customer receives a new offer on their request. */
  onNewRequestOffer: async (
    customerId: string,
    requestId: string,
    offerId: string,
    offererName: string,
    requestTitle: string
  ) => {
    if (!(await userAllowsPref(customerId, 'serviceQuotes'))) return null;
    const title = 'عرض جديد على طلبك';
    const body = `${offererName} أرسل عرضًا على طلبك "${requestTitle}"`;
    void notificationDispatcher
      .pushUser(customerId, {
        title,
        body,
        url: `/requests/${requestId}`,
        tag: `request-${requestId}`,
        type: 'NEW_REQUEST_OFFER',
      })
      .catch(error =>
        reportBackgroundFailure(
          'apps/api/src/modules/engagement/notifications/notifications.service.ts',
          error
        )
      );
    return notificationsRepository.create({
      userId: customerId,
      type: 'NEW_REQUEST_OFFER',
      title,
      body,
      data: { requestId, offerId },
    });
  },

  /** Open Requests: offerer is notified their offer was accepted. */
  onRequestOfferAccepted: async (
    offererUserId: string,
    requestId: string,
    offerId: string,
    requestTitle: string
  ) => {
    if (!(await userAllowsPref(offererUserId, 'serviceQuotes'))) return null;
    const title = 'تم قبول عرضك';
    const body = `تم قبول عرضك على طلب "${requestTitle}"`;
    void notificationDispatcher
      .pushUser(offererUserId, {
        title,
        body,
        url: `/requests/${requestId}`,
        tag: `request-${requestId}`,
        type: 'REQUEST_OFFER_ACCEPTED',
      })
      .catch(error =>
        reportBackgroundFailure(
          'apps/api/src/modules/engagement/notifications/notifications.service.ts',
          error
        )
      );
    return notificationsRepository.create({
      userId: offererUserId,
      type: 'REQUEST_OFFER_ACCEPTED',
      title,
      body,
      data: { requestId, offerId },
    });
  },

  /** Provider is notified a customer opened a request on their listing. */
  onServiceRequestCreated: async (
    providerUserId: string,
    requestId: string,
    listingTitle: string,
    customerId: string
  ) => {
    if (!(await userAllowsPref(providerUserId, 'serviceQuotes'))) return null;
    const customerName =
      (await prisma.user.findUnique({ where: { id: customerId }, select: { name: true } }))?.name ??
      'عميل';
    const title = 'طلب خدمة جديد';
    const body = `${customerName} أرسل طلبًا على "${listingTitle}"`;
    void notificationDispatcher
      .pushUser(providerUserId, {
        title,
        body,
        url: `/service-requests/${requestId}`,
        tag: `service-request-${requestId}`,
        type: 'SERVICE_REQUEST_NEW',
      })
      .catch(error =>
        reportBackgroundFailure(
          'apps/api/src/modules/engagement/notifications/notifications.service.ts',
          error
        )
      );
    return notificationsRepository.create({
      userId: providerUserId,
      type: 'SERVICE_REQUEST_NEW',
      title,
      body,
      data: { requestId },
    });
  },

  /** The OTHER party (not the actor) is told the request changed state.
   * Statuses without copy for that recipient (e.g. a customer never
   * receives "PENDING") are skipped silently. */
  onServiceRequestStatusChanged: async (
    recipientUserId: string,
    recipientRole: ServiceRequestActor,
    requestId: string,
    listingTitle: string,
    status: string
  ) => {
    const copy = SERVICE_REQUEST_COPY[status]?.[recipientRole];
    if (!copy) return null;
    if (!(await userAllowsPref(recipientUserId, 'serviceQuotes'))) return null;
    const title = copy.title;
    const body = copy.body(listingTitle);
    void notificationDispatcher
      .pushUser(recipientUserId, {
        title,
        body,
        url: `/service-requests/${requestId}`,
        tag: `service-request-${requestId}`,
        type: 'SERVICE_REQUEST_UPDATE',
      })
      .catch(error =>
        reportBackgroundFailure(
          'apps/api/src/modules/engagement/notifications/notifications.service.ts',
          error
        )
      );
    return notificationsRepository.create({
      userId: recipientUserId,
      type: 'SERVICE_REQUEST_UPDATE',
      title,
      body,
      data: { requestId, status },
    });
  },

  /** FIX SR-EXPIRY (audit H4): customer is told their unanswered request
   * was closed automatically. Reuses the SERVICE_REQUEST_UPDATE type and
   * the `serviceQuotes` preference, same as every other request update. */
  /** FIX SR-EXPIRY-SIG (audit H4): ttlDays is interpolated into the body. */
  onServiceRequestExpired: async (
    customerUserId: string,
    requestId: string,
    listingTitle: string,
    ttlDays: number
  ) => {
    if (!(await userAllowsPref(customerUserId, 'serviceQuotes'))) return null;
    const title = 'انتهت مهلة طلبك';
    // FIX SR-EXPIRY-BODY (audit H4): no hardcoded 7 — follows the TTL constant.
    const body = `لم يردّ مقدم الخدمة على طلبك "${listingTitle}" خلال ${ttlDays} أيام فتم إغلاقه — يمكنك تقديم طلب جديد أو اختيار مقدم خدمة آخر`;
    void notificationDispatcher
      .pushUser(customerUserId, {
        title,
        body,
        url: `/service-requests/${requestId}`,
        tag: `service-request-${requestId}`,
        type: 'SERVICE_REQUEST_UPDATE',
      })
      .catch(error =>
        reportBackgroundFailure(
          'apps/api/src/modules/engagement/notifications/notifications.service.ts',
          error
        )
      );
    return notificationsRepository.create({
      userId: customerUserId,
      type: 'SERVICE_REQUEST_UPDATE',
      title,
      body,
      // FIX SR-EXPIRY-DATA (audit H4): the row itself is EXPIRED now.
      data: { requestId, status: 'EXPIRED' },
    });
  },

  /** Notify the other party about an appointment lifecycle transition. */
  onAppointmentChanged: async (
    recipientUserId: string,
    requestId: string,
    listingTitle: string,
    kind: 'booked' | 'cancelled' | 'completed' | 'no_show',
    scheduledStart: Date,
    recipientRole: 'customer' | 'provider' = 'customer',
    appointmentId?: string
  ) => {
    if (!(await userAllowsPref(recipientUserId, 'serviceQuotes'))) return null;
    const when = formatGazaDateTime(scheduledStart);
    const copyByRole = {
      customer: {
        booked: { title: 'تم حجز موعد', body: `تم تحديد موعد لطلبك "${listingTitle}" — ${when}` },
        cancelled: {
          title: 'تم إلغاء الموعد',
          body: `أُلغي الموعد المحدد لطلبك "${listingTitle}" (${when})`,
        },
        completed: {
          title: 'اكتمل الموعد',
          body: `أكد مقدم الخدمة إتمام موعد طلبك "${listingTitle}" (${when})`,
        },
        no_show: {
          title: 'تم تسجيل عدم الحضور',
          body: `سجّل مقدم الخدمة عدم حضورك لموعد "${listingTitle}" (${when})`,
        },
      },
      provider: {
        booked: {
          title: 'حجز العميل موعدًا',
          body: `حدد العميل موعدًا لطلب الخدمة "${listingTitle}" — ${when}`,
        },
        cancelled: {
          title: 'ألغى العميل الموعد',
          body: `ألغى العميل الموعد المرتبط بطلب الخدمة "${listingTitle}" (${when})`,
        },
        completed: {
          title: 'تم تحديث الموعد',
          body: `تم تحديث موعد الخدمة "${listingTitle}" إلى مكتمل (${when})`,
        },
        no_show: {
          title: 'تم تسجيل عدم الحضور',
          body: `تم تسجيل عدم حضور العميل لموعد "${listingTitle}" (${when})`,
        },
      },
    } as const;
    const copy = copyByRole[recipientRole][kind];
    const { title, body } = copy;
    const eventTag = appointmentId
      ? `appointment-${appointmentId}-${kind}`
      : `service-request-${requestId}-${kind}`;
    void notificationDispatcher
      .pushUser(recipientUserId, {
        title,
        body,
        url: `/service-requests/${requestId}`,
        tag: eventTag,
        type: 'APPOINTMENT_UPDATE',
      })
      .catch(error =>
        reportBackgroundFailure(
          'apps/api/src/modules/engagement/notifications/notifications.service.ts',
          error
        )
      );
    return notificationsRepository.create({
      userId: recipientUserId,
      type: 'APPOINTMENT_UPDATE',
      title,
      body,
      data: { requestId, ...(appointmentId ? { appointmentId } : {}), status: kind.toUpperCase() },
    });
  },

  /** Customer reminder before a SCHEDULED appointment (sent once by appointmentReminders.ts). */
  onAppointmentReminder: async (
    recipientUserId: string,
    requestId: string,
    listingTitle: string,
    scheduledStart: Date,
    appointmentId: string
  ) => {
    if (!(await userAllowsPref(recipientUserId, 'serviceQuotes'))) return null;
    const title = 'تذكير بموعدك';
    const body = `موعدك لخدمة "${listingTitle}" — ${formatGazaDateTime(scheduledStart)}`;
    void notificationDispatcher
      .pushUser(recipientUserId, {
        title,
        body,
        url: `/service-requests/${requestId}`,
        tag: `appointment-${appointmentId}-reminder`,
        type: 'APPOINTMENT_UPDATE',
      })
      .catch(error =>
        reportBackgroundFailure(
          'apps/api/src/modules/engagement/notifications/notifications.service.ts',
          error
        )
      );
    return notificationsRepository.create({
      userId: recipientUserId,
      type: 'APPOINTMENT_UPDATE',
      title,
      body,
      data: { requestId, appointmentId, status: 'REMINDER' },
    });
  },

  /** Asks the customer to rate a COMPLETED appointment (sent once by appointmentReminders.ts). */
  onServiceReviewRequest: async (
    recipientUserId: string,
    requestId: string,
    listingTitle: string,
    appointmentId: string
  ) => {
    if (!(await userAllowsPref(recipientUserId, 'serviceQuotes'))) return null;
    const title = 'قيّم الخدمة';
    const body = `كيف كانت تجربتك مع "${listingTitle}"؟ شاركنا تقييمك`;
    void notificationDispatcher
      .pushUser(recipientUserId, {
        title,
        body,
        url: `/service-requests/${requestId}`,
        tag: `appointment-${appointmentId}-review`,
        type: 'APPOINTMENT_UPDATE',
      })
      .catch(error =>
        reportBackgroundFailure(
          'apps/api/src/modules/engagement/notifications/notifications.service.ts',
          error
        )
      );
    return notificationsRepository.create({
      userId: recipientUserId,
      type: 'APPOINTMENT_UPDATE',
      title,
      body,
      data: { requestId, appointmentId, status: 'REVIEW_REQUEST' },
    });
  },
};
