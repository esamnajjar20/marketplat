const redis = { hset: jest.fn(), hdel: jest.fn(), hscan: jest.fn() };
const createMany = jest.fn();
const evalScript = jest.fn();
const hasBufferedWork = jest.fn();
const withDistributedLease = jest.fn();
const reportBackgroundFailure = jest.fn();
const executeWithGoFallback = jest.fn();
const runAdvisoryLockedBatch = jest.fn();
const env: any = { buffers: { flushTimersEnabled: true } };
const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };

jest.mock('../../src/config/redis', () => ({ bufferRedis: redis }));
jest.mock('../../src/config/prisma', () => ({ prisma: { analyticsEvent: { createMany } } }));
jest.mock('../../src/config/env', () => ({ env }));
jest.mock('../../src/shared/observability/logger', () => ({ logger }));
jest.mock('../../src/shared/redis/evalScript', () => ({
  evalScript: (...a: unknown[]) => evalScript(...a),
  hasBufferedWork: (...a: unknown[]) => hasBufferedWork(...a),
}));
jest.mock('../../src/shared/jobs/distributedLease', () => ({
  withDistributedLease: (...a: unknown[]) => withDistributedLease(...a),
}));
jest.mock('../../src/shared/jobs/backgroundTask', () => ({
  reportBackgroundFailure: (...a: unknown[]) => reportBackgroundFailure(...a),
}));
jest.mock('../../src/shared/go-worker/executeWithFallback', () => ({
  executeWithGoFallback: (...a: unknown[]) => executeWithGoFallback(...a),
  runAdvisoryLockedBatch: (...a: unknown[]) => runAdvisoryLockedBatch(...a),
}));

import { AnalyticsEventType } from '@prisma/client';
import { analyticsBuffer } from '../../src/modules/platform/analytics/analytics.buffer';

const EV = Object.values(AnalyticsEventType)[0];
const good = (over: Record<string, unknown> = {}, ev: Record<string, unknown> = {}) =>
  JSON.stringify({
    userId: 'u1',
    createdAt: '2026-01-02T03:04:05.000Z',
    event: { eventId: 'e1', event: EV, sessionId: 's1', metadata: { a: 1 }, path: '/x', referrer: '/y', ...ev },
    ...over,
  });
const stage = (items: string[]) => evalScript.mockResolvedValueOnce(JSON.stringify(items));
const emptyStage = () => evalScript.mockResolvedValue('[]');
const noInflight = () => redis.hscan.mockResolvedValue(['0', []]);

beforeEach(() => {
  jest.clearAllMocks();
  jest.useRealTimers();
  env.buffers.flushTimersEnabled = true;
  redis.hset.mockResolvedValue(1);
  redis.hdel.mockResolvedValue(1);
  createMany.mockResolvedValue({ count: 1 });
  noInflight();
});

describe('analyticsBuffer.flush staging', () => {
  it('stops at the first empty batch', async () => {
    emptyStage();
    await analyticsBuffer.flush();
    expect(evalScript).toHaveBeenCalledTimes(1);
    expect(createMany).not.toHaveBeenCalled();
  });
  it('passes the keys, a generated api_ batch id and the 500 batch size', async () => {
    emptyStage();
    await analyticsBuffer.flush();
    const a = evalScript.mock.calls[0];
    expect(a[0]).toBe(redis);
    expect(a[2]).toBe(2);
    expect(a[3]).toBe('analytics_buffer:pending');
    expect(a[4]).toBe('analytics_buffer:inflight');
    expect(a[5]).toMatch(/^api_[0-9a-f-]{36}$/);
    expect(a[6]).toBe('500');
  });
  it('persists a staged batch and acknowledges it', async () => {
    stage([good()]);
    emptyStage();
    await analyticsBuffer.flush();
    expect(createMany).toHaveBeenCalledTimes(1);
    const arg = createMany.mock.calls[0][0];
    expect(arg.skipDuplicates).toBe(true);
    expect(arg.data[0]).toMatchObject({
      id: 'e1', event: EV, sessionId: 's1', userId: 'u1', metadata: { a: 1 }, path: '/x', referrer: '/y',
    });
    expect(arg.data[0].createdAt).toEqual(new Date('2026-01-02T03:04:05.000Z'));
    expect(redis.hdel).toHaveBeenCalledWith('analytics_buffer:inflight', expect.stringMatching(/^api_/));
  });
  it('processes at most 5 batches per flush', async () => {
    let n = 0;
    evalScript.mockImplementation(async () => JSON.stringify([good({}, { eventId: `e${n++}` })]));
    await analyticsBuffer.flush();
    expect(evalScript).toHaveBeenCalledTimes(5);
    expect(createMany).toHaveBeenCalledTimes(5);
  });
  it('rejects a non-string staging response', async () => {
    evalScript.mockResolvedValue(5);
    await expect(analyticsBuffer.flush()).rejects.toThrow('unexpected Redis response');
    expect(logger.error).toHaveBeenCalled();
  });
  it('rejects a staging response that is not a string array', async () => {
    evalScript.mockResolvedValue(JSON.stringify([1, 2]));
    await expect(analyticsBuffer.flush()).rejects.toThrow('invalid batch');
  });
  it('rejects a staging response that is not an array', async () => {
    evalScript.mockResolvedValue('{}');
    await expect(analyticsBuffer.flush()).rejects.toThrow('invalid batch');
  });
  it('rejects unparsable staging JSON', async () => {
    evalScript.mockResolvedValue('nope');
    await expect(analyticsBuffer.flush()).rejects.toThrow();
  });
  it('shares one in-flight flush between concurrent callers', async () => {
    let release!: (v: string) => void;
    evalScript.mockImplementation(() => new Promise<string>(r => (release = r)));
    const a = analyticsBuffer.flush();
    const b = analyticsBuffer.flush();
    await new Promise(r => setImmediate(r));
    expect(evalScript).toHaveBeenCalledTimes(1);
    release('[]');
    await Promise.all([a, b]);
  });
  it('allows a new flush after a failed one', async () => {
    evalScript.mockResolvedValueOnce(7);
    await expect(analyticsBuffer.flush()).rejects.toThrow();
    emptyStage();
    await expect(analyticsBuffer.flush()).resolves.toBeUndefined();
  });
});

