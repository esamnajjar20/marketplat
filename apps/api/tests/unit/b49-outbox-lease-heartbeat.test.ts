import { processOutboxBatch } from '../../src/shared/outbox/outbox.worker';
import { prisma } from '../../src/config/prisma';
import { logger } from '../../src/shared/observability/logger';

jest.mock('../../src/config/prisma', () => ({
  prisma: {
    $queryRaw: jest.fn(), $executeRaw: jest.fn(), $transaction: jest.fn(),
    outboxEvent: { findUnique: jest.fn(), updateMany: jest.fn(), aggregate: jest.fn(), count: jest.fn() },
  },
}));
jest.mock('../../src/config/env', () => ({ env: { webPush: { isConfigured: false }, fcm: { isConfigured: false } } }));
jest.mock('../../src/shared/observability/logger', () => ({ logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn() } }));
jest.mock('../../src/shared/notifications/notificationDispatcher', () => ({ notificationDispatcher: { publishCreatedStrict: jest.fn() } }));
jest.mock('../../src/shared/notifications/pushService', () => ({ pushService: {} }));
jest.mock('../../src/shared/notifications/pushSubscriptionsRepository', () => ({ pushSubscriptionsRepository: {} }));
jest.mock('../../src/shared/notifications/fcmDeviceTokensRepository', () => ({ fcmDeviceTokensRepository: {} }));
jest.mock('../../src/shared/notifications/fcmPushService', () => ({ fcmPushService: {} }));
jest.mock('../../src/shared/go-worker/fcmPush', () => ({ isGoWorkerFcmPushEnabled: jest.fn(), sendFcmTargetViaGo: jest.fn() }));
jest.mock('../../src/shared/cache/swrCache', () => ({ bumpGeneration: jest.fn() }));
jest.mock('../../src/shared/cache/edgePurge', () => ({ deliverEdgePurgeTags: jest.fn() }));
jest.mock('../../src/modules/discovery/home/home.cache.keys', () => ({ withHomeInvalidationDependents: jest.fn((v: any) => v ?? []) }));
jest.mock('../../src/shared/go-worker/goWorkerConfig', () => ({ getGoWorkerBaseUrl: jest.fn(() => null), getGoWorkerToken: jest.fn(() => null) }));
jest.mock('../../src/shared/search/searchTextMatch', () => ({ matchesSearchQuery: jest.fn(() => true) }));

const P: any = prisma;
const warn = logger.warn as jest.Mock;
const WORKER = 'w1';
const event = (over: any = {}) => ({ id: 'e1', eventType: 'USER_ACTIVITY_RECORD', payload: {}, idempotencyKey: 'k', attempts: 1, ...over });

let heartbeat: (() => Promise<unknown>) | null;
let claimed: any[];

const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  P.$queryRaw.mockReset(); P.$transaction.mockReset(); P.outboxEvent.findUnique.mockReset(); P.outboxEvent.updateMany.mockReset();
  claimed = [event()];
  heartbeat = async () => [{ id: 'e1' }];
  P.$queryRaw.mockImplementation((strings: TemplateStringsArray) => {
    const sql = strings.join(' ');
    if (sql.includes('RETURNING event.*')) return Promise.resolve(claimed);
    if (sql.includes('UPDATE "outbox_events" SET "lockedAt"')) return heartbeat!();
    return Promise.resolve([]);
  });
  P.outboxEvent.updateMany.mockResolvedValue({ count: 1 });
});
afterEach(() => jest.useRealTimers());

// Run one batch whose work stays in flight (gated $transaction) until steps() finishes.
const runWithSlowWork = async (steps: () => Promise<void>) => {
  let release!: () => void;
  const gate = new Promise<void>(r => (release = r));
  claimed = [event({ payload: { userId: 'u', type: 'LOGIN', title: 't' } })];
  P.$transaction.mockImplementation(async () => { await gate; });
  const batch = processOutboxBatch(WORKER, false);
  await flush();
  await steps();
  release();
  await jest.advanceTimersByTimeAsync(0);
  await batch;
};

