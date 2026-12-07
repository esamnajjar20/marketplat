/** Coverage batch 21: activity.buffer (all collaborators mocked, real module state). */
const envMock: any = { buffers: { flushTimersEnabled: true } };
jest.mock('../../src/config/env', () => ({ env: envMock }));
jest.mock('../../src/config/redis', () => ({
  bufferRedis: { pipeline: jest.fn(), hgetall: jest.fn(), hdel: jest.fn(), llen: jest.fn(), hlen: jest.fn() },
}));
jest.mock('../../src/config/prisma', () => ({ prisma: { userActivity: { create: jest.fn(), createMany: jest.fn() } } }));
jest.mock('../../src/shared/redis/evalScript', () => ({ evalScript: jest.fn(), hasBufferedWork: jest.fn() }));
jest.mock('../../src/shared/jobs/distributedLease', () => ({ withDistributedLease: jest.fn() }));
jest.mock('../../src/shared/jobs/backgroundTask', () => ({ reportBackgroundFailure: jest.fn() }));
jest.mock('../../src/shared/observability/logger', () => ({ logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn() } }));
jest.mock('../../src/shared/go-worker/executeWithFallback', () => ({ executeWithGoFallback: jest.fn(), runAdvisoryLockedBatch: jest.fn() }));

import { activityBuffer as buf } from '../../src/modules/engagement/activity/activity.buffer';
import { bufferRedis } from '../../src/config/redis';
import { prisma } from '../../src/config/prisma';
import { evalScript, hasBufferedWork } from '../../src/shared/redis/evalScript';
import { withDistributedLease } from '../../src/shared/jobs/distributedLease';
import { reportBackgroundFailure } from '../../src/shared/jobs/backgroundTask';
import { logger } from '../../src/shared/observability/logger';
import { executeWithGoFallback, runAdvisoryLockedBatch } from '../../src/shared/go-worker/executeWithFallback';

const r: any = bufferRedis;
const ua: any = (prisma as any).userActivity;
const input: any = { userId: 'u1', type: 'AD_CREATED', title: 't' };
const entry = (o: any = {}) => JSON.stringify({ userId: 'u1', type: 'AD_CREATED', title: 't', idempotencyKey: 'k1', createdAt: '2026-01-01T00:00:00.000Z', ...o });

beforeEach(() => {
  jest.clearAllMocks();
  envMock.buffers.flushTimersEnabled = true;
  r.hgetall.mockReset().mockResolvedValue({});
  r.hdel.mockReset().mockResolvedValue(1);
  r.llen.mockReset().mockResolvedValue(0);
  r.hlen.mockReset().mockResolvedValue(0);
  r.pipeline.mockReset();
  (evalScript as jest.Mock).mockReset();
  (hasBufferedWork as jest.Mock).mockReset();
  (withDistributedLease as jest.Mock).mockReset();
  (executeWithGoFallback as jest.Mock).mockReset();
  (runAdvisoryLockedBatch as jest.Mock).mockReset();
  ua.create.mockReset().mockResolvedValue({}); ua.createMany.mockReset().mockResolvedValue({ count: 0 });
});

const pipeline = (results: any) => {
  const p: any = { rpush: jest.fn().mockReturnThis(), expire: jest.fn().mockReturnThis(), exec: jest.fn().mockResolvedValue(results) };
  r.pipeline.mockReturnValue(p);
  return p;
};

