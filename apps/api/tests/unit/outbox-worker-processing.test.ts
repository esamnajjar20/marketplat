/**
 * Behavioural tests for the outbox worker: claims, event dispatch, ownership-checked
 * acknowledgement, retry/backoff and dead-letter quarantine. Prisma and every outbound
 * integration are mocked; the worker's real control flow runs.
 */
const mockTx = {
  $queryRaw: jest.fn(),
  userActivity: { createMany: jest.fn() },
  outboxEvent: { updateMany: jest.fn() },
};
const mockPrisma = {
  $queryRaw: jest.fn(),
  $transaction: jest.fn(),
  outboxEvent: { findUnique: jest.fn(), updateMany: jest.fn() },
};

jest.mock('../../src/config/prisma', () => ({ prisma: mockPrisma }));
jest.mock('../../src/shared/observability/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../src/shared/go-worker/goWorkerConfig', () => ({
  getGoWorkerBaseUrl: jest.fn(() => ''),
  getGoWorkerToken: jest.fn(() => ''),
}));
jest.mock('../../src/shared/cache/swrCache', () => ({ bumpGeneration: jest.fn() }));
jest.mock('../../src/shared/cache/edgePurge', () => ({ deliverEdgePurgeTags: jest.fn() }));

import { processOutboxBatch } from '../../src/shared/outbox/outbox.worker';
import { logger } from '../../src/shared/observability/logger';
import { bumpGeneration } from '../../src/shared/cache/swrCache';
import { deliverEdgePurgeTags } from '../../src/shared/cache/edgePurge';

const WORKER = 'worker-1';

function makeEvent(overrides: Record<string, unknown> = {}) {
  return {
    id: 'evt-1',
    eventType: 'USER_ACTIVITY_RECORD',
    idempotencyKey: 'key-1',
    payload: { userId: 'u1', type: 'AD_CREATED', title: 'Posted an ad' },
    attempts: 1,
    ...overrides,
  };
}

function claim(...events: unknown[]) {
  mockPrisma.$queryRaw.mockResolvedValueOnce(events);
}

