/**
 * outbox.worker unit coverage (coverage batch 10) — the notification-fan-out
 * event types: marketplace orders, saved-search matches and scans, followed
 * activity, and the shared post-commit publisher.
 */
import { processOutboxBatch } from '../../src/shared/outbox/outbox.worker';
import { prisma } from '../../src/config/prisma';
import { notificationDispatcher } from '../../src/shared/notifications/notificationDispatcher';
import { getGoWorkerBaseUrl, getGoWorkerToken } from '../../src/shared/go-worker/goWorkerConfig';
import { logger } from '../../src/shared/observability/logger';

jest.mock('../../src/config/prisma', () => ({
  prisma: {
    $queryRaw: jest.fn(),
    $transaction: jest.fn(),
    outboxEvent: { findUnique: jest.fn(), updateMany: jest.fn() },
    notification: { findMany: jest.fn() },
  },
}));
jest.mock('../../src/config/env', () => ({
  env: { webPush: { isConfigured: false }, fcm: { isConfigured: false } },
}));
jest.mock('../../src/shared/observability/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn() },
}));
jest.mock('../../src/shared/notifications/notificationDispatcher', () => ({
  notificationDispatcher: { publishCreatedStrict: jest.fn().mockResolvedValue(undefined) },
}));
jest.mock('../../src/shared/notifications/pushService', () => ({ pushService: {} }));
jest.mock('../../src/shared/notifications/pushSubscriptionsRepository', () => ({
  pushSubscriptionsRepository: {},
}));
jest.mock('../../src/shared/notifications/fcmDeviceTokensRepository', () => ({
  fcmDeviceTokensRepository: {},
}));
jest.mock('../../src/shared/notifications/fcmPushService', () => ({ fcmPushService: {} }));
jest.mock('../../src/shared/go-worker/fcmPush', () => ({
  isGoWorkerFcmPushEnabled: jest.fn().mockReturnValue(false),
  sendFcmTargetViaGo: jest.fn(),
}));
jest.mock('../../src/shared/cache/swrCache', () => ({ bumpGeneration: jest.fn() }));
jest.mock('../../src/shared/cache/edgePurge', () => ({ deliverEdgePurgeTags: jest.fn() }));
jest.mock('../../src/modules/discovery/home/home.cache.keys', () => ({
  withHomeInvalidationDependents: jest.fn((value: string[] | undefined) => value ?? []),
}));
jest.mock('../../src/shared/go-worker/goWorkerConfig', () => ({
  getGoWorkerBaseUrl: jest.fn().mockReturnValue(null),
  getGoWorkerToken: jest.fn().mockReturnValue(null),
}));
jest.mock('../../src/shared/search/searchTextMatch', () => ({
  matchesSearchQuery: jest.fn().mockReturnValue(true),
}));

const queryRaw = prisma.$queryRaw as jest.Mock;
const transaction = prisma.$transaction as jest.Mock;
const findUnique = prisma.outboxEvent.findUnique as jest.Mock;
const updateMany = prisma.outboxEvent.updateMany as jest.Mock;
const notificationFindMany = prisma.notification.findMany as jest.Mock;
const publishStrict = notificationDispatcher.publishCreatedStrict as jest.Mock;
const baseUrl = getGoWorkerBaseUrl as jest.Mock;
const token = getGoWorkerToken as jest.Mock;