describe('push', () => {
  it('rpush + expire in one pipeline, with idempotency key and createdAt', async () => {
    const p = pipeline([[null, 1], [null, 1]]);
    await buf.push(input);
    const payload = JSON.parse(p.rpush.mock.calls[0][1]);
    expect(payload).toMatchObject({ userId: 'u1', type: 'AD_CREATED', title: 't' });
    expect(typeof payload.idempotencyKey).toBe('string'); expect(new Date(payload.createdAt).getTime()).not.toBeNaN();
    expect(p.expire).toHaveBeenCalledWith('activity_buffer:pending', 86400);
    expect(ua.create).not.toHaveBeenCalled();
  });
  it('a null exec result is not an error', async () => {
    pipeline(null);
    await buf.push(input);
    expect(ua.create).not.toHaveBeenCalled();
  });
  it('a per-command error falls back to a direct write with the same idempotency key', async () => {
    const p = pipeline([[null, 1], [new Error('READONLY'), null]]);
    await buf.push(input);
    expect(logger.warn).toHaveBeenCalled();
    const key = JSON.parse(p.rpush.mock.calls[0][1]).idempotencyKey;
    expect(ua.create).toHaveBeenCalledWith({ data: { ...input, idempotencyKey: key } });
  });
  it('a thrown redis error falls back; a failing fallback only logs', async () => {
    r.pipeline.mockImplementation(() => { throw new Error('down'); });
    ua.create.mockRejectedValue(new Error('db down'));
    await expect(buf.push(input)).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalledWith('Failed to write user activity (buffer + direct fallback both failed)', expect.objectContaining({ userId: 'u1', type: 'AD_CREATED' }));
  });
});

describe('flush', () => {
  const staged = (items: string[]) => (evalScript as jest.Mock).mockResolvedValue(JSON.stringify(items));

  it('stages a batch and persists valid entries with Date conversion and skipDuplicates', async () => {
    staged([entry()]);
    await buf.flush();
    expect((evalScript as jest.Mock).mock.calls[0].slice(2, 3)).toEqual([2]);
    expect((evalScript as jest.Mock).mock.calls[0][3]).toBe('activity_buffer:pending');
    expect((evalScript as jest.Mock).mock.calls[0][4]).toBe('activity_buffer:inflight');
    expect((evalScript as jest.Mock).mock.calls[0][6]).toBe('500');
    const arg = ua.createMany.mock.calls[0][0];
    expect(arg.skipDuplicates).toBe(true);
    expect(arg.data[0]).toMatchObject({ userId: 'u1', idempotencyKey: 'k1' });
    expect(arg.data[0].createdAt).toEqual(new Date('2026-01-01T00:00:00.000Z'));
    expect(r.hdel).toHaveBeenCalledWith('activity_buffer:inflight', expect.any(String));
  });
  it('empty staged batch persists nothing', async () => {
    staged([]);
    await buf.flush();
    expect(ua.createMany).not.toHaveBeenCalled(); expect(r.hdel).not.toHaveBeenCalled();
  });
  it.each([
    ['not json', 'nope'], ['array entry', '[1]'], ['null entry', 'null'], ['missing userId', entry({ userId: 5 })],
    ['missing type', entry({ type: undefined })], ['bad title', entry({ title: 1 })], ['no key', entry({ idempotencyKey: null })],
    ['bad createdAt type', entry({ createdAt: 5 })], ['invalid date', entry({ createdAt: 'garbage' })],
  ])('drops invalid staged entry (%s) with a warning but keeps valid ones', async (_n, bad) => {
    staged([bad, entry()]);
    await buf.flush();
    expect(ua.createMany.mock.calls[0][0].data).toHaveLength(1);
    expect(logger.warn).toHaveBeenCalledWith('Activity buffer: dropped invalid staged entries', expect.objectContaining({ parseFailures: 1 }));
  });
  it('all-invalid batch: no insert, but the inflight hash entry is still cleared', async () => {
    staged(['nope']);
    await buf.flush();
    expect(ua.createMany).not.toHaveBeenCalled();
    expect(r.hdel).toHaveBeenCalled();
  });
  it('replays leftover inflight batches before staging a new one', async () => {
    r.hgetall.mockResolvedValue({ b1: JSON.stringify([entry()]), b2: JSON.stringify([entry({ idempotencyKey: 'k2' })]) });
    staged([]);
    await buf.flush();
    expect(ua.createMany).toHaveBeenCalledTimes(2);
    expect(r.hdel).toHaveBeenCalledWith('activity_buffer:inflight', 'b1');
    expect(r.hdel).toHaveBeenCalledWith('activity_buffer:inflight', 'b2');
  });
  it.each([
    ['inflight is not an array', JSON.stringify({ a: 1 })],
    ['inflight has non-string items', JSON.stringify([1, 2])],
  ])('a corrupt inflight batch (%s) aborts the flush with a logged error', async (_n, encoded) => {
    r.hgetall.mockResolvedValue({ bad: encoded });
    await expect(buf.flush()).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('flush failed'), expect.any(Object));
    expect(evalScript).not.toHaveBeenCalled();
  });
  it.each([
    ['non-string script result', 42], ['invalid json', 'nope'], ['non-array', JSON.stringify({})], ['non-string items', JSON.stringify([1])],
  ])('staging failure (%s) is logged, never thrown', async (_n, result) => {
    (evalScript as jest.Mock).mockResolvedValue(result);
    await expect(buf.flush()).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('flush failed'), expect.objectContaining({ err: expect.anything() }));
    expect(ua.createMany).not.toHaveBeenCalled();
  });
  it('a db failure leaves the entry inflight (no hdel) and is logged', async () => {
    staged([entry()]);
    ua.createMany.mockRejectedValue(new Error('db'));
    await buf.flush();
    expect(r.hdel).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalled();
  });
  it('concurrent flushes share one in-flight run', async () => {
    let resolve!: (v: string) => void;
    (evalScript as jest.Mock).mockImplementation(() => new Promise<string>(res => { resolve = res; }));
    const a = buf.flush(); const b = buf.flush();
    await new Promise(x => setImmediate(x));
    resolve('[]');
    await Promise.all([a, b]);
    expect(evalScript).toHaveBeenCalledTimes(1);
    (evalScript as jest.Mock).mockResolvedValue('[]');
    await buf.flush();
    expect(evalScript).toHaveBeenCalledTimes(2);
  });
});

