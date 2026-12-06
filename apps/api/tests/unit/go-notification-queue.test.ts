/**
 * goNotificationQueue unit coverage (coverage batch 7).
 * prisma.$executeRaw is mocked; the SQL template values are the contract.
 */
import { createHash } from 'node:crypto';
import { enqueueGoPush, scheduleGoEmailFallback } from '../../src/shared/notifications/goNotificationQueue';
import { prisma } from '../../src/config/prisma';

jest.mock('../../src/config/prisma', () => ({
  prisma: { $executeRaw: jest.fn().mockResolvedValue(1) },
}));

const executeRaw = prisma.$executeRaw as jest.Mock;
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

// prisma.$executeRaw is a tagged template: calls[0] = [strings, ...values].
const lastValues = () => executeRaw.mock.calls[executeRaw.mock.calls.length - 1].slice(1);

beforeEach(() => jest.clearAllMocks());

describe('enqueueGoPush', () => {
  it('inserts a PUSH job with no dedupe key when there is no delay', async () => {
    const before = Date.now();
    await enqueueGoPush('u1', { title: 't', body: 'b' } as never);
    const [id, jobType, userId, payload, dedupeKey, availableAt] = lastValues();
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(jobType).toBe('PUSH');
    expect(userId).toBe('u1');
    expect(JSON.parse(payload)).toEqual({ title: 't', body: 'b' });
    expect(dedupeKey).toBeNull();
    expect(availableAt.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(availableAt.getTime()).toBeLessThan(Date.now() + 5000);
  });

  it('dedupes delayed pushes per (userId, tag)', async () => {
    await enqueueGoPush('u1', { title: 't', body: 'b', tag: 'chat:42' } as never, 60_000);
    const [, , , , dedupeKey, availableAt] = lastValues();
    expect(dedupeKey).toBe(`push:${sha256('u1:chat:42')}`);
    expect(availableAt.getTime()).toBeGreaterThan(Date.now() + 55_000);

    await enqueueGoPush('u1', { title: 't', body: 'b', tag: 'chat:43' } as never, 60_000);
    expect(lastValues()[4]).toBe(`push:${sha256('u1:chat:43')}`);
  });

  it('leaves the dedupe key empty for delayed pushes without a tag', async () => {
    await enqueueGoPush('u1', { title: 't', body: 'b' } as never, 60_000);
    expect(lastValues()[4]).toBeNull();
  });

  it('clamps a negative delay to an immediate job', async () => {
    const before = Date.now();
    await enqueueGoPush('u1', { title: 't', body: 'b', tag: 'x' } as never, -5_000);
    const [, , , , dedupeKey, availableAt] = lastValues();
    expect(dedupeKey).toBeNull(); // clamped delay is zero, so no dedupe key
    expect(availableAt.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(availableAt.getTime()).toBeLessThan(Date.now() + 5000);
  });
});

describe('scheduleGoEmailFallback', () => {
  it('inserts an EMAIL_FALLBACK job keyed per user and deferral generation', async () => {
    await scheduleGoEmailFallback('u1', 1, 30_000);
    const [, jobType, userId, payload, dedupeKey, availableAt] = lastValues();
    expect(jobType).toBe('EMAIL_FALLBACK');
    expect(userId).toBe('u1');
    expect(JSON.parse(payload)).toEqual({ deferrals: 1 });
    expect(dedupeKey).toBe(`email:${sha256('u1')}:1`);
    expect(availableAt.getTime()).toBeGreaterThan(Date.now() + 25_000);
  });

  it('defaults to the first generation', async () => {
    await scheduleGoEmailFallback('u1');
    expect(lastValues()[4]).toBe(`email:${sha256('u1')}:0`);
  });

  it('clamps and truncates the deferral count into [0, 2]', async () => {
    await scheduleGoEmailFallback('u1', -3);
    expect(JSON.parse(lastValues()[3])).toEqual({ deferrals: 0 });
    expect(lastValues()[4]).toBe(`email:${sha256('u1')}:0`);

    await scheduleGoEmailFallback('u1', 9);
    expect(JSON.parse(lastValues()[3])).toEqual({ deferrals: 2 });
    expect(lastValues()[4]).toBe(`email:${sha256('u1')}:2`);

    await scheduleGoEmailFallback('u1', 1.7);
    expect(JSON.parse(lastValues()[3])).toEqual({ deferrals: 1 });
  });
});