describe('analyticsBuffer.flush event validation', () => {
  const runOne = async (raw: string) => {
    stage([raw]);
    emptyStage();
    await analyticsBuffer.flush();
  };
  const dead = () => redis.hset.mock.calls.map(c => c.slice(1));

  it('dead-letters invalid JSON', async () => {
    await runOne('{bad');
    expect(redis.hset.mock.calls[0][0]).toBe('analytics_buffer:dead_letter');
    expect(JSON.parse(dead()[0][1]).reason).toBe('invalid JSON');
    expect(createMany).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalled();
  });
  it.each([['null'], ['[]'], ['"str"'], ['5']])('dead-letters non-object %s', async raw => {
    await runOne(raw);
    expect(JSON.parse(dead()[0][1]).reason).toBe('event must be an object');
  });
  it.each([
    ['missing event', { event: undefined }],
    ['event is an array', { event: [] }],
    ['bad createdAt', { createdAt: 'nope' }],
    ['non-string createdAt', { createdAt: 5 }],
    ['undefined userId', { userId: undefined }],
    ['numeric userId', { userId: 5 }],
  ])('dead-letters %s', async (_n, over) => {
    await runOne(good(over as any));
    expect(JSON.parse(dead()[0][1]).reason).toBe('invalid analytics event shape');
    expect(createMany).not.toHaveBeenCalled();
  });
  it.each([
    ['empty eventId', { eventId: '  ' }],
    ['long eventId', { eventId: 'x'.repeat(101) }],
    ['unknown event type', { event: 'NOT_A_REAL_EVENT' }],
    ['empty sessionId', { sessionId: '' }],
    ['long sessionId', { sessionId: 's'.repeat(101) }],
    ['array metadata', { metadata: [1] }],
    ['string metadata', { metadata: 'x' }],
    ['huge metadata', { metadata: { k: 'x'.repeat(10_001) } }],
    ['long path', { path: '/'.repeat(501) }],
    ['numeric path', { path: 5 }],
    ['long referrer', { referrer: 'r'.repeat(501) }],
    ['numeric referrer', { referrer: 5 }],
  ])('dead-letters %s', async (_n, ev) => {
    await runOne(good({}, ev as any));
    expect(JSON.parse(dead()[0][1]).reason).toBe('invalid analytics event shape');
  });
  it('accepts a null userId (anonymous visitor)', async () => {
    await runOne(good({ userId: null }));
    expect(createMany.mock.calls[0][0].data[0].userId).toBeNull();
  });
  it('accepts missing optional fields', async () => {
    stage([JSON.stringify({ userId: null, createdAt: '2026-01-01T00:00:00Z', event: { eventId: 'e9', event: EV, sessionId: 's' } })]);
    emptyStage();
    await analyticsBuffer.flush();
    const row = createMany.mock.calls[0][0].data[0];
    expect(row.path).toBeUndefined();
    expect(row.referrer).toBeUndefined();
    expect(row).not.toHaveProperty('metadata');
  });
  it('omits metadata when it is null', async () => {
    await runOne(good({}, { metadata: null }));
    expect(createMany.mock.calls[0][0].data[0]).not.toHaveProperty('metadata');
  });
  it('treats a repeated eventId as a duplicate, not dead letter', async () => {
    stage([good(), good()]);
    emptyStage();
    await analyticsBuffer.flush();
    expect(createMany.mock.calls[0][0].data).toHaveLength(1);
    expect(redis.hset).not.toHaveBeenCalled();
    expect(logger.debug).toHaveBeenCalled();
  });
  it('keeps valid events while dead-lettering the bad ones in one batch', async () => {
    stage([good(), '{bad', good({}, { eventId: 'e2' })]);
    emptyStage();
    await analyticsBuffer.flush();
    expect(createMany.mock.calls[0][0].data).toHaveLength(2);
    const args = redis.hset.mock.calls[0];
    expect(args[0]).toBe('analytics_buffer:dead_letter');
    expect(args[1]).toMatch(/^api_.+:1$/);
  });
  it('acknowledges a batch made only of dead letters', async () => {
    await runOne('{bad');
    expect(redis.hdel).toHaveBeenCalled();
  });
  it('does not acknowledge when the database write fails', async () => {
    createMany.mockRejectedValue(new Error('db'));
    stage([good()]);
    await expect(analyticsBuffer.flush()).rejects.toThrow('db');
    expect(redis.hdel).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalled();
  });
});

