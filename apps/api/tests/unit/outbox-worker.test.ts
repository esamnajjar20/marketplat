/**
 * outbox.worker unit coverage (coverage batch 9) — the claim/process/retry
 * loop and the activity, cache-generation and edge-purge event types.
 * prisma SQL, Go proxying, and cache/notification side effects are mocked.
 */
import { processOutboxBatch } from '../../src/shared/outbox/outbox.worker';
import { prisma } from '../../src/config/prisma';
import { bumpGeneration } from '../../src/shared/cache/swrCache';
import { deliverEdgePurgeTags } from '../../src/shared/cache/edgePurge';
import { withHomeInvalidationDependents } from '../../src/modules/discovery/home/home.cache.keys';
import { getGoWorkerBaseUrl, getGoWorkerToken } from '../../src/shared/go-worker/goWorkerConfig';
import { logger } from '../../src/shared/observability/logger';

jest.mock('../../src/config/prisma', () => ({
  prisma: {
    $queryRaw: jest.fn(),
    $transaction: jest.fn(),
    outboxEvent: { findUnique: jest.fn(), updateMany: jest.fn() },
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
const bump = bumpGeneration as jest.Mock;
const purge = deliverEdgePurgeTags as jest.Mock;
const baseUrl = getGoWorkerBaseUrl as jest.Mock;
const token = getGoWorkerToken as jest.Mock;
const errorLog = logger.error as jest.Mock;
const warnLog = logger.warn as jest.Mock;

const tx = {
  $queryRaw: jest.fn().mockResolvedValue([{ locked: true }]),
  $executeRaw: jest.fn(),
  userActivity: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },
  outboxEvent: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
  user: { findMany: jest.fn().mockResolvedValue([]) },
  notification: { createManyAndReturn: jest.fn().mockResolvedValue([]) },
  notificationPushDispatch: { createMany: jest.fn().mockResolvedValue({ count: 0 }) },
};

const WORKER = 'worker-test';
const fetchMock = jest.fn();

const activityEvent = (over: Record<string, unknown> = {}) => ({
  id: 'e1',
  eventType: 'USER_ACTIVITY_RECORD',
  idempotencyKey: 'key-1',
  attempts: 1,
  payload: { userId: 'u1', type: 'AD_VIEW', title: 'شاهد إعلانًا' },
  ...over,
});

const claim = (events: unknown[]) => queryRaw.mockResolvedValueOnce(events);

beforeEach(() => {
  jest.clearAllMocks();
  (global as { fetch?: unknown }).fetch = fetchMock;
  delete process.env.GO_WORKER_OUTBOX_PRIMARY_ENABLED;
  delete process.env.GO_WORKER_PUSH_DISPATCH_PRIMARY_ENABLED;
  baseUrl.mockReturnValue(null);
  token.mockReturnValue(null);
  tx.$queryRaw.mockResolvedValue([{ locked: true }]);
  tx.userActivity.createMany.mockResolvedValue({ count: 1 });
  tx.outboxEvent.updateMany.mockResolvedValue({ count: 1 });
  transaction.mockImplementation((callback: (txArg: typeof tx) => unknown) => callback(tx));
});

describe('processOutboxBatch claiming', () => {
  it('returns 0 when no events are claimable', async () => {
    claim([]);
    await expect(processOutboxBatch(WORKER)).resolves.toBe(0);
    expect(transaction).not.toHaveBeenCalled();
  });
});

describe('USER_ACTIVITY_RECORD', () => {
  it('writes the activity under the advisory lock and acknowledges the event', async () => {
    claim([activityEvent()]);
    await expect(processOutboxBatch(WORKER)).resolves.toBe(1);
    expect(tx.userActivity.createMany).toHaveBeenCalledTimes(1);
    const data = tx.userActivity.createMany.mock.calls[0][0].data[0];
    expect(data).toMatchObject({
      userId: 'u1',
      type: 'AD_VIEW',
      idempotencyKey: 'outbox:key-1',
    });
    expect(tx.outboxEvent.updateMany).toHaveBeenCalledTimes(1);
  });

  it('does nothing when another worker holds the execution lock', async () => {
    claim([activityEvent()]);
    tx.$queryRaw.mockResolvedValueOnce([{ locked: false }]);
    await expect(processOutboxBatch(WORKER)).resolves.toBe(1);
    expect(tx.userActivity.createMany).not.toHaveBeenCalled();
  });

  it('rejects a payload missing required fields and persists a retry', async () => {
    claim([activityEvent({ payload: { userId: 'u1' } })]);
    findUnique.mockResolvedValueOnce({ processedAt: null, notificationsPublishedAt: null, lockedBy: WORKER, notificationFanoutAttempts: 0 });
    queryRaw.mockResolvedValueOnce([{ id: 'e1' }]); // markRetry backoff update
    await expect(processOutboxBatch(WORKER)).resolves.toBe(1);
    expect(errorLog).toHaveBeenCalledWith(
      'Outbox event processing failed; retry persisted',
      expect.objectContaining({ eventId: 'e1', attempts: 1 })
    );
  });

  it('fails the batch event when the acknowledgement loses the lease', async () => {
    claim([activityEvent()]);
    tx.outboxEvent.updateMany.mockResolvedValueOnce({ count: 0 });
    findUnique.mockResolvedValueOnce({ processedAt: null, notificationsPublishedAt: null, lockedBy: WORKER, notificationFanoutAttempts: 0 });
    queryRaw.mockResolvedValueOnce([{ id: 'e1' }]);
    await expect(processOutboxBatch(WORKER)).resolves.toBe(1);
    expect(errorLog).toHaveBeenCalledWith(
      'Outbox event processing failed; retry persisted',
      expect.objectContaining({ eventId: 'e1' })
    );
  });
});

describe('Go-first execution', () => {
  beforeEach(() => {
    baseUrl.mockReturnValue('http://go-worker.internal');
    token.mockReturnValue('secret');
  });

  it('returns early when Go executes the event', async () => {
    claim([activityEvent()]);
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ eventId: 'e1', eventType: 'USER_ACTIVITY_RECORD', processed: true, created: [] }),
    });
    await expect(processOutboxBatch(WORKER)).resolves.toBe(1);
    expect(transaction).not.toHaveBeenCalled();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://go-worker.internal/internal/outbox/execute-event');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ eventId: 'e1', workerId: WORKER });
  });

  it('falls back to Express when Go is unavailable and the event is still pending', async () => {
    claim([activityEvent()]);
    fetchMock.mockRejectedValueOnce(new Error('connect refused'));
    findUnique.mockResolvedValueOnce({ processedAt: null, lockedBy: WORKER });
    await expect(processOutboxBatch(WORKER)).resolves.toBe(1);
    expect(tx.userActivity.createMany).toHaveBeenCalledTimes(1);
    expect(warnLog).toHaveBeenCalledWith(
      'Go outbox processor unavailable; checking durable event state before Express fallback',
      expect.objectContaining({ eventId: 'e1' })
    );
  });

  it('does not re-run Express when Go already committed despite an ambiguous response', async () => {
    claim([activityEvent()]);
    fetchMock.mockResolvedValueOnce({ ok: false, status: 502, body: { cancel: jest.fn() }, json: async () => undefined });
    findUnique.mockResolvedValueOnce({ processedAt: new Date(), lockedBy: WORKER });
    await expect(processOutboxBatch(WORKER)).resolves.toBe(1);
    expect(tx.userActivity.createMany).not.toHaveBeenCalled();
  });

  it('fails the event when it disappeared during the Go attempt', async () => {
    claim([activityEvent()]);
    fetchMock.mockRejectedValueOnce(new Error('timeout'));
    findUnique
      .mockResolvedValueOnce(null) // durable-state check inside tryExecuteOutboxEventInGo
      .mockResolvedValueOnce({ processedAt: null, notificationsPublishedAt: null, lockedBy: WORKER, notificationFanoutAttempts: 0 }); // retry routing
    queryRaw.mockResolvedValueOnce([{ id: 'e1' }]);
    await expect(processOutboxBatch(WORKER)).resolves.toBe(1);
    expect(errorLog).toHaveBeenCalledWith(
      'Outbox event processing failed; retry persisted',
      expect.objectContaining({ eventId: 'e1' })
    );
  });

  it('skips the Go call entirely when execution is disallowed', async () => {
    claim([activityEvent()]);
    await expect(processOutboxBatch(WORKER, false)).resolves.toBe(1);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(tx.userActivity.createMany).toHaveBeenCalledTimes(1);
  });
});

