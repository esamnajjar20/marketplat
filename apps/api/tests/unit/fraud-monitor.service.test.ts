/**
 * fraud-monitor.service unit coverage (coverage batch 3).
 */
import {
  fraudMonitorService,
  buildFraudMonitorChanges,
  FraudMonitorHistoryRun,
} from '../../src/modules/trust/fraud/fraud-monitor.service';
import { requestJsonWithGoFallback } from '../../src/shared/go-worker/requestJsonWithFallback';
import { prisma } from '../../src/config/prisma';

jest.mock('../../src/config/prisma', () => ({
  prisma: {
    $queryRaw: jest.fn(),
    $executeRaw: jest.fn(),
    $transaction: jest.fn(),
  },
}));
jest.mock('../../src/shared/go-worker/requestJsonWithFallback', () => ({
  requestJsonWithGoFallback: jest.fn(),
}));
jest.mock('../../src/shared/observability/logger', () => ({
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() },
}));

const $queryRaw = prisma.$queryRaw as jest.Mock;
const $executeRaw = prisma.$executeRaw as jest.Mock;
const $transaction = prisma.$transaction as jest.Mock;
const goFallback = requestJsonWithGoFallback as jest.Mock;

const report = (over: Record<string, unknown> = {}) => ({
  mode: 'read_only' as const,
  scannedAt: '2026-01-01T00:00:00.000Z',
  durationMillis: 42,
  checkCount: 6,
  findingCount: 3,
  bySeverity: { critical: 0, warning: 3, info: 0 },
  checks: [
    {
      code: 'REPORTER_BURST',
      severity: 'warning' as const,
      title: 't',
      description: 'd',
      entityType: 'reporter',
      count: 3,
      samples: [{ id: 'u1' }],
    },
  ],
  ...over,
});

describe('buildFraudMonitorChanges', () => {
  const run = (
    status: FraudMonitorHistoryRun['status'],
    checks: Array<{ code: string; count: number }>
  ): FraudMonitorHistoryRun => ({
    id: 'r',
    trigger: 'SCHEDULED',
    status,
    executionPath: 'GO',
    startedAt: '2026-01-01T00:00:00.000Z',
    completedAt: null,
    durationMillis: 1,
    findingCount: 0,
    bySeverity: { critical: 0, warning: 0, info: 0 },
    attempts: 1,
    failureCode: null,
    checks: checks.map(c => ({ ...c, severity: 'warning' as const, sampleCount: 0 })),
  });

  it('returns an empty list with no runs and null deltas with a single completed run', () => {
    expect(buildFraudMonitorChanges([])).toEqual([]);
    const changes = buildFraudMonitorChanges([
      run('COMPLETED', [{ code: 'A', count: 5 }]),
    ]);
    expect(changes).toEqual([{ code: 'A', latestCount: 5, previousCount: null, delta: null }]);
  });

  it('computes deltas between the two latest completed runs and ignores failed ones', () => {
    const changes = buildFraudMonitorChanges([
      run('COMPLETED', [
        { code: 'B', count: 8 },
        { code: 'A', count: 5 },
      ]),
      run('FAILED', [{ code: 'A', count: 99 }]),
      run('COMPLETED', [
        { code: 'A', count: 3 },
        { code: 'C', count: 1 },
      ]),
    ]);
    expect(changes).toEqual([
      { code: 'A', latestCount: 5, previousCount: 3, delta: 2 },
      { code: 'B', latestCount: 8, previousCount: null, delta: null },
      { code: 'C', latestCount: 0, previousCount: 1, delta: -1 },
    ]);
  });
});

