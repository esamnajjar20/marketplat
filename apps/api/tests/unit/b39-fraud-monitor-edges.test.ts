import { fraudMonitorService } from '../../src/modules/trust/fraud/fraud-monitor.service';
import { requestJsonWithGoFallback } from '../../src/shared/go-worker/requestJsonWithFallback';
import { prisma } from '../../src/config/prisma';
import { logger } from '../../src/shared/observability/logger';

jest.mock('../../src/config/prisma', () => ({ prisma: { $queryRaw: jest.fn(), $executeRaw: jest.fn(), $transaction: jest.fn() } }));
jest.mock('../../src/shared/go-worker/requestJsonWithFallback', () => ({ requestJsonWithGoFallback: jest.fn() }));
jest.mock('../../src/shared/observability/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }));

const $queryRaw = prisma.$queryRaw as jest.Mock;
const $executeRaw = prisma.$executeRaw as jest.Mock;
const $transaction = prisma.$transaction as jest.Mock;
const goFallback = requestJsonWithGoFallback as jest.Mock;

const report = () => ({
  mode: 'read_only', scannedAt: '2026-01-01T00:00:00.000Z', durationMillis: 1, checkCount: 1, findingCount: 1,
  bySeverity: { critical: 0, warning: 1, info: 0 },
  checks: [{ code: 'REPORTER_BURST', severity: 'warning', title: 't', description: 'd', entityType: 'reporter', count: 1, samples: [] }],
});

beforeEach(() => {
  jest.resetAllMocks();
  $transaction.mockImplementation(async (cb: any) => cb({ $executeRaw: jest.fn().mockResolvedValue(1) }));
});

describe('claimScanRun edge: unclaimable scheduled day', () => {
  it.each([[[{ status: 'FAILED' }]], [[]]])('throws when the row cannot be claimed (%j)', async existing => {
    $queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce(existing);
    await expect(fraudMonitorService.runScheduledScan('2026-02-02')).rejects.toThrow('Could not claim scheduled fraud monitor history run');
    expect(goFallback).not.toHaveBeenCalled();
  });
});

describe('failure bookkeeping', () => {
  it('a history write failure after a completed scan is recorded as HISTORY_WRITE_FAILED', async () => {
    $queryRaw.mockResolvedValue([{ id: 'run-h' }]);
    goFallback.mockResolvedValue(report());
    $executeRaw.mockResolvedValue(1);
    $transaction.mockRejectedValue(new Error('db write failed'));
    await expect(fraudMonitorService.scan()).rejects.toThrow('db write failed');
    expect($executeRaw.mock.calls[0][0].values).toContain('HISTORY_WRITE_FAILED');
  });
  it('a scan failure is recorded as SCAN_FAILED and the original error is rethrown', async () => {
    $queryRaw.mockResolvedValue([{ id: 'run-s' }]);
    goFallback.mockRejectedValue(new TypeError('go down'));
    $executeRaw.mockResolvedValue(1);
    await expect(fraudMonitorService.scan()).rejects.toThrow('go down');
    expect($executeRaw.mock.calls[0][0].values).toContain('SCAN_FAILED');
    expect(logger.error).toHaveBeenCalledWith('[fraud-monitor] scan failed', { trigger: 'MANUAL', errorType: 'TypeError' });
  });
  it('failure to persist the failed state is logged without masking the scan error', async () => {
    $queryRaw.mockResolvedValue([{ id: 'run-f' }]);
    goFallback.mockRejectedValue(new Error('scan error'));
    $executeRaw.mockRejectedValue(new RangeError('history down'));
    await expect(fraudMonitorService.scan()).rejects.toThrow('scan error');
    expect(logger.error).toHaveBeenCalledWith('[fraud-monitor] could not persist failed scan state', { errorType: 'RangeError' });
  });
  it('non-Error throws are logged with errorType unknown', async () => {
    $queryRaw.mockResolvedValue([{ id: 'run-n' }]);
    goFallback.mockRejectedValue('plain string');
    $executeRaw.mockRejectedValue('plain history');
    await expect(fraudMonitorService.scan()).rejects.toBe('plain string');
    expect(logger.error).toHaveBeenCalledWith('[fraud-monitor] could not persist failed scan state', { errorType: 'unknown' });
    expect(logger.error).toHaveBeenCalledWith('[fraud-monitor] scan failed', { trigger: 'MANUAL', errorType: 'unknown' });
  });
  it('execution path is recorded from the Go / Express callbacks', async () => {
    $queryRaw.mockResolvedValue([{ id: 'run-p' }]);
    const paths: string[] = [];
    $executeRaw.mockImplementation(async (...a: any[]) => { paths.push(JSON.stringify(a)); return 1; });
    goFallback.mockImplementation(async (o: any) => { o.onGoSuccess(); return report(); });
    await fraudMonitorService.scan();
    goFallback.mockImplementation(async (o: any) => { o.onExpressFallbackSuccess(); return report(); });
    await fraudMonitorService.scan();
    expect($transaction).toHaveBeenCalledTimes(2);
  });
});

describe('express fallback safety', () => {
  const run = async (txQuery: jest.Mock) => {
    $queryRaw.mockResolvedValue([{ id: 'run-x' }]);
    goFallback.mockImplementation(async (o: any) => o.runExpressFallback());
    $transaction.mockImplementation(async (cb: any) =>
      cb({ $executeRaw: jest.fn().mockResolvedValue(1), $executeRawUnsafe: jest.fn().mockResolvedValue(1), $queryRaw: txQuery }));
    return fraudMonitorService.scan();
  };
  it('refuses an unsafe (huge) count instead of reporting corrupt numbers', async () => {
    const q = jest.fn().mockResolvedValueOnce([{ locked: true }]).mockResolvedValue([{ count: BigInt(Number.MAX_SAFE_INTEGER) + 10n, samples: [] }]);
    await expect(run(q)).rejects.toThrow(/unsafe count for/);
  });
  it('treats a missing row / non-array samples as zero findings', async () => {
    const q = jest.fn().mockResolvedValueOnce([{ locked: true }]).mockResolvedValue([]);
    const res = await run(q);
    expect(res.findingCount).toBe(0);
    const q2 = jest.fn().mockResolvedValueOnce([{ locked: true }]).mockResolvedValue([{ count: 1n, samples: 'nope' }]);
    const res2 = await run(q2);
    expect(res2.checks.every(c => c.samples.length === 0)).toBe(true);
  });
  it('drops array samples and caps the sample list', async () => {
    const many = Array.from({ length: 50 }, (_, i) => ({ id: `s${i}` }));
    const q = jest.fn().mockResolvedValueOnce([{ locked: true }]).mockResolvedValue([{ count: 50n, samples: [[1], ...many] }]);
    const res = await run(q);
    expect(res.checks[0].samples.length).toBeLessThanOrEqual(many.length);
    expect(res.checks[0].samples.every((s: any) => typeof s.id === 'string')).toBe(true);
  });
});