describe('CACHE_GENERATION_BUMP', () => {
  const bumpEvent = (over: Record<string, unknown> = {}) => ({
    id: 'e2',
    eventType: 'CACHE_GENERATION_BUMP',
    idempotencyKey: 'key-2',
    attempts: 1,
    payload: { genKey: 'gen:ads', retryRequiredGenKeys: ['gen:stores'], retryDependentGenKeys: ['gen:home'] },
    ...over,
  });

  it('bumps the source, required and dependent generations inside the lock', async () => {
    claim([bumpEvent()]);
    bump.mockResolvedValue(true);
    (withHomeInvalidationDependents as jest.Mock).mockReturnValueOnce(['gen:home', 'gen:recommendations']);
    await expect(processOutboxBatch(WORKER)).resolves.toBe(1);
    expect(bump.mock.calls.map(call => call[0])).toEqual(['gen:ads', 'gen:stores', 'gen:home', 'gen:recommendations']);
    expect(tx.outboxEvent.updateMany).toHaveBeenCalledTimes(1);
  });

  it('schedules a retry when Redis rejects a bump', async () => {
    claim([bumpEvent()]);
    bump.mockResolvedValueOnce(false);
    findUnique.mockResolvedValueOnce({ processedAt: null, notificationsPublishedAt: null, lockedBy: WORKER, notificationFanoutAttempts: 0 });
    queryRaw.mockResolvedValueOnce([{ id: 'e2' }]);
    await expect(processOutboxBatch(WORKER)).resolves.toBe(1);
    expect(errorLog).toHaveBeenCalledWith(
      'Outbox event processing failed; retry persisted',
      expect.objectContaining({ eventId: 'e2' })
    );
  });

  it('rejects an invalid genKey', async () => {
    claim([bumpEvent({ payload: { genKey: '' } })]);
    findUnique.mockResolvedValueOnce({ processedAt: null, notificationsPublishedAt: null, lockedBy: WORKER, notificationFanoutAttempts: 0 });
    queryRaw.mockResolvedValueOnce([{ id: 'e2' }]);
    await expect(processOutboxBatch(WORKER)).resolves.toBe(1);
    expect(bump).not.toHaveBeenCalled();
    expect(errorLog).toHaveBeenCalled();
  });
});