const followersRows = { rows: [] as Array<{ followerId: string }> };
const tx = {
  $queryRaw: jest.fn((strings: TemplateStringsArray) => {
    const sql = strings.join(' ');
    if (sql.includes('pg_try_advisory_xact_lock')) return Promise.resolve([{ locked: true }]);
    if (sql.includes('FROM "follows"')) return Promise.resolve(followersRows.rows);
    return Promise.resolve([]);
  }),
  $executeRaw: jest.fn(),
  outboxEvent: {
    updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    findFirst: jest.fn(),
  },
  user: { findMany: jest.fn().mockResolvedValue([]) },
  userActivity: { createMany: jest.fn() },
  notification: { createManyAndReturn: jest.fn().mockResolvedValue([]) },
  notificationPushDispatch: { createMany: jest.fn().mockResolvedValue({ count: 0 }) },
  savedSearch: { findMany: jest.fn().mockResolvedValue([]), updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
};

const WORKER = 'worker-test';
const fetchMock = jest.fn();

/** State the post-commit publisher reads for a freshly committed event. */
const committedState = () => ({
  processedAt: new Date(),
  notificationsPublishedAt: null,
  lockedBy: WORKER,
  notificationFanoutCursor: null,
  notificationFanoutDeadLetterAt: null,
});

/** Let the post-commit publisher find one notification row and acknowledge. */
const expectPublication = async (label: string) => {
  await Promise.resolve();
  expect(publishStrict).toHaveBeenCalledWith(
    [expect.objectContaining({ id: 'n1' })],
    expect.stringContaining(label)
  );
  expect(updateMany).toHaveBeenCalled();
};

beforeEach(() => {
  jest.clearAllMocks();
  (global as { fetch?: unknown }).fetch = fetchMock;
  delete process.env.GO_WORKER_OUTBOX_PRIMARY_ENABLED;
  baseUrl.mockReturnValue(null);
  token.mockReturnValue(null);
  followersRows.rows = [];
  tx.user.findMany.mockResolvedValue([]);
  tx.notification.createManyAndReturn.mockResolvedValue([]);
  tx.outboxEvent.findFirst.mockReset();
  tx.savedSearch.findMany.mockResolvedValue([]);
  transaction.mockImplementation((callback: (txArg: typeof tx) => unknown) => callback(tx));
  findUnique.mockResolvedValue(committedState());
  updateMany.mockResolvedValue({ count: 1 });
  notificationFindMany.mockResolvedValue([
    { id: 'n1', idempotencyKey: 'outbox:e1:r:u1', userId: 'u1', type: 'T', title: 't', body: 'b', data: null },
  ]);
});

describe('MARKETPLACE_ORDER_NOTIFICATION', () => {
  const orderEvent = (over: Record<string, unknown> = {}) => ({
    id: 'e1',
    eventType: 'MARKETPLACE_ORDER_NOTIFICATION',
    idempotencyKey: 'key-1',
    attempts: 1,
    payload: {
      event: 'CREATED',
      orderId: 'o1',
      buyerId: 'buyer1',
      sellerId: 'seller1',
      storeName: 'متجر الاختبار',
      total: '120',
      currency: 'ILS',
      status: 'PENDING',
    },
    ...over,
  });

  it('notifies the seller and the buyer on creation, then publishes post-commit', async () => {
    queryRaw.mockResolvedValueOnce([orderEvent()]);
    tx.user.findMany.mockResolvedValueOnce([
      { id: 'seller1', notificationPreferences: { storeUpdates: true } },
      { id: 'buyer1', notificationPreferences: { storeUpdates: true } },
    ]);
    tx.notification.createManyAndReturn.mockResolvedValueOnce([
      { id: 'n1', userId: 'seller1', type: 'MARKETPLACE_ORDER_NEW', title: 't', body: 'b', data: {} },
      { id: 'n2', userId: 'buyer1', type: 'MARKETPLACE_ORDER_UPDATE', title: 't', body: 'b', data: {} },
    ]);
    await expect(processOutboxBatch(WORKER)).resolves.toBe(1);

    const data = tx.notification.createManyAndReturn.mock.calls[0][0].data;
    expect(data.map((row: { userId: string }) => row.userId)).toEqual(['seller1', 'buyer1']);
    expect(data[0].idempotencyKey).toBe('outbox:e1:recipient:seller1');
    expect(tx.notificationPushDispatch.createMany).toHaveBeenCalledTimes(1);
    await expectPublication('Marketplace-order');
  });

  it('routes a status change to the buyer when the seller acted, and vice versa', async () => {
    queryRaw.mockResolvedValueOnce([
      orderEvent({
        payload: {
          event: 'STATUS_CHANGED',
          orderId: 'o1',
          buyerId: 'buyer1',
          sellerId: 'seller1',
          actorId: 'seller1',
          storeName: 'متجر الاختبار',
          status: 'SHIPPED',
        },
      }),
    ]);
    tx.user.findMany.mockResolvedValueOnce([{ id: 'buyer1', notificationPreferences: { storeUpdates: true } }]);
    tx.notification.createManyAndReturn.mockResolvedValueOnce([
      { id: 'n1', userId: 'buyer1', type: 'MARKETPLACE_ORDER_UPDATE', title: 't', body: 'b', data: {} },
    ]);
    await expect(processOutboxBatch(WORKER)).resolves.toBe(1);
    const data = tx.notification.createManyAndReturn.mock.calls[0][0].data;
    expect(data).toHaveLength(1);
    expect(data[0].userId).toBe('buyer1');
    expect(data[0].title).toBe('تم شحن الطلب');
  });

  it('falls back to the generic copy for an unknown status', async () => {
    queryRaw.mockResolvedValueOnce([
      orderEvent({
        payload: {
          event: 'STATUS_CHANGED',
          orderId: 'o1',
          buyerId: 'buyer1',
          sellerId: 'seller1',
          actorId: 'buyer1',
          storeName: 'متجر الاختبار',
          status: 'REFUNDED',
        },
      }),
    ]);
    tx.user.findMany.mockResolvedValueOnce([{ id: 'seller1', notificationPreferences: { storeUpdates: true } }]);
    await expect(processOutboxBatch(WORKER)).resolves.toBe(1);
    const data = tx.notification.createManyAndReturn.mock.calls[0][0].data;
    expect(data[0].userId).toBe('seller1'); // the buyer acted, so the seller is notified
    expect(data[0].title).toBe('تحديث طلب الشراء');
  });

  it('skips recipients who opted out of store updates but still acknowledges', async () => {
    queryRaw.mockResolvedValueOnce([orderEvent()]);
    tx.user.findMany.mockResolvedValueOnce([
      { id: 'seller1', notificationPreferences: { storeUpdates: false } },
      { id: 'buyer1', notificationPreferences: { storeUpdates: false } },
    ]);
    await expect(processOutboxBatch(WORKER)).resolves.toBe(1);
    expect(tx.notification.createManyAndReturn).not.toHaveBeenCalled();
    expect(tx.notificationPushDispatch.createMany).not.toHaveBeenCalled();
    expect(tx.outboxEvent.updateMany).toHaveBeenCalledTimes(1);
    await expectPublication('Marketplace-order');
  });
});

describe('SAVED_SEARCH_MATCH_NOTIFICATION', () => {
  const matchEvent = () => ({
    id: 'e1',
    eventType: 'SAVED_SEARCH_MATCH_NOTIFICATION',
    idempotencyKey: 'key-1',
    attempts: 1,
    payload: {
      adId: 'ad1',
      adTitle: 'آيفون 13',
      matches: [
        { userId: 'u1', savedSearchId: 'ss1', label: 'آيفون' },
        { userId: 'u2', savedSearchId: 'ss2', label: 'هواتف' },
      ],
    },
  });

  it('notifies only opted-in searchers and stamps lastNotifiedAt on every match', async () => {
    queryRaw.mockResolvedValueOnce([matchEvent()]);
    tx.user.findMany.mockResolvedValueOnce([
      { id: 'u1', notificationPreferences: { savedSearch: true } },
      { id: 'u2', notificationPreferences: { savedSearch: false } },
    ]);
    tx.notification.createManyAndReturn.mockResolvedValueOnce([
      { id: 'n1', userId: 'u1', type: 'SAVED_SEARCH_MATCH', title: 't', body: 'b', data: { adId: 'ad1', savedSearchId: 'ss1' } },
    ]);
    await expect(processOutboxBatch(WORKER)).resolves.toBe(1);

    const data = tx.notification.createManyAndReturn.mock.calls[0][0].data;
    expect(data).toHaveLength(1);
    expect(data[0].userId).toBe('u1');
    expect(data[0].idempotencyKey).toBe('outbox:e1:saved-search:ss1:recipient:u1');
    expect(tx.notificationPushDispatch.createMany).toHaveBeenCalledTimes(1);
    const pushRows = tx.notificationPushDispatch.createMany.mock.calls[0][0].data;
    expect(pushRows[0].payload.url).toBe('/ads/ad1');
    expect(pushRows[0].payload.tag).toBe('saved-search-ss1');
    // Both searches are marked as considered, including the opted-out one.
    expect(tx.savedSearch.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.savedSearch.updateMany.mock.calls[0][0].where.id.in).toEqual(['ss1', 'ss2']);
    await expectPublication('Saved-search');
  });

  it('rejects a malformed payload and persists a retry', async () => {
    queryRaw.mockResolvedValueOnce([{ ...matchEvent(), payload: { adId: 'ad1' } }]);
    findUnique.mockReset();
    findUnique.mockResolvedValueOnce({ processedAt: null, notificationsPublishedAt: null, lockedBy: WORKER, notificationFanoutAttempts: 0 });
    queryRaw.mockResolvedValueOnce([{ id: 'e1' }]); // markRetry
    await expect(processOutboxBatch(WORKER)).resolves.toBe(1);
    expect(logger.error).toHaveBeenCalledWith(
      'Outbox event processing failed; retry persisted',
      expect.objectContaining({ eventId: 'e1' })
    );
  });
});

describe('SAVED_SEARCH_MATCH_SCAN', () => {
  const scanEvent = (over: Record<string, unknown> = {}) => ({
    id: 'e1',
    eventType: 'SAVED_SEARCH_MATCH_SCAN',
    idempotencyKey: 'key-1',
    attempts: 1,
    payload: {
      ownerUserId: 'owner1',
      entityType: 'AD',
      entityId: 'ad1',
      entityTitle: 'آيفون 13',
      snapshotAt: '2026-12-01T00:00:00.000Z',
      cursor: null,
    },
    ...over,
  });

  const scanPayloadOf = (event: Record<string, unknown>) => event.payload;

  it('scans one page, notifies the matching opted-in searcher, and completes', async () => {
    queryRaw.mockResolvedValueOnce([scanEvent()]);
    tx.outboxEvent.findFirst.mockResolvedValueOnce({ payload: scanPayloadOf(scanEvent()) });
    tx.savedSearch.findMany.mockResolvedValueOnce([
      { id: 'ss1', userId: 'u1', label: 'آيفون', filters: { q: 'آيفون' } },
      { id: 'ss2', userId: 'owner1', label: 'هاتفي', filters: { q: 'آيفون' } }, // owner is excluded
    ]);
    tx.user.findMany.mockResolvedValueOnce([{ id: 'u1', notificationPreferences: { savedSearch: true } }]);
    tx.notification.createManyAndReturn.mockResolvedValueOnce([
      { id: 'n1', userId: 'u1', type: 'SAVED_SEARCH_MATCH', title: 't', body: 'b', data: { adId: 'ad1', savedSearchId: 'ss1' } },
    ]);
    await expect(processOutboxBatch(WORKER)).resolves.toBe(1);

    expect(tx.notification.createManyAndReturn).toHaveBeenCalledTimes(1);
    const data = tx.notification.createManyAndReturn.mock.calls[0][0].data;
    expect(data[0].title).toBe('إعلان جديد يطابق بحثك المحفوظ');
    expect(data[0].data).toEqual({ adId: 'ad1', savedSearchId: 'ss1' });
    // Final checkpoint marks the event processed and keeps it leased for publication.
    const ackArgs = tx.outboxEvent.updateMany.mock.calls.at(-1)[0];
    expect(ackArgs.data.processedAt).toBeInstanceOf(Date);
    await expectPublication('Saved-search scan');
  });

  it('uses the product and service titles for those entity types', async () => {
    for (const [entityType, filterType, title] of [
      ['PRODUCT', 'products', 'منتج جديد يطابق بحثك المحفوظ'],
      ['SERVICE_LISTING', 'services', 'خدمة جديدة تطابق بحثك المحفوظ'],
    ] as const) {
      jest.clearAllMocks();
      findUnique.mockResolvedValue(committedState());
      updateMany.mockResolvedValue({ count: 1 });
      notificationFindMany.mockResolvedValue([]);
      const event = scanEvent({
        payload: {
          ownerUserId: 'owner1',
          entityType,
          entityId: 'x1',
          entityTitle: 'شيء',
          snapshotAt: '2026-12-01T00:00:00.000Z',
          cursor: null,
        },
      });
      queryRaw.mockResolvedValueOnce([event]);
      tx.outboxEvent.findFirst.mockResolvedValueOnce({ payload: event.payload });
      tx.savedSearch.findMany.mockResolvedValueOnce([{ id: 'ss1', userId: 'u1', label: 'l', filters: { type: filterType } }]);
      tx.user.findMany.mockResolvedValueOnce([{ id: 'u1', notificationPreferences: { savedSearch: true } }]);
      tx.notification.createManyAndReturn.mockResolvedValueOnce([
        { id: 'n1', userId: 'u1', type: 'SAVED_SEARCH_MATCH', title, body: 'b', data: {} },
      ]);
      await expect(processOutboxBatch(WORKER)).resolves.toBe(1);
      expect(tx.notification.createManyAndReturn.mock.calls[0][0].data[0].title).toBe(title);
    }
  });

  it('completes without notifications when nothing matches', async () => {
    queryRaw.mockResolvedValueOnce([scanEvent()]);
    tx.outboxEvent.findFirst.mockResolvedValueOnce({ payload: scanPayloadOf(scanEvent()) });
    tx.savedSearch.findMany.mockResolvedValueOnce([]);
    notificationFindMany.mockResolvedValue([]);
    await expect(processOutboxBatch(WORKER)).resolves.toBe(1);
    expect(tx.notification.createManyAndReturn).not.toHaveBeenCalled();
    const ackArgs = tx.outboxEvent.updateMany.mock.calls.at(-1)[0];
    expect(ackArgs.data.processedAt).toBeInstanceOf(Date);
  });

  it('stops when the lease is no longer owned', async () => {
    queryRaw.mockResolvedValueOnce([scanEvent()]);
    tx.outboxEvent.findFirst.mockResolvedValueOnce(null); // lease lost before the page
    await expect(processOutboxBatch(WORKER)).resolves.toBe(1);
    expect(tx.savedSearch.findMany).not.toHaveBeenCalled();
  });

  it('runs the Go page path when a page was committed remotely', async () => {
    baseUrl.mockReturnValue('http://go-worker.internal');
    token.mockReturnValue('secret');
    queryRaw.mockResolvedValueOnce([scanEvent()]);
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ eventId: 'e1', eventType: 'SAVED_SEARCH_MATCH_SCAN', processed: false }),
    });
    // Go committed one page and released the lease: the scan continues later.
    findUnique.mockReset();
    findUnique.mockResolvedValueOnce({ processedAt: null, lockedBy: null });
    await expect(processOutboxBatch(WORKER)).resolves.toBe(1);
    expect(transaction).not.toHaveBeenCalled();
  });
});