describe('flush timer', () => {
  afterEach(async () => { jest.useRealTimers(); r.llen.mockResolvedValue(0); await buf.stopFlushTimer(); });

  it('does nothing when timers are disabled (Go worker owns flushing)', () => {
    envMock.buffers.flushTimersEnabled = false;
    jest.useFakeTimers();
    buf.startFlushTimer();
    expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('disabled'));
    jest.advanceTimersByTime(60_000);
    expect(hasBufferedWork).not.toHaveBeenCalled();
  });
  it('ticks every 15s; idle ticks skip the lease, busy ticks run flushUsingWorker under it', async () => {
    jest.useFakeTimers();
    buf.startFlushTimer();
    buf.startFlushTimer(); // idempotent
    expect(logger.info).toHaveBeenCalledWith('Activity buffer flush timer started (every 15s)');
    (hasBufferedWork as jest.Mock).mockResolvedValueOnce(false);
    await jest.advanceTimersByTimeAsync(15_000);
    expect(withDistributedLease).not.toHaveBeenCalled();
    (hasBufferedWork as jest.Mock).mockResolvedValueOnce(true);
    (withDistributedLease as jest.Mock).mockImplementation(async (_r: any, name: string, fn: any, opts: any) => { expect(name).toBe('marketplat:lease:activity-buffer-flush'); expect(opts).toMatchObject({ ttlMs: 15_000, renewEveryMs: 5_000, retainLeaseUntilExpiry: true }); return fn(); });
    (executeWithGoFallback as jest.Mock).mockResolvedValue('completed');
    await jest.advanceTimersByTimeAsync(15_000);
    expect(hasBufferedWork).toHaveBeenCalledTimes(2);
    expect(executeWithGoFallback).toHaveBeenCalledTimes(1);
    expect((executeWithGoFallback as jest.Mock).mock.calls[0][0]).toMatchObject({ jobName: 'activity-buffer-flush', path: '/internal/jobs/activity-buffer-flush', timeoutMs: 8000 });
  });
  it('reports background failures from a tick', async () => {
    jest.useFakeTimers();
    buf.startFlushTimer();
    const err = new Error('redis'); (hasBufferedWork as jest.Mock).mockRejectedValueOnce(err);
    await jest.advanceTimersByTimeAsync(15_000);
    expect(reportBackgroundFailure).toHaveBeenCalledWith('apps/api/src/modules/engagement/activity/activity.buffer.ts', err);
  });
});

