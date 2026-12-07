export {};
const flush = async () => { for (let i = 0; i < 30; i++) await new Promise(r => setImmediate(r)); };

const load = (setup: { go?: (opts: any) => Promise<any>; locked?: (prisma: any, id: bigint, fn: any, o: any) => Promise<any> } = {}) => {
  jest.resetModules();
  const prisma = { $disconnect: jest.fn().mockResolvedValue(undefined) };
  const logger = { info: jest.fn(), error: jest.fn(), warn: jest.fn() };
  const captured: { opts?: any } = {};
  const exec = jest.fn(async (opts: any) => { captured.opts = opts; return setup.go ? setup.go(opts) : undefined; });
  const locked = jest.fn(setup.locked ?? (async () => ({ acquired: true, value: 0 })));
  jest.doMock('../../src/config/prisma', () => ({ prisma }));
  jest.doMock('../../src/shared/observability/logger', () => ({ logger }));
  jest.doMock('../../src/shared/go-worker/executeWithFallback', () => ({ executeWithGoFallback: exec, runAdvisoryLockedBatch: locked }));
  const prevExit = process.exitCode;
  require('../../src/scripts/expireOpenRequests');
  return { prisma, logger, exec, locked, captured, restore: () => { process.exitCode = prevExit; } };
};

describe('expireOpenRequests script', () => {
  it('delegates to Go with the right job name and path, then disconnects', async () => {
    const m = load(); await flush();
    expect(m.captured.opts).toMatchObject({ jobName: 'expire-open-requests', path: '/internal/jobs/expire-open-requests', body: {} });
    expect(m.prisma.$disconnect).toHaveBeenCalledTimes(1);
    m.restore();
  });
  it('validates the Go result shape strictly', async () => {
    const m = load(); await flush();
    const v = m.captured.opts.validateResult;
    expect(v({ expired: 3, batches: 1, evaluatedAt: '2026-01-01T00:00:00Z' })).toBe(true);
    expect(v({ expired: 0, batches: 0, evaluatedAt: '2026-01-01T00:00:00Z' })).toBe(true);
    for (const bad of [null, undefined, 'x', 5, {}, { expired: -1, batches: 0, evaluatedAt: '2026-01-01' }, { expired: 1.5, batches: 0, evaluatedAt: '2026-01-01' },
      { expired: 1, batches: -1, evaluatedAt: '2026-01-01' }, { expired: 1, batches: 1, evaluatedAt: 5 }, { expired: 1, batches: 1, evaluatedAt: 'not a date' },
      { expired: '1', batches: 1, evaluatedAt: '2026-01-01' }, { expired: 1, batches: 'x', evaluatedAt: '2026-01-01' }]) expect(v(bad)).toBe(false);
    m.restore();
  });
  it('fallback: one short batch completes and logs the totals', async () => {
    const m = load({ locked: async () => ({ acquired: true, value: 7 }) }); await flush();
    await expect(m.captured.opts.runExpressFallback()).resolves.toBe('completed');
    expect(m.locked.mock.calls[0][1]).toBe(731904296n);
    expect(m.locked.mock.calls[0][3]).toEqual({ transactionTimeoutMs: 20_000 });
    expect(m.logger.info).toHaveBeenCalledWith('[expire-open-requests] Express fallback completed', expect.objectContaining({ expired: 7, batches: 1 }));
    m.restore();
  });
  it('fallback: loops while batches are full, stops at the first short one', async () => {
    const values = [1000, 1000, 5];
    const m = load({ locked: async () => ({ acquired: true, value: values.shift() }) }); await flush();
    m.locked.mockClear();
    values.splice(0, values.length, 1000, 1000, 5);
    await m.captured.opts.runExpressFallback();
    expect(m.locked).toHaveBeenCalledTimes(3);
    expect(m.logger.info).toHaveBeenLastCalledWith('[expire-open-requests] Express fallback completed', expect.objectContaining({ expired: 2005, batches: 3 }));
    m.restore();
  });
  it('fallback: nothing due means zero batches', async () => {
    const m = load(); await flush();
    await m.captured.opts.runExpressFallback();
    expect(m.logger.info).toHaveBeenLastCalledWith('[expire-open-requests] Express fallback completed', expect.objectContaining({ expired: 0, batches: 0 }));
    m.restore();
  });
  it('fallback: reports busy when another runner holds the advisory lock', async () => {
    const m = load({ locked: async () => ({ acquired: false }) }); await flush();
    await expect(m.captured.opts.runExpressFallback()).resolves.toBe('busy');
    expect(m.logger.info).toHaveBeenCalledWith(expect.stringContaining('skipped because another runner owns the advisory lock'), expect.anything());
    m.restore();
  });
  it('fallback: the SQL batch callback expires only OPEN due rows and returns the row count', async () => {
    const m = load({ locked: async (_p, _id, fn) => ({ acquired: true, value: await fn({ $queryRaw: async (s: TemplateStringsArray) => { (m as any).sql = s.join('?'); return [{ id: 'a' }, { id: 'b' }]; } }) }) }); await flush();
    await m.captured.opts.runExpressFallback();
    expect((m as any).sql).toContain(`"status" = 'OPEN'`);
    expect((m as any).sql).toContain(`SET "status" = 'EXPIRED'`);
    expect((m as any).sql).toContain('FOR UPDATE SKIP LOCKED');
    m.restore();
  });
  it('a failing job logs the error, sets a non-zero exit code and still disconnects', async () => {
    const m = load({ go: async () => { throw new Error('boom'); } }); await flush();
    expect(m.logger.error).toHaveBeenCalledWith('[expire-open-requests] job failed', { error: expect.any(Error) });
    expect(process.exitCode).toBe(1);
    expect(m.prisma.$disconnect).toHaveBeenCalled();
    m.restore();
  });
});