describe('analyticsBuffer.flush inflight recovery', () => {
  it('replays inflight batches before staging new ones', async () => {
    redis.hscan.mockResolvedValue(['0', ['api_old', JSON.stringify([good()])]]);
    emptyStage();
    await analyticsBuffer.flush();
    expect(redis.hscan).toHaveBeenCalledWith('analytics_buffer:inflight', '0', 'COUNT', '5');
    expect(createMany).toHaveBeenCalledTimes(1);
    expect(redis.hdel).toHaveBeenCalledWith('analytics_buffer:inflight', 'api_old');
  });
  it('replays several inflight batches in order', async () => {
    redis.hscan.mockResolvedValue(['9', ['b1', JSON.stringify([good()]), 'b2', JSON.stringify([good({}, { eventId: 'e2' })])]]);
    emptyStage();
    await analyticsBuffer.flush();
    expect(redis.hdel.mock.calls.map(c => c[1])).toEqual(['b1', 'b2']);
  });
  it('fails on a malformed HSCAN reply', async () => {
    redis.hscan.mockResolvedValue(['0', ['only-one']]);
    await expect(analyticsBuffer.flush()).rejects.toThrow('malformed analytics batches');
  });
  it('fails on a non-array HSCAN field list', async () => {
    redis.hscan.mockResolvedValue(['0', 'x']);
    await expect(analyticsBuffer.flush()).rejects.toThrow('malformed analytics batches');
  });
  it('fails when an inflight payload is not a string array', async () => {
    redis.hscan.mockResolvedValue(['0', ['bad', JSON.stringify({ a: 1 })]]);
    await expect(analyticsBuffer.flush()).rejects.toThrow('is not a string array');
  });
  it('fails when an inflight payload contains non-strings', async () => {
    redis.hscan.mockResolvedValue(['0', ['bad2', JSON.stringify([1])]]);
    await expect(analyticsBuffer.flush()).rejects.toThrow('bad2');
  });
});