describe('fraudMonitorService.scan (manual)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    $transaction.mockImplementation(async (cb: (tx: unknown) => unknown) =>
      cb({ $executeRaw: jest.fn().mockResolvedValue(1) })
    );
  });

  it('claims a run, executes through the Go fallback and persists history', async () => {
    $queryRaw.mockResolvedValue([{ id: 'run-1' }]);
    goFallback.mockResolvedValue(report());
    $executeRaw.mockResolvedValue(1);

    const result = await fraudMonitorService.scan();
    expect(result.findingCount).toBe(3);
    expect(goFallback).toHaveBeenCalledWith(
      expect.objectContaining({ jobName: 'fraud-monitor-scan', path: '/internal/fraud/monitor/scan' })
    );
    // persistSuccessfulScan ran inside a transaction
    expect($transaction).toHaveBeenCalled();
  });

  it('marks the run failed and rethrows when the scan fails', async () => {
    $queryRaw.mockResolvedValue([{ id: 'run-2' }]);
    goFallback.mockRejectedValue(new Error('scan blew up'));
    $executeRaw.mockResolvedValue(1);

    await expect(fraudMonitorService.scan()).rejects.toThrow('scan blew up');
    expect($executeRaw).toHaveBeenCalled(); // markScanRunFailed
  });

  it('Express fallback runs every check read-only under the advisory lock', async () => {
    $queryRaw.mockResolvedValue([{ id: 'run-fb' }]);
    $executeRaw.mockResolvedValue(1);
    // Capture the fallback the service hands to the Go-fallback helper, then
    // drive it directly with a mocked read-only transaction.
    goFallback.mockImplementation(async (opts: { runExpressFallback: () => unknown }) =>
      opts.runExpressFallback()
    );
    const txQueryRaw = jest
      .fn()
      .mockResolvedValueOnce([{ locked: true }]) // advisory lock
      .mockImplementation(async () => [
        {
          count: 2n,
          samples: [
            { id: 'u1', extra: 'kept' },
            { noId: true }, // dropped: no string id
            null, // dropped: not an object
          ],
        },
      ]);
    const txExecuteUnsafe = jest.fn().mockResolvedValue(1);
    $transaction.mockImplementation(async (cb: (tx: unknown) => unknown) =>
      cb({ $executeRaw: jest.fn().mockResolvedValue(1), $executeRawUnsafe: txExecuteUnsafe, $queryRaw: txQueryRaw })
    );

    const result = await fraudMonitorService.scan();
    expect(txExecuteUnsafe).toHaveBeenCalledWith('SET TRANSACTION READ ONLY');
    // six checks: lock query + one aggregate query each
    expect(txQueryRaw).toHaveBeenCalledTimes(7);
    expect(result.checkCount).toBe(6);
    expect(result.findingCount).toBe(12); // 2 per check x 6
    expect(result.bySeverity.warning).toBe(12);
    expect(result.checks[0].samples).toEqual([{ id: 'u1', extra: 'kept' }]);
  });

  it('Express fallback conflicts when the advisory lock is taken', async () => {
    $queryRaw.mockResolvedValue([{ id: 'run-fb2' }]);
    $executeRaw.mockResolvedValue(1);
    goFallback.mockImplementation(async (opts: { runExpressFallback: () => unknown }) =>
      opts.runExpressFallback()
    );
    const txQueryRaw = jest.fn().mockResolvedValue([{ locked: false }]);
    $transaction.mockImplementation(async (cb: (tx: unknown) => unknown) =>
      cb({ $executeRawUnsafe: jest.fn().mockResolvedValue(1), $queryRaw: txQueryRaw })
    );
    await expect(fraudMonitorService.scan()).rejects.toMatchObject({
      code: 'FRAUD_MONITOR_ALREADY_RUNNING',
    });
  });

  it('dedupes concurrent scans onto the in-flight promise', async () => {
    $queryRaw.mockResolvedValue([{ id: 'run-3' }]);
    goFallback.mockResolvedValue(report());
    $executeRaw.mockResolvedValue(1);
    const [a, b] = await Promise.all([fraudMonitorService.scan(), fraudMonitorService.scan()]);
    expect(a).toBe(b);
    expect($queryRaw).toHaveBeenCalledTimes(1);
  });
});