describe('EDGE_CACHE_PURGE', () => {
  const purgeEvent = (over: Record<string, unknown> = {}) => ({
    id: 'e3',
    eventType: 'EDGE_CACHE_PURGE',
    idempotencyKey: 'key-3',
    attempts: 1,
    payload: { tags: ['tag:a', 'tag:b'] },
    ...over,
  });

  it('delivers the tags and acknowledges the event', async () => {
    claim([purgeEvent()]);
    purge.mockResolvedValueOnce(undefined);
    updateMany.mockResolvedValueOnce({ count: 1 });
    await expect(processOutboxBatch(WORKER)).resolves.toBe(1);
    expect(purge).toHaveBeenCalledWith(['tag:a', 'tag:b']);
    expect(updateMany).toHaveBeenCalledTimes(1);
  });

  it('retries on invalid tags without calling the purge provider', async () => {
    claim([purgeEvent({ payload: { tags: ['bad tag with spaces'] } })]);
    findUnique.mockResolvedValueOnce({ processedAt: null, notificationsPublishedAt: null, lockedBy: WORKER, notificationFanoutAttempts: 0 });
    queryRaw.mockResolvedValueOnce([{ id: 'e3' }]);
    await expect(processOutboxBatch(WORKER)).resolves.toBe(1);
    expect(purge).not.toHaveBeenCalled();
    expect(errorLog).toHaveBeenCalled();
  });

  it('retries when the acknowledgement loses the lease', async () => {
    claim([purgeEvent()]);
    purge.mockResolvedValueOnce(undefined);
    updateMany.mockResolvedValueOnce({ count: 0 });
    findUnique.mockResolvedValueOnce({ processedAt: null, notificationsPublishedAt: null, lockedBy: WORKER, notificationFanoutAttempts: 0 });
    queryRaw.mockResolvedValueOnce([{ id: 'e3' }]);
    await expect(processOutboxBatch(WORKER)).resolves.toBe(1);
    expect(errorLog).toHaveBeenCalled();
  });
});