describe('analyticsBuffer timer', () => {
  afterEach(async () => {
    jest.useRealTimers();
    executeWithGoFallback.mockResolvedValue('completed');
    await analyticsBuffer.stopFlushTimer();
  });
  it('does nothing when flush timers are disabled', () => {
    env.buffers.flushTimersEnabled = false;
    jest.useFakeTimers();
    analyticsBuffer.startFlushTimer();
    jest.advanceTimersByTime(120_000);
    expect(hasBufferedWork).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('disabled'));
  });
  it('skips the lease when there is no buffered work', async () => {
    jest.useFakeTimers();
    hasBufferedWork.mockResolvedValue(false);
    analyticsBuffer.startFlushTimer();
    await jest.advanceTimersByTimeAsync(30_000);
    expect(hasBufferedWork).toHaveBeenCalledWith(redis, 'analytics_buffer:pending', 'analytics_buffer:inflight');
    expect(withDistributedLease).not.toHaveBeenCalled();
  });
  it('takes the lease and flushes through the worker when work exists', async () => {
    jest.useFakeTimers();
    hasBufferedWork.mockResolvedValue(true);
    executeWithGoFallback.mockResolvedValue('completed');
    withDistributedLease.mockImplementation(async (_r: unknown, _k: string, fn: () => Promise<unknown>) => fn());
    analyticsBuffer.startFlushTimer();
    await jest.advanceTimersByTimeAsync(30_000);
    expect(withDistributedLease).toHaveBeenCalledWith(
      redis,
      'marketplat:lease:analytics-buffer-flush',
      expect.any(Function),
      { ttlMs: 30_000, renewEveryMs: 5_000, retainLeaseUntilExpiry: true }
    );
    const call = executeWithGoFallback.mock.calls[0][0];
    expect(call.jobName).toBe('analytics-buffer-flush');
    expect(call.path).toBe('/internal/jobs/analytics-buffer-flush');
    expect(call.timeoutMs).toBe(20_000);
  });
  it('does not start a second timer', async () => {
    jest.useFakeTimers();
    hasBufferedWork.mockResolvedValue(false);
    analyticsBuffer.startFlushTimer();
    analyticsBuffer.startFlushTimer();
    await jest.advanceTimersByTimeAsync(30_000);
    expect(hasBufferedWork).toHaveBeenCalledTimes(1);
  });
  it('reports a background failure instead of throwing', async () => {
    jest.useFakeTimers();
    hasBufferedWork.mockRejectedValue(new Error('redis down'));
    analyticsBuffer.startFlushTimer();
    await jest.advanceTimersByTimeAsync(30_000);
    expect(reportBackgroundFailure).toHaveBeenCalledWith(
      'apps/api/src/modules/platform/analytics/analytics.buffer.ts',
      expect.any(Error)
    );
  });
  it('stopFlushTimer clears the interval and does a final worker flush', async () => {
    jest.useFakeTimers();
    hasBufferedWork.mockResolvedValue(false);
    executeWithGoFallback.mockResolvedValue('completed');
    analyticsBuffer.startFlushTimer();
    await analyticsBuffer.stopFlushTimer();
    await jest.advanceTimersByTimeAsync(90_000);
    expect(hasBufferedWork).not.toHaveBeenCalled();
    expect(executeWithGoFallback).toHaveBeenCalledTimes(1);
  });
});

describe('worker flush and Express fallback', () => {
  it('the validateResult guard accepts a full numeric result only', async () => {
    executeWithGoFallback.mockResolvedValue('completed');
    await analyticsBuffer.stopFlushTimer();
    const { validateResult } = executeWithGoFallback.mock.calls[0][0];
    const ok = { popped: 1, backlog: 0, inserted: 1, duplicates: 0, invalid: 0, batchesStaged: 1, batchesRetried: 0 };
    expect(validateResult(ok)).toBe(true);
    expect(validateResult({ ...ok, popped: '1' })).toBe(false);
    expect(validateResult({ ...ok, backlog: Infinity })).toBe(false);
    expect(validateResult({ ...ok, invalid: NaN })).toBe(false);
    const { popped, ...missing } = ok;
    expect(validateResult(missing)).toBe(false);
    expect(validateResult(null)).toBe(false);
    expect(validateResult([])).toBe(false);
    expect(validateResult('x')).toBe(false);
  });
  it('fallback runs flush under the advisory lock and reports completed', async () => {
    executeWithGoFallback.mockImplementation(async (o: any) => o.runExpressFallback());
    runAdvisoryLockedBatch.mockImplementation(async (_p: unknown, _id: bigint, fn: () => Promise<void>) => {
      await fn();
      return { acquired: true };
    });
    emptyStage();
    await expect(analyticsBuffer.stopFlushTimer()).resolves.toBeUndefined();
    const args = runAdvisoryLockedBatch.mock.calls[0];
    expect(args[1]).toBe(731904305n);
    expect(args[3]).toEqual({ maxWaitMs: 2_000, transactionTimeoutMs: 95_000 });
    expect(evalScript).toHaveBeenCalled();
  });
  it('fallback reports busy when the lock is not acquired', async () => {
    let result: unknown;
    executeWithGoFallback.mockImplementation(async (o: any) => (result = await o.runExpressFallback()));
    runAdvisoryLockedBatch.mockResolvedValue({ acquired: false });
    await analyticsBuffer.stopFlushTimer();
    expect(result).toBe('busy');
  });
  it('concurrent stop calls share one worker flush', async () => {
    let release!: (v: string) => void;
    executeWithGoFallback.mockImplementation(() => new Promise<string>(r => (release = r)));
    const a = analyticsBuffer.stopFlushTimer();
    const b = analyticsBuffer.stopFlushTimer();
    expect(executeWithGoFallback).toHaveBeenCalledTimes(1);
    release('completed');
    await Promise.all([a, b]);
  });
});