describe('FOLLOWED_ACTIVITY_NOTIFICATION', () => {
  const followEvent = () => ({
    id: 'e1',
    eventType: 'FOLLOWED_ACTIVITY_NOTIFICATION',
    idempotencyKey: 'key-1',
    attempts: 1,
    aggregateId: 'agg1',
    payload: {
      targets: [{ targetType: 'USER', targetId: 'u9' }],
      title: 'نشاط جديد',
      body: 'نشر من تتابعه إعلانًا',
      type: 'FOLLOWED_AD',
      data: { adId: 'ad1' },
    },
  });

  it('fans out to opted-in followers in keyset pages and publishes post-commit', async () => {
    queryRaw.mockResolvedValueOnce([followEvent()]);
    followersRows.rows = [{ followerId: 'u1' }, { followerId: 'u2' }];
    tx.user.findMany.mockResolvedValueOnce([
      { id: 'u1', notificationPreferences: { followUpdates: true } },
      { id: 'u2', notificationPreferences: { followUpdates: false } },
    ]);
    tx.notification.createManyAndReturn.mockResolvedValueOnce([
      { id: 'n1', userId: 'u1', type: 'FOLLOWED_AD', title: 't', body: 'b', data: {} },
    ]);
    await expect(processOutboxBatch(WORKER)).resolves.toBe(1);

    const data = tx.notification.createManyAndReturn.mock.calls[0][0].data;
    expect(data.map((row: { userId: string }) => row.userId)).toEqual(['u1']);
    expect(data[0].idempotencyKey).toBe('outbox:e1:recipient:u1');
    expect(tx.notificationPushDispatch.createMany).toHaveBeenCalledTimes(1);
    expect(tx.notificationPushDispatch.createMany.mock.calls[0][0].data[0].payload.url).toBe('/?feed=following');
    await expectPublication('Followed-activity');
  });

  it('acknowledges without inserts when there are no followers', async () => {
    queryRaw.mockResolvedValueOnce([followEvent()]);
    followersRows.rows = [];
    await expect(processOutboxBatch(WORKER)).resolves.toBe(1);
    expect(tx.notification.createManyAndReturn).not.toHaveBeenCalled();
    expect(tx.outboxEvent.updateMany).toHaveBeenCalledTimes(1);
  });

  it('publishes post-commit when Go executed the event', async () => {
    baseUrl.mockReturnValue('http://go-worker.internal');
    token.mockReturnValue('secret');
    queryRaw.mockResolvedValueOnce([followEvent()]);
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ eventId: 'e1', eventType: 'FOLLOWED_ACTIVITY_NOTIFICATION', processed: true, created: [] }),
    });
    await expect(processOutboxBatch(WORKER)).resolves.toBe(1);
    expect(transaction).not.toHaveBeenCalled();
    await expectPublication('Followed-activity');
  });
});