describe('fraudMonitorService.runScheduledScan', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    $transaction.mockImplementation(async (cb: (tx: unknown) => unknown) =>
      cb({ $executeRaw: jest.fn().mockResolvedValue(1) })
    );
  });

  it('rejects malformed scheduled dates', async () => {
    await expect(fraudMonitorService.runScheduledScan('06/01/2026')).rejects.toThrow(
      'scheduled date'
    );
    await expect(fraudMonitorService.runScheduledScan('2026-13-01')).rejects.toThrow(
      'scheduled date'
    );
    expect($queryRaw).not.toHaveBeenCalled();
  });

  it('returns false when the scheduled day already has a completed run', async () => {
    $queryRaw
      .mockResolvedValueOnce([]) // upsert claimed nothing
      .mockResolvedValueOnce([{ status: 'COMPLETED' }]);
    expect(await fraudMonitorService.runScheduledScan('2026-01-05')).toBe(false);
    expect(goFallback).not.toHaveBeenCalled();
  });

  it('conflicts when a non-stale run is still running', async () => {
    $queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([{ status: 'RUNNING' }]);
    await expect(fraudMonitorService.runScheduledScan('2026-01-05')).rejects.toMatchObject({
      code: 'FRAUD_MONITOR_ALREADY_RUNNING',
    });
  });

  it('returns true after a successful scheduled scan', async () => {
    $queryRaw.mockResolvedValue([{ id: 'run-4' }]);
    goFallback.mockResolvedValue(report());
    $executeRaw.mockResolvedValue(1);
    expect(await fraudMonitorService.runScheduledScan('2026-01-05')).toBe(true);
  });
});

describe('fraudMonitorService.getHistory', () => {
  beforeEach(() => jest.clearAllMocks());

  const row = (over: Record<string, unknown> = {}) => ({
    id: 'run-1',
    trigger: 'SCHEDULED',
    status: 'COMPLETED',
    executionPath: 'GO',
    startedAt: new Date('2026-01-02T00:00:00Z'),
    completedAt: new Date('2026-01-02T00:01:00Z'),
    durationMillis: 60_000,
    findingCount: 7n,
    criticalCount: 1n,
    warningCount: 6n,
    infoCount: 0n,
    attempts: 2,
    failureCode: null,
    ...over,
  });

  it('maps runs, attaches check snapshots and builds the change list', async () => {
    $queryRaw
      .mockResolvedValueOnce([
        row({ id: 'run-new', findingCount: 7n }),
        row({ id: 'run-old', startedAt: new Date('2026-01-01T00:00:00Z'), findingCount: 4n }),
      ])
      .mockResolvedValueOnce([
        { scanRunId: 'run-new', checkCode: 'A', severity: 'warning', findingCount: 7n, sampleCount: 2 },
        { scanRunId: 'run-old', checkCode: 'A', severity: 'warning', findingCount: 4n, sampleCount: 1 },
      ]);

    const history = await fraudMonitorService.getHistory();
    expect(history.retentionDays).toBe(180);
    expect(history.runs).toHaveLength(2);
    expect(history.runs[0]).toMatchObject({
      id: 'run-new',
      findingCount: 7,
      bySeverity: { critical: 1, warning: 6, info: 0 },
    });
    expect(history.runs[0].checks).toEqual([
      { code: 'A', severity: 'warning', count: 7, sampleCount: 2 },
    ]);
    expect(history.changes).toEqual([
      { code: 'A', latestCount: 7, previousCount: 4, delta: 3 },
    ]);
  });

  it('skips the snapshot query when no run completed', async () => {
    $queryRaw.mockResolvedValueOnce([row({ status: 'FAILED' })]);
    const history = await fraudMonitorService.getHistory();
    expect($queryRaw).toHaveBeenCalledTimes(1);
    expect(history.runs[0].checks).toEqual([]);
  });

  it('throws on unsafe aggregate counts instead of serving corrupt history', async () => {
    $queryRaw.mockResolvedValueOnce([row({ findingCount: 'not-a-number' })]);
    await expect(fraudMonitorService.getHistory()).rejects.toThrow('unsafe');
  });
});

describe('fraudMonitorService.pruneHistory', () => {
  it('fails stale runs, deletes old history and returns the delete count', async () => {
    $executeRaw.mockReset();
    $executeRaw.mockResolvedValueOnce(2).mockResolvedValueOnce(11);
    expect(await fraudMonitorService.pruneHistory()).toBe(11);
    expect($executeRaw).toHaveBeenCalledTimes(2);
  });
});