describe('flushUsingWorker (via the Go fallback options)', () => {
  const captured = async () => {
    let opts: any;
    (executeWithGoFallback as jest.Mock).mockImplementation(async (o: any) => { opts = o; return 'completed'; });
    r.llen.mockResolvedValueOnce(1).mockResolvedValue(0);
    await buf.stopFlushTimer();
    return opts;
  };
  it('validateResult accepts the four finite counters only', async () => {
    const o = await captured();
    const ok = { popped: 1, inserted: 1, invalid: 0, requeued: 0 };
    expect(o.validateResult(ok)).toBe(true);
    for (const bad of [null, [], 'x', 5, { ...ok, popped: '1' }, { ...ok, inserted: NaN }, { ...ok, requeued: Infinity }, { popped: 1 }])
      expect(o.validateResult(bad)).toBe(false);
  });
  it('express fallback reports completed when the advisory lock was acquired, busy otherwise', async () => {
    const o = await captured();
    (runAdvisoryLockedBatch as jest.Mock).mockImplementation(async (_p: any, id: bigint, fn: any, opts: any) => { expect(id).toBe(731904294n); expect(opts).toMatchObject({ maxWaitMs: 2000, transactionTimeoutMs: 95000 }); await fn(); return { acquired: true }; });
    (evalScript as jest.Mock).mockResolvedValue('[]');
    await expect(o.runExpressFallback()).resolves.toBe('completed');
    (runAdvisoryLockedBatch as jest.Mock).mockResolvedValue({ acquired: false });
    await expect(o.runExpressFallback()).resolves.toBe('busy');
  });
  it('concurrent drains share the in-flight worker call', async () => {
    let release!: (v: string) => void;
    (executeWithGoFallback as jest.Mock).mockImplementation(() => new Promise<string>(res => { release = res; }));
    r.llen.mockResolvedValue(1);
    const a = buf.stopFlushTimer();
    await new Promise(x => setImmediate(x));
    expect(executeWithGoFallback).toHaveBeenCalledTimes(1);
    r.llen.mockResolvedValue(0);
    release('completed');
    await a;
  });
});

describe('stopFlushTimer', () => {
  beforeEach(() => (executeWithGoFallback as jest.Mock).mockResolvedValue('completed'));
  it('no backlog -> no flush', async () => {
    await buf.stopFlushTimer();
    expect(executeWithGoFallback).not.toHaveBeenCalled();
  });
  it('counts pending + inflight, treating counter errors as 0', async () => {
    r.llen.mockRejectedValue(new Error('x')); r.hlen.mockResolvedValue(0);
    await buf.stopFlushTimer();
    expect(executeWithGoFallback).not.toHaveBeenCalled();
  });
  it('drains until the backlog is empty', async () => {
    r.llen.mockResolvedValueOnce(2).mockResolvedValueOnce(1).mockResolvedValue(0);
    await buf.stopFlushTimer();
    expect(executeWithGoFallback).toHaveBeenCalledTimes(2);
  });
  it('stops on busy and warns about the remaining backlog', async () => {
    (executeWithGoFallback as jest.Mock).mockResolvedValue('busy');
    r.llen.mockResolvedValue(3);
    await buf.stopFlushTimer();
    expect(executeWithGoFallback).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('MAX_DRAIN_ITERATIONS'), { remaining: 3, iterations: 0 });
  });
  it('gives up after 100 iterations', async () => {
    r.llen.mockResolvedValue(1);
    await buf.stopFlushTimer();
    expect(executeWithGoFallback).toHaveBeenCalledTimes(100);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('MAX_DRAIN_ITERATIONS'), { remaining: 1, iterations: 100 });
  });
});
