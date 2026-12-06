/**
 * outbox.worker unit coverage (coverage batch 11) — runOutboxWorker: the poll
 * loop, Go-primary probes, notification fan-out recovery, push dispatch, the
 * health report, and retention pruning.
 */
import { runOutboxWorker } from '../../src/shared/outbox/outbox.worker';
import { prisma } from '../../src/config/prisma';
import { notificationDispatcher } from '../../src/shared/notifications/notificationDispatcher';
import { pushService } from '../../src/shared/notifications/pushService';
import { pushSubscriptionsRepository } from '../../src/shared/notifications/pushSubscriptionsRepository';
import { fcmDeviceTokensRepository } from '../../src/shared/notifications/fcmDeviceTokensRepository';
import { fcmPushService } from '../../src/shared/notifications/fcmPushService';
import {
  isGoWorkerFcmPushEnabled,
  sendFcmTargetViaGo,
} from '../../src/shared/go-worker/fcmPush';
import { getGoWorkerBaseUrl, getGoWorkerToken } from '../../src/shared/go-worker/goWorkerConfig';
import { logger } from '../../src/shared/observability/logger';

jest.mock('../../src/config/prisma', () => ({
  prisma: {
    $queryRaw: jest.fn(),
    $executeRaw: jest.fn(),
    $transaction: jest.fn(),
    outboxEvent: {
      findUnique: jest.fn(),
      updateMany: jest.fn(),
      aggregate: jest.fn(),
      count: jest.fn(),
    },
    notification: { findMany: jest.fn() },
    notificationPushDispatch: { count: jest.fn(), updateMany: jest.fn() },
    notificationPushDeliveryTarget: {
      createMany: jest.fn(),
      count: jest.fn(),
      updateMany: jest.fn(),
    },
  },
}));
jest.mock('../../src/config/env', () => ({
  env: {
    get webPush() {
      return { isConfigured: (global as { __flags?: Record<string, boolean> }).__flags?.webPush };
    },
    get fcm() {
      return { isConfigured: (global as { __flags?: Record<string, boolean> }).__flags?.fcm };
    },
  },
}));
jest.mock('../../src/shared/observability/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn() },
}));
jest.mock('../../src/shared/notifications/notificationDispatcher', () => ({
  notificationDispatcher: { publishCreatedStrict: jest.fn().mockResolvedValue(undefined) },
}));
jest.mock('../../src/shared/notifications/pushService', () => ({
  pushService: { quietHoursDecision: jest.fn(), sendToSubscriptionForOutbox: jest.fn() },
}));
jest.mock('../../src/shared/notifications/pushSubscriptionsRepository', () => ({
  pushSubscriptionsRepository: { findManyByUserId: jest.fn() },
}));
jest.mock('../../src/shared/notifications/fcmDeviceTokensRepository', () => ({
  fcmDeviceTokensRepository: { findManyByUserId: jest.fn(), findByIdForUser: jest.fn() },
}));
jest.mock('../../src/shared/notifications/fcmPushService', () => ({
  fcmPushService: { sendToToken: jest.fn() },
}));
jest.mock('../../src/shared/go-worker/fcmPush', () => ({
  isGoWorkerFcmPushEnabled: jest.fn().mockReturnValue(true),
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
// A stable worker id makes the fan-out publisher's lease assertions predictable.
jest.mock('crypto', () => {
  const actual = jest.requireActual('crypto');
  return { ...actual, randomUUID: () => 'uuid-fixed' };
});

const queryRaw = prisma.$queryRaw as jest.Mock;
const executeRaw = prisma.$executeRaw as jest.Mock;
const transaction = prisma.$transaction as jest.Mock;
const outboxCount = prisma.outboxEvent.count as jest.Mock;
const dispatchCount = prisma.notificationPushDispatch.count as jest.Mock;
const targetCount = prisma.notificationPushDeliveryTarget.count as jest.Mock;
const infoLog = logger.info as jest.Mock;
const warnLog = logger.warn as jest.Mock;
const errorLog = logger.error as jest.Mock;
const baseUrl = getGoWorkerBaseUrl as jest.Mock;
const token = getGoWorkerToken as jest.Mock;
const publishStrict = notificationDispatcher.publishCreatedStrict as jest.Mock;
const quietHours = pushService.quietHoursDecision as jest.Mock;
const goFcmEnabled = isGoWorkerFcmPushEnabled as jest.Mock;
const fetchMock = jest.fn();

/** Per-test queues the SQL dispatcher serves from. */
const queue = {
  fanoutClaim: [] as Array<{ id: string; eventType: string; attempts: number } | null>,
  outboxClaim: [] as unknown[][],
  pushClaim: [] as Array<Record<string, unknown> | null>,
  targetClaim: [] as unknown[][],
  quarantine: [{ id: 'd1', terminalizedTargetCount: 2 }] as unknown[],
};

const sqlDispatch = (strings: TemplateStringsArray): Promise<unknown> => {
  const sql = strings.join(' ');
  if (sql.includes('notificationFanoutAvailableAt') && sql.includes('FOR UPDATE SKIP LOCKED')) {
    const next = queue.fanoutClaim.shift() ?? null;
    return Promise.resolve(next ? [next] : []);
  }
  if (sql.includes('quarantined_dispatch')) return Promise.resolve(queue.quarantine);
  if (sql.includes('notification_push_delivery_targets') && sql.includes('FOR UPDATE SKIP LOCKED')) {
    return Promise.resolve(queue.targetClaim.shift() ?? []);
  }
  if (sql.includes('notification_push_dispatches') && sql.includes('FOR UPDATE SKIP LOCKED')) {
    const next = queue.pushClaim.shift() ?? null;
    return Promise.resolve(next ? [next] : []);
  }
  if (sql.includes('outbox_events') && sql.includes('FOR UPDATE SKIP LOCKED')) {
    return Promise.resolve(queue.outboxClaim.shift() ?? []);
  }
  if (sql.includes('stalePushTargetLeases')) {
    return Promise.resolve([{ stalePushTargetLeases: 0, exhaustedPendingPushTargets: 0 }]);
  }
  return Promise.resolve([{ id: 'row' }]); // outcome/ack/deferral/heartbeat updates
};

const tx = { $executeRaw: jest.fn().mockResolvedValue(0) };

const FANOUT_WORKER = `outbox-fanout-${process.pid}-uuid-fixed`;

const runOnce = async () => {
  let checks = 0;
  await runOutboxWorker(() => ++checks > 1);
};

beforeEach(() => {
  jest.clearAllMocks();
  // The idle backoff sleeps up to 60s per poll; skip the wait, keep the loop.
  jest.spyOn(global, 'setTimeout').mockImplementation((callback: unknown) => {
    if (typeof callback === 'function') (callback as () => void)();
    return 0 as unknown as NodeJS.Timeout;
  });
  (global as { fetch?: unknown }).fetch = fetchMock;
  (global as { __flags?: Record<string, boolean> }).__flags = { webPush: false, fcm: false };
  delete process.env.GO_WORKER_OUTBOX_PRIMARY_ENABLED;
  delete process.env.GO_WORKER_PUSH_DISPATCH_PRIMARY_ENABLED;
  queue.fanoutClaim = [];
  queue.outboxClaim = [];
  queue.pushClaim = [];
  queue.targetClaim = [];
  queue.quarantine = [{ id: 'd1', terminalizedTargetCount: 2 }];
  baseUrl.mockReturnValue(null);
  token.mockReturnValue(null);
  goFcmEnabled.mockReturnValue(true);
  quietHours.mockResolvedValue({ blocked: false });
  queryRaw.mockImplementation(sqlDispatch);
  executeRaw.mockResolvedValue(1);
  transaction.mockImplementation((callback: (txArg: typeof tx) => unknown) => callback(tx));
  tx.$executeRaw.mockResolvedValue(0);
  (prisma.outboxEvent.findUnique as jest.Mock).mockResolvedValue({
    processedAt: new Date(),
    notificationsPublishedAt: null,
    lockedBy: FANOUT_WORKER,
    notificationFanoutCursor: null,
    notificationFanoutDeadLetterAt: null,
  });
  (prisma.outboxEvent.updateMany as jest.Mock).mockResolvedValue({ count: 1 });
  (prisma.outboxEvent.aggregate as jest.Mock).mockResolvedValue({
    _count: { _all: 0 },
    _min: { createdAt: null },
    _max: { attempts: null },
  });
  outboxCount.mockResolvedValue(0);
  dispatchCount.mockResolvedValue(0);
  targetCount.mockResolvedValue(0);
  (prisma.notification.findMany as jest.Mock).mockResolvedValue([]);
  (prisma.notificationPushDispatch.updateMany as jest.Mock).mockResolvedValue({ count: 1 });
  (prisma.notificationPushDeliveryTarget.createMany as jest.Mock).mockResolvedValue({ count: 0 });
  (prisma.notificationPushDeliveryTarget.updateMany as jest.Mock).mockResolvedValue({ count: 0 });
  (pushSubscriptionsRepository.findManyByUserId as jest.Mock).mockResolvedValue([]);
  (fcmDeviceTokensRepository.findManyByUserId as jest.Mock).mockResolvedValue([]);
});

afterEach(() => jest.restoreAllMocks());

describe('runOutboxWorker poll loop', () => {
  it('runs an idle iteration: no events, no dispatch, healthy queues, retention prunes nothing', async () => {
    await runOnce();
    expect(infoLog).toHaveBeenCalledWith('Transactional outbox worker started');
    expect(warnLog).not.toHaveBeenCalledWith(
      'Outbox / notification push dispatch health anomaly detected',
      expect.anything()
    );
    expect(tx.$executeRaw).toHaveBeenCalledTimes(2); // both prune statements ran
    expect(fetchMock).not.toHaveBeenCalled(); // Go probes stay off without the env flags
  });

  it('recovers a pending notification fan-out through the durable publisher', async () => {
    queue.fanoutClaim = [{ id: 'e1', eventType: 'MARKETPLACE_ORDER_NOTIFICATION', attempts: 1 }];
    (prisma.notification.findMany as jest.Mock).mockResolvedValue([
      { id: 'n1', idempotencyKey: 'outbox:e1:r:u1', userId: 'u1', type: 'T', title: 't', body: 'b', data: null },
    ]);
    await runOnce();
    expect(publishStrict).toHaveBeenCalledWith(
      [expect.objectContaining({ id: 'n1' })],
      'Recovered MARKETPLACE_ORDER_NOTIFICATION outbox:e1'
    );
    expect(infoLog).toHaveBeenCalledWith('Recovered pending outbox notification fan-out', {
      eventId: 'e1',
      eventType: 'MARKETPLACE_ORDER_NOTIFICATION',
    });
  });

  it('processes a push dispatch end to end: seed targets, deliver, persist outcomes, acknowledge', async () => {
    queue.pushClaim = [
      {
        id: 'd1',
        userId: 'u1',
        payload: { title: 't', body: 'b' },
        attempts: 1,
        targetsSeededAt: null,
      },
      null,
    ];
    (pushSubscriptionsRepository.findManyByUserId as jest.Mock).mockResolvedValue([{ id: 's1' }]);
    (fcmDeviceTokensRepository.findManyByUserId as jest.Mock).mockResolvedValue([{ id: 'tok1' }]);
    queue.targetClaim = [
      [
        { id: 't1', dispatchId: 'd1', channel: 'WEB_PUSH', targetId: 's1', status: 'PENDING', attempts: 1, availableAt: new Date() },
        { id: 't2', dispatchId: 'd1', channel: 'FCM', targetId: 'tok1', status: 'PENDING', attempts: 1, availableAt: new Date() },
      ],
    ];
    (sendFcmTargetViaGo as jest.Mock).mockResolvedValue('sent');
    targetCount
      .mockResolvedValueOnce(0) // pending
      .mockResolvedValueOnce(1) // failed (the unconfigured WEB_PUSH target)
      .mockResolvedValueOnce(2); // total
    await runOnce();

    expect(prisma.notificationPushDeliveryTarget.createMany).toHaveBeenCalledTimes(1);
    const seeded = (prisma.notificationPushDeliveryTarget.createMany as jest.Mock).mock.calls[0][0].data;
    expect(seeded).toEqual([
      { dispatchId: 'd1', channel: 'WEB_PUSH', targetId: 's1' },
      { dispatchId: 'd1', channel: 'FCM', targetId: 'tok1' },
    ]);
    expect(sendFcmTargetViaGo).toHaveBeenCalledWith({
      userId: 'u1',
      targetId: 'tok1',
      payload: { title: 't', body: 'b' },
    });
    expect(errorLog).toHaveBeenCalledWith('Push dispatch completed with per-target failures', {
      dispatchId: 'd1',
      failedCount: 1,
      totalCount: 2,
    });
  });

  it('defers a dispatch to after quiet hours without burning an attempt', async () => {
    quietHours.mockResolvedValue({ blocked: true, resumeInMs: 120_000 });
    queue.pushClaim = [
      { id: 'd1', userId: 'u1', payload: { title: 't', body: 'b' }, attempts: 1, targetsSeededAt: null },
      null,
    ];
    await runOnce();
    expect(prisma.notificationPushDeliveryTarget.createMany).not.toHaveBeenCalled();
    expect(sendFcmTargetViaGo).not.toHaveBeenCalled();
  });

  it('quarantines a poison dispatch after 25 attempts and terminalizes its targets', async () => {
    queue.pushClaim = [
      { id: 'd1', userId: 'u1', payload: 'not-an-object', attempts: 25, targetsSeededAt: null },
      null,
    ];
    await runOnce();
    expect(prisma.notificationPushDeliveryTarget.updateMany).toHaveBeenCalledTimes(1); // lease release
    expect(errorLog).toHaveBeenCalledWith(
      'Notification push dispatch quarantined after bounded retries',
      expect.objectContaining({ dispatchId: 'd1', attempts: 25, terminalizedTargetCount: 2 })
    );
  });

  it('warns once on a health anomaly instead of logging every poll', async () => {
    outboxCount.mockResolvedValueOnce(3); // staleReady
    await runOnce();
    expect(warnLog).toHaveBeenCalledWith(
      'Outbox / notification push dispatch health anomaly detected',
      expect.objectContaining({ staleReadyCount: 3 })
    );
  });

  it('caches the Go-primary probe, then flips back to full speed when it fails', async () => {
    process.env.GO_WORKER_OUTBOX_PRIMARY_ENABLED = 'true';
    baseUrl.mockReturnValue('http://go-worker.internal');
    token.mockReturnValue('secret');

    // Probe succeeds: Express becomes a watchdog and prunes only push dispatches.
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ enabled: true }) });
    await runOnce();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://go-worker.internal/internal/outbox/worker-status');
    expect(init.method).toBe('GET');
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);

    // Within the 30s probe cache, even a failing probe is not re-asked.
    fetchMock.mockRejectedValueOnce(new Error('down'));
    await runOnce();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(tx.$executeRaw).toHaveBeenCalledTimes(2); // +1 push-dispatch prune

    // After the cache TTL a failing probe returns Express to full-speed consumption.
    const realNow = Date.now;
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => realNow() + 31_000);
    await runOnce();
    nowSpy.mockRestore();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(tx.$executeRaw).toHaveBeenCalledTimes(4); // both prunes again
  });
});
