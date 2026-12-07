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

// Each test runs at a later fake "now" so the module-level 30s probe cache never carries over.
let tick = 0;
let spy: jest.SpyInstance | null = null;
const realNowFn = Date.now.bind(Date);
const later = () => {
  spy?.mockRestore();
  const real = realNowFn;
  tick += 1;
  const offset = tick * 100_000;
  spy = jest.spyOn(Date, 'now').mockImplementation(() => real() + offset);
  return spy;
};
const PUSH_URL = 'http://go-worker.internal/internal/push/dispatch/worker-status';
const pushDispatchClaims = () => queryRaw.mock.calls.filter(c => (c[0] as string[]).join(' ').includes('notification_push_dispatches') && (c[0] as string[]).join(' ').includes('FOR UPDATE SKIP LOCKED')).length;

describe('Go push-dispatch primary probe', () => {
  beforeEach(() => {
    process.env.GO_WORKER_PUSH_DISPATCH_PRIMARY_ENABLED = 'true';
    baseUrl.mockReturnValue('http://go-worker.internal');
    token.mockReturnValue('secret');
    later();
  });
  it('pauses the Express push consumer when Go reports enabled', async () => {
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ enabled: true }) });
    await runOnce();
    expect(fetchMock.mock.calls.find(c => c[0] === PUSH_URL)).toBeTruthy();
    expect(fetchMock.mock.calls.find(c => c[0] === PUSH_URL)![1]).toMatchObject({ method: 'GET', redirect: 'error', headers: { Authorization: 'Bearer secret' } });
    expect(pushDispatchClaims()).toBe(0);
  });
  it('keeps Express consuming when Go says enabled=false', async () => {
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ enabled: false }) });
    await runOnce();
    expect(pushDispatchClaims()).toBeGreaterThan(0);
  });
  it('keeps Express consuming on a malformed or unparsable body', async () => {
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => { throw new Error('bad json'); } });
    await runOnce();
    expect(pushDispatchClaims()).toBeGreaterThan(0);
  });
  it('cancels the body and falls back on a non-OK response', async () => {
    const cancel = jest.fn().mockResolvedValue(undefined);
    fetchMock.mockResolvedValueOnce({ ok: false, body: { cancel } });
    await runOnce();
    expect(cancel).toHaveBeenCalled();
    expect(pushDispatchClaims()).toBeGreaterThan(0);
  });
  it('falls back when the probe itself throws', async () => {
    fetchMock.mockRejectedValueOnce(new Error('timeout'));
    await runOnce();
    expect(pushDispatchClaims()).toBeGreaterThan(0);
  });
  it('does not probe without a base URL or token', async () => {
    baseUrl.mockReturnValue(null);
    await runOnce();
    expect(fetchMock.mock.calls.find(c => c[0] === PUSH_URL)).toBeUndefined();
    expect(pushDispatchClaims()).toBeGreaterThan(0);
  });
  it('does not probe at all when the flag is off', async () => {
    process.env.GO_WORKER_PUSH_DISPATCH_PRIMARY_ENABLED = 'false';
    await runOnce();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('Go outbox primary probe edge cases', () => {
  beforeEach(() => {
    process.env.GO_WORKER_OUTBOX_PRIMARY_ENABLED = 'true';
    baseUrl.mockReturnValue('http://go-worker.internal');
    token.mockReturnValue('secret');
    later();
  });
  it('non-OK response cancels the body and leaves Express in full-speed mode', async () => {
    const cancel = jest.fn().mockResolvedValue(undefined);
    fetchMock.mockResolvedValueOnce({ ok: false, body: { cancel } });
    await runOnce();
    expect(cancel).toHaveBeenCalled();
  });
  it('unparsable body and thrown probe both mean not primary', async () => {
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => { throw new Error('x'); } });
    await expect(runOnce()).resolves.toBeUndefined();
    later();
    fetchMock.mockRejectedValueOnce(new Error('down'));
    await expect(runOnce()).resolves.toBeUndefined();
  });
  it('missing token skips the probe', async () => {
    token.mockReturnValue(null);
    await runOnce();
    expect(fetchMock.mock.calls.find(c => String(c[0]).includes('/outbox/worker-status'))).toBeUndefined();
  });
});