describe('retry mechanics', () => {
  it('quarantines the event after MAX_PROCESSING_ATTEMPTS', async () => {
    claim([activityEvent({ id: 'e9', eventType: 'NOPE_TYPE', attempts: 25 })]);
    findUnique.mockResolvedValueOnce({ processedAt: null, notificationsPublishedAt: null, lockedBy: WORKER, notificationFanoutAttempts: 0 });
    updateMany.mockResolvedValueOnce({ count: 1 });
    await expect(processOutboxBatch(WORKER)).resolves.toBe(1);
    expect(updateMany).toHaveBeenCalledTimes(1);
    const [args] = updateMany.mock.calls[0];
    expect(args.data.deadLetterAt).toBeInstanceOf(Date);
    expect(errorLog).toHaveBeenCalledWith(
      'Outbox event moved to dead-letter quarantine after bounded retries; payload retained for recovery',
      expect.objectContaining({ eventId: 'e9', attempts: 25 })
    );
    expect(queryRaw).toHaveBeenCalledTimes(1); // claim only, no backoff update
  });

  it('warns instead of quarantining when the lease is already gone', async () => {
    claim([activityEvent({ id: 'e9', eventType: 'NOPE_TYPE', attempts: 25 })]);
    findUnique.mockResolvedValueOnce({ processedAt: null, notificationsPublishedAt: null, lockedBy: WORKER, notificationFanoutAttempts: 0 });
    updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(processOutboxBatch(WORKER)).resolves.toBe(1);
    expect(warnLog).toHaveBeenCalledWith(
      'Outbox event was not quarantined because this worker no longer owns the event lease',
      expect.objectContaining({ eventId: 'e9' })
    );
  });

  it('schedules the dedicated fan-out retry for committed-but-unpublished events', async () => {
    claim([activityEvent({ id: 'e8', eventType: 'NOPE_TYPE' })]);
    findUnique.mockResolvedValueOnce({
      processedAt: new Date(),
      notificationsPublishedAt: null,
      lockedBy: WORKER,
      notificationFanoutAttempts: 3,
    });
    queryRaw.mockResolvedValueOnce([{ id: 'e8' }]); // fan-out retry update
    await expect(processOutboxBatch(WORKER)).resolves.toBe(1);
    expect(queryRaw).toHaveBeenCalledTimes(2);
    expect(errorLog).not.toHaveBeenCalledWith(
      'Outbox event processing failed; retry persisted',
      expect.anything()
    );
  });

  it('dead-letters the fan-out after its own attempt budget', async () => {
    claim([activityEvent({ id: 'e8', eventType: 'NOPE_TYPE' })]);
    findUnique.mockResolvedValueOnce({
      processedAt: new Date(),
      notificationsPublishedAt: null,
      lockedBy: WORKER,
      notificationFanoutAttempts: 11, // +1 = 12 = NOTIFICATION_FANOUT_MAX_ATTEMPTS
    });
    queryRaw.mockResolvedValueOnce([{ id: 'e8' }]);
    await expect(processOutboxBatch(WORKER)).resolves.toBe(1);
    expect(errorLog).toHaveBeenCalledWith(
      'Outbox notification fan-out exhausted retries and was dead-lettered',
      expect.objectContaining({ eventId: 'e8', attempts: 12 })
    );
  });

  it('logs instead of mislabeling when the retry itself cannot be persisted', async () => {
    claim([activityEvent({ id: 'e7', eventType: 'NOPE_TYPE' })]);
    findUnique.mockRejectedValueOnce(new Error('db down'));
    await expect(processOutboxBatch(WORKER)).resolves.toBe(1);
    expect(errorLog).toHaveBeenCalledWith(
      'Outbox retry persistence failed; event remains eligible for lease recovery',
      expect.objectContaining({ eventId: 'e7' })
    );
  });
});