describe('post-commit publisher guards', () => {
  const orderEvent = () => ({
    id: 'e1',
    eventType: 'MARKETPLACE_ORDER_NOTIFICATION',
    idempotencyKey: 'key-1',
    attempts: 1,
    payload: {
      event: 'CREATED',
      orderId: 'o1',
      buyerId: 'b1',
      sellerId: 's1',
      storeName: 'm',
      total: '1',
      currency: 'ILS',
      status: 'PENDING',
    },
  });

  it('returns early when notifications were already published', async () => {
    queryRaw.mockResolvedValueOnce([orderEvent()]);
    findUnique.mockReset();
    findUnique.mockResolvedValue({ ...committedState(), notificationsPublishedAt: new Date() });
    await expect(processOutboxBatch(WORKER)).resolves.toBe(1);
    expect(publishStrict).not.toHaveBeenCalled();
  });

  it('schedules the fan-out retry when the publisher loses the cursor checkpoint', async () => {
    queryRaw.mockResolvedValueOnce([orderEvent()]);
    tx.user.findMany.mockResolvedValueOnce([{ id: 's1', notificationPreferences: { storeUpdates: true } }]);
    tx.notification.createManyAndReturn.mockResolvedValueOnce([
      { id: 'n1', userId: 's1', type: 'T', title: 't', body: 'b', data: {} },
    ]);
    updateMany.mockReset();
    updateMany.mockResolvedValueOnce({ count: 0 }); // cursor checkpoint fails
    findUnique.mockReset();
    findUnique
      .mockResolvedValueOnce(committedState()) // publisher state read
      .mockResolvedValueOnce({ processedAt: new Date(), notificationsPublishedAt: null, lockedBy: WORKER, notificationFanoutAttempts: 0 }); // retry routing
    queryRaw.mockResolvedValueOnce([{ id: 'e1' }]); // fan-out retry update
    await expect(processOutboxBatch(WORKER)).resolves.toBe(1);
    // claim + fan-out retry update; no generic markRetry
    expect(queryRaw).toHaveBeenCalledTimes(2);
  });
});