describe('processOutboxBatch', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockPrisma.$transaction.mockImplementation(async (fn: (tx: typeof mockTx) => unknown) =>
      fn(mockTx)
    );
    mockTx.$queryRaw.mockResolvedValue([{ locked: true }]);
    mockTx.userActivity.createMany.mockResolvedValue({ count: 1 });
    mockTx.outboxEvent.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.outboxEvent.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.outboxEvent.findUnique.mockResolvedValue(null);
    (bumpGeneration as jest.Mock).mockResolvedValue(true);
    (deliverEdgePurgeTags as jest.Mock).mockResolvedValue(undefined);
  });

  it('returns 0 and does nothing when no event can be claimed', async () => {
    claim();
    await expect(processOutboxBatch(WORKER)).resolves.toBe(0);
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  describe('USER_ACTIVITY_RECORD', () => {
    it('writes the activity row with an outbox-scoped idempotency key and acknowledges the lease', async () => {
      claim(
        makeEvent({
          payload: {
            userId: 'u1',
            type: 'AD_CREATED',
            title: 'T',
            description: 'D',
            entityType: 'AD',
            entityId: 'a1',
            metadata: { x: 1 },
          },
        })
      );
      await expect(processOutboxBatch(WORKER)).resolves.toBe(1);
      expect(mockTx.userActivity.createMany).toHaveBeenCalledWith({
        data: [
          {
            userId: 'u1',
            type: 'AD_CREATED',
            title: 'T',
            description: 'D',
            entityType: 'AD',
            entityId: 'a1',
            metadata: { x: 1 },
            idempotencyKey: 'outbox:key-1',
          },
        ],
        skipDuplicates: true,
      });
      expect(mockTx.outboxEvent.updateMany).toHaveBeenCalledWith({
        where: { id: 'evt-1', lockedBy: WORKER, processedAt: null },
        data: expect.objectContaining({
          lockedAt: null,
          lockedBy: null,
          lastError: null,
          processedAt: expect.any(Date),
        }),
      });
    });

    it('defaults optional fields to null and omits metadata when absent', async () => {
      claim(makeEvent());
      await processOutboxBatch(WORKER);
      const row = mockTx.userActivity.createMany.mock.calls[0][0].data[0];
      expect(row).toMatchObject({ description: null, entityType: null, entityId: null });
      expect(row).not.toHaveProperty('metadata');
    });

    it('skips the write when another consumer holds the advisory execution lock', async () => {
      mockTx.$queryRaw.mockResolvedValue([{ locked: false }]);
      claim(makeEvent());
      await processOutboxBatch(WORKER);
      expect(mockTx.userActivity.createMany).not.toHaveBeenCalled();
      expect(mockTx.outboxEvent.updateMany).not.toHaveBeenCalled();
    });

    it('schedules a retry when the lease was lost before acknowledgement', async () => {
      mockTx.outboxEvent.updateMany.mockResolvedValue({ count: 0 });
      mockPrisma.$queryRaw
        .mockResolvedValueOnce([makeEvent()])
        .mockResolvedValueOnce([{ id: 'evt-1' }]);
      await processOutboxBatch(WORKER);
      expect(logger.error).toHaveBeenCalledWith(
        'Outbox event processing failed; retry persisted',
        expect.objectContaining({ eventId: 'evt-1', delayMs: 1_000 })
      );
    });

    it.each([
      [null, 'User-activity payload must be an object'],
      [[], 'User-activity payload must be an object'],
      [{ userId: 'u1', type: 'X' }, 'User-activity payload is missing required fields'],
      [{ userId: '', type: 'X', title: 't' }, 'User-activity payload is missing required fields'],
    ])('rejects malformed payload %j', async (payload, message) => {
      mockPrisma.$queryRaw
        .mockResolvedValueOnce([makeEvent({ payload })])
        .mockResolvedValueOnce([{ id: 'evt-1' }]);
      await processOutboxBatch(WORKER);
      expect(mockTx.userActivity.createMany).not.toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalledWith(
        'Outbox event processing failed; retry persisted',
        expect.objectContaining({ error: expect.objectContaining({ message }) })
      );
    });
  });

  describe('EDGE_CACHE_PURGE', () => {
    const edge = (payload: unknown) =>
      makeEvent({ id: 'evt-2', eventType: 'EDGE_CACHE_PURGE', payload });

    it('purges the tags then acknowledges with an ownership check', async () => {
      claim(edge({ tags: ['ads', 'home'] }));
      await processOutboxBatch(WORKER);
      expect(deliverEdgePurgeTags).toHaveBeenCalledWith(['ads', 'home']);
      expect(mockPrisma.outboxEvent.updateMany).toHaveBeenCalledWith({
        where: { id: 'evt-2', lockedBy: WORKER, processedAt: null },
        data: expect.objectContaining({ lockedBy: null, lastError: null }),
      });
    });

    it.each([
      ['non-object payload', null, 'Edge-cache purge outbox payload must be an object'],
      ['array payload', [], 'Edge-cache purge outbox payload must be an object'],
      ['missing tags', {}, 'invalid tags'],
      ['empty tags', { tags: [] }, 'invalid tags'],
      ['too many tags', { tags: Array.from({ length: 101 }, (_, i) => `t${i}`) }, 'invalid tags'],
      ['non-string tag', { tags: [1] }, 'invalid tags'],
      ['empty tag', { tags: [''] }, 'invalid tags'],
      ['tag too long', { tags: ['a'.repeat(257)] }, 'invalid tags'],
      ['tag with whitespace', { tags: ['a b'] }, 'invalid tags'],
    ])('does not purge for %s', async (_name, payload, message) => {
      mockPrisma.$queryRaw
        .mockResolvedValueOnce([edge(payload)])
        .mockResolvedValueOnce([{ id: 'evt-2' }]);
      await processOutboxBatch(WORKER);
      expect(deliverEdgePurgeTags).not.toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalledWith(
        'Outbox event processing failed; retry persisted',
        expect.objectContaining({
          error: expect.objectContaining({ message: expect.stringContaining(message) }),
        })
      );
    });

    it('retries when the lease is lost after the purge', async () => {
      mockPrisma.outboxEvent.updateMany.mockResolvedValue({ count: 0 });
      mockPrisma.$queryRaw
        .mockResolvedValueOnce([edge({ tags: ['ads'] })])
        .mockResolvedValueOnce([{ id: 'evt-2' }]);
      await processOutboxBatch(WORKER);
      expect(logger.error).toHaveBeenCalledWith(
        'Outbox event processing failed; retry persisted',
        expect.objectContaining({
          error: expect.objectContaining({
            message: 'Outbox lease lost before edge-cache purge acknowledgement',
          }),
        })
      );
    });
  });

  describe('CACHE_GENERATION_BUMP', () => {
    const bump = (payload: unknown) =>
      makeEvent({ id: 'evt-3', eventType: 'CACHE_GENERATION_BUMP', payload });

    it('bumps the source key, then required keys, then dependents, and acknowledges', async () => {
      claim(
        bump({
          genKey: 'gen:ads',
          retryRequiredGenKeys: ['gen:stores'],
          retryDependentGenKeys: ['gen:other'],
        })
      );
      await processOutboxBatch(WORKER);
      const keys = (bumpGeneration as jest.Mock).mock.calls.map(c => c[0]);
      expect(keys.slice(0, 2)).toEqual(['gen:ads', 'gen:stores']);
      expect(keys).toContain('gen:other');
      expect(keys.indexOf('gen:other')).toBeGreaterThan(1);
      for (const call of (bumpGeneration as jest.Mock).mock.calls) {
        expect(call[1]).toEqual({ persistRetry: false });
      }
      expect(mockTx.outboxEvent.updateMany).toHaveBeenCalledTimes(1);
    });

    it('does nothing when another consumer holds the execution lock', async () => {
      mockTx.$queryRaw.mockResolvedValue([{ locked: false }]);
      claim(bump({ genKey: 'gen:ads' }));
      await processOutboxBatch(WORKER);
      expect(bumpGeneration).not.toHaveBeenCalled();
    });

    it.each([
      ['payload not an object', null, 'Cache-generation outbox payload must be an object'],
      ['missing genKey', {}, 'invalid genKey'],
      ['genKey too long', { genKey: 'k'.repeat(513) }, 'invalid genKey'],
      [
        'bad required list',
        { genKey: 'g', retryRequiredGenKeys: 'x' },
        'invalid required generation keys',
      ],
      [
        'too many required keys',
        { genKey: 'g', retryRequiredGenKeys: Array(11).fill('k') },
        'invalid required generation keys',
      ],
      [
        'bad dependent list',
        { genKey: 'g', retryDependentGenKeys: [1] },
        'invalid dependent generation keys',
      ],
    ])('rejects %s', async (_name, payload, message) => {
      mockPrisma.$queryRaw
        .mockResolvedValueOnce([bump(payload)])
        .mockResolvedValueOnce([{ id: 'evt-3' }]);
      await processOutboxBatch(WORKER);
      expect(bumpGeneration).not.toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalledWith(
        'Outbox event processing failed; retry persisted',
        expect.objectContaining({
          error: expect.objectContaining({ message: expect.stringContaining(message) }),
        })
      );
    });

    it.each([
      ['source', [false], 'Redis generation bump failed for gen:ads'],
      ['required', [true, false], 'Redis required generation bump failed for gen:stores'],
      ['dependent', [true, true, false], 'Redis dependent generation bump failed for gen:other'],
    ])(
      'fails (and does not acknowledge) when the %s bump fails',
      async (_name, results, message) => {
        (results as boolean[]).forEach(r => (bumpGeneration as jest.Mock).mockResolvedValueOnce(r));
        mockPrisma.$queryRaw
          .mockResolvedValueOnce([
            bump({
              genKey: 'gen:ads',
              retryRequiredGenKeys: ['gen:stores'],
              retryDependentGenKeys: ['gen:other'],
            }),
          ])
          .mockResolvedValueOnce([{ id: 'evt-3' }]);
        await processOutboxBatch(WORKER);
        expect(mockTx.outboxEvent.updateMany).not.toHaveBeenCalled();
        expect(logger.error).toHaveBeenCalledWith(
          'Outbox event processing failed; retry persisted',
          expect.objectContaining({
            error: expect.objectContaining({ message: expect.stringContaining(message) }),
          })
        );
      }
    );

    it('fails when the lease is lost before acknowledgement', async () => {
      mockTx.outboxEvent.updateMany.mockResolvedValue({ count: 0 });
      mockPrisma.$queryRaw
        .mockResolvedValueOnce([bump({ genKey: 'gen:ads' })])
        .mockResolvedValueOnce([{ id: 'evt-3' }]);
      await processOutboxBatch(WORKER);
      expect(logger.error).toHaveBeenCalledWith(
        'Outbox event processing failed; retry persisted',
        expect.objectContaining({
          error: expect.objectContaining({
            message: 'Outbox lease lost before cache-generation acknowledgement',
          }),
        })
      );
    });
  });

  describe('failure handling', () => {
    it('quarantines an unsupported event type once attempts are exhausted', async () => {
      claim(makeEvent({ eventType: 'NOPE', attempts: 25 }));
      await processOutboxBatch(WORKER);
      expect(mockPrisma.outboxEvent.updateMany).toHaveBeenCalledWith({
        where: { id: 'evt-1', lockedBy: WORKER, processedAt: null, deadLetterAt: null },
        data: expect.objectContaining({
          deadLetterAt: expect.any(Date),
          lockedBy: null,
          lastError: 'Unsupported outbox event type: NOPE',
        }),
      });
      expect(logger.error).toHaveBeenCalledWith(
        expect.stringContaining('dead-letter quarantine'),
        expect.objectContaining({ eventId: 'evt-1', attempts: 25 })
      );
    });

    it('warns instead of quarantining when the lease is no longer owned', async () => {
      mockPrisma.outboxEvent.updateMany.mockResolvedValue({ count: 0 });
      claim(makeEvent({ eventType: 'NOPE', attempts: 30 }));
      await processOutboxBatch(WORKER);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('not quarantined'),
        expect.objectContaining({ eventId: 'evt-1' })
      );
    });

    it.each([
      [1, 1_000],
      [2, 2_000],
      [4, 8_000],
      [24, 3_600_000],
    ])(
      'backs off exponentially: attempt %i waits %ims (capped at one hour)',
      async (attempts, delayMs) => {
        mockPrisma.$queryRaw
          .mockResolvedValueOnce([makeEvent({ eventType: 'NOPE', attempts })])
          .mockResolvedValueOnce([{ id: 'evt-1' }]);
        await processOutboxBatch(WORKER);
        expect(logger.error).toHaveBeenCalledWith(
          'Outbox event processing failed; retry persisted',
          expect.objectContaining({ delayMs, attempts })
        );
      }
    );

    it('warns when the retry could not be persisted because the lease was lost', async () => {
      mockPrisma.$queryRaw
        .mockResolvedValueOnce([makeEvent({ eventType: 'NOPE' })])
        .mockResolvedValueOnce([]);
      await processOutboxBatch(WORKER);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('retry was not scheduled'),
        expect.objectContaining({ eventId: 'evt-1' })
      );
    });

    it('stringifies non-Error failures and truncates the stored message to 1000 chars', async () => {
      (deliverEdgePurgeTags as jest.Mock).mockRejectedValue('x'.repeat(1500));
      mockPrisma.$queryRaw
        .mockResolvedValueOnce([
          makeEvent({ eventType: 'EDGE_CACHE_PURGE', payload: { tags: ['a'] } }),
        ])
        .mockResolvedValueOnce([{ id: 'evt-1' }]);
      await processOutboxBatch(WORKER);
      expect(mockPrisma.$queryRaw).toHaveBeenCalledTimes(2);
      const lastCallValues = mockPrisma.$queryRaw.mock.calls[1].slice(1);
      expect(lastCallValues).toContain('x'.repeat(1000));
      expect(lastCallValues).not.toContain('x'.repeat(1001));
    });

    it('logs and leaves the event for lease recovery when retry persistence itself throws', async () => {
      mockPrisma.$queryRaw
        .mockResolvedValueOnce([makeEvent({ eventType: 'NOPE' })])
        .mockRejectedValueOnce(new Error('db down'));
      await expect(processOutboxBatch(WORKER)).resolves.toBe(1);
      expect(logger.error).toHaveBeenCalledWith(
        expect.stringContaining('retry persistence failed'),
        expect.objectContaining({ eventId: 'evt-1', workerId: WORKER })
      );
    });

    it('prefers the notification-fanout retry when the event committed but fan-out was not published', async () => {
      mockPrisma.outboxEvent.findUnique.mockResolvedValue({
        processedAt: new Date(),
        notificationsPublishedAt: null,
        lockedBy: WORKER,
        notificationFanoutAttempts: 2,
      });
      mockPrisma.outboxEvent.updateMany.mockResolvedValue({ count: 1 });
      mockPrisma.$queryRaw
        .mockResolvedValueOnce([makeEvent({ eventType: 'NOPE' })])
        .mockResolvedValue([{ id: 'evt-1' }]);
      await processOutboxBatch(WORKER);
      // The ordinary backoff log must not be produced: fan-out retry owns this path.
      expect(logger.error).not.toHaveBeenCalledWith(
        'Outbox event processing failed; retry persisted',
        expect.anything()
      );
    });

    it('processes every claimed event even if an earlier one fails', async () => {
      mockPrisma.$queryRaw
        .mockResolvedValueOnce([
          makeEvent({ id: 'bad', eventType: 'NOPE' }),
          makeEvent({ id: 'good', idempotencyKey: 'k2' }),
        ])
        .mockResolvedValue([{ id: 'bad' }]);
      await expect(processOutboxBatch(WORKER)).resolves.toBe(2);
      expect(mockTx.userActivity.createMany).toHaveBeenCalledTimes(1);
      expect(mockTx.userActivity.createMany.mock.calls[0][0].data[0].idempotencyKey).toBe(
        'outbox:k2'
      );
    });
  });
});