describe('lease heartbeat', () => {
  it('renews the lease on each interval while work is running', async () => {
    const beats: number[] = [];
    heartbeat = async () => { beats.push(1); return [{ id: 'e1' }]; };
    P.outboxEvent.findUnique.mockResolvedValue({ processedAt: null, notificationsPublishedAt: null, lockedBy: WORKER, notificationFanoutAttempts: 0 });
    await runWithSlowWork(async () => {
      await jest.advanceTimersByTimeAsync(30_000); await jest.advanceTimersByTimeAsync(30_000);
    });
    expect(beats.length).toBeGreaterThanOrEqual(2);
    expect(warn).not.toHaveBeenCalledWith('Outbox lease heartbeat failed', expect.anything());
  });
  it('warns and stops when another worker owns the event', async () => {
    heartbeat = async () => [];
    P.outboxEvent.findUnique.mockResolvedValue({ processedAt: null, notificationsPublishedAt: null, lockedBy: 'other', notificationFanoutAttempts: 0 });
    await runWithSlowWork(async () => { await jest.advanceTimersByTimeAsync(30_000); });
    expect(warn).toHaveBeenCalledWith('Outbox lease heartbeat found that event ownership was lost', expect.objectContaining({ eventId: 'e1', workerId: WORKER }));
  });
  it('stops quietly when processing and notification publication are both complete', async () => {
    heartbeat = async () => [];
    P.outboxEvent.findUnique.mockResolvedValue({ processedAt: new Date(), notificationsPublishedAt: new Date(), lockedBy: null, notificationFanoutAttempts: 0 });
    await runWithSlowWork(async () => { await jest.advanceTimersByTimeAsync(30_000); });
    expect(warn).not.toHaveBeenCalledWith('Outbox lease heartbeat found that event ownership was lost', expect.anything());
  });
  it('keeps the lease when committed but notifications are still unpublished and we still own it', async () => {
    heartbeat = async () => [];
    P.outboxEvent.findUnique.mockResolvedValue({ processedAt: new Date(), notificationsPublishedAt: null, lockedBy: WORKER, notificationFanoutAttempts: 0 });
    await runWithSlowWork(async () => { await jest.advanceTimersByTimeAsync(30_000); });
    expect(warn).not.toHaveBeenCalledWith('Outbox lease heartbeat found that event ownership was lost', expect.anything());
  });
  it('logs a failed heartbeat without extending the lease', async () => {
    heartbeat = async () => { throw new Error('db down'); };
    P.outboxEvent.findUnique.mockResolvedValue({ processedAt: null, notificationsPublishedAt: null, lockedBy: WORKER, notificationFanoutAttempts: 0 });
    await runWithSlowWork(async () => { await jest.advanceTimersByTimeAsync(30_000); });
    expect(warn).toHaveBeenCalledWith('Outbox lease heartbeat failed', expect.objectContaining({ eventId: 'e1' }));
  });
  it('skips a beat while the previous heartbeat is still in flight', async () => {
    let calls = 0; let finish!: () => void;
    heartbeat = () => { calls++; return new Promise(r => { finish = () => r([{ id: 'e1' }]); }); };
    await runWithSlowWork(async () => {
      await jest.advanceTimersByTimeAsync(30_000); await jest.advanceTimersByTimeAsync(30_000);
      expect(calls).toBe(1);
      finish();
    });
  });
});

describe('processOutboxBatch error handling', () => {
  const err = logger.error as jest.Mock;
  it('returns 0 when nothing is claimed', async () => {
    claimed = [];
    await expect(processOutboxBatch(WORKER, false)).resolves.toBe(0);
  });
  it('schedules a normal retry for an unsupported event type', async () => {
    claimed = [event({ eventType: 'NOPE' })];
    P.outboxEvent.findUnique.mockResolvedValue({ processedAt: null, notificationsPublishedAt: null, lockedBy: WORKER, notificationFanoutAttempts: 0 });
    await expect(processOutboxBatch(WORKER, false)).resolves.toBe(1);
    expect(P.$queryRaw.mock.calls.length + P.outboxEvent.updateMany.mock.calls.length + P.$transaction.mock.calls.length).toBeGreaterThan(1);
    expect(err).not.toHaveBeenCalledWith('Outbox retry persistence failed; event remains eligible for lease recovery', expect.anything());
  });
  it('uses the fan-out retry when the event committed but notifications are unpublished', async () => {
    claimed = [event({ payload: { userId: 'u', type: 'LOGIN', title: 't' } })];
    P.$transaction.mockRejectedValue(new Error('publish failed'));
    P.outboxEvent.findUnique.mockResolvedValue({ processedAt: new Date(), notificationsPublishedAt: null, lockedBy: WORKER, notificationFanoutAttempts: 2 });
    await processOutboxBatch(WORKER, false);
    const sqlCalls = P.$queryRaw.mock.calls.map((c: any) => c[0].join(' ')).concat(P.$executeRaw.mock.calls.map((c: any) => c[0].join(' ')));
    expect(sqlCalls.some((s: string) => s.includes('notificationFanout'))).toBe(true);
  });
  it('logs when persisting the retry itself fails and keeps going', async () => {
    claimed = [event({ eventType: 'NOPE' })];
    P.outboxEvent.findUnique.mockRejectedValue(new Error('db gone'));
    await expect(processOutboxBatch(WORKER, false)).resolves.toBe(1);
    expect(err).toHaveBeenCalledWith('Outbox retry persistence failed; event remains eligible for lease recovery', expect.objectContaining({ eventId: 'e1', workerId: WORKER }));
  });
});
