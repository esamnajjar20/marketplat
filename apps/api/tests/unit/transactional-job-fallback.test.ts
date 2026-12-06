/**
 * transactionalJobFallback unit coverage (coverage batch 7).
 * executeWithGoFallback and runAdvisoryLockedBatch are mocked; the wiring
 * between them (lock options, busy/completed result, post-commit hooks) is
 * what is under test.
 */
import { executeTransactionalJobWithGoFallback } from '../../src/shared/go-worker/transactionalJobFallback';
import {
  executeWithGoFallback,
  runAdvisoryLockedBatch,
} from '../../src/shared/go-worker/executeWithFallback';
import { logger } from '../../src/shared/observability/logger';

jest.mock('../../src/shared/go-worker/executeWithFallback', () => ({
  executeWithGoFallback: jest.fn().mockResolvedValue(undefined),
  runAdvisoryLockedBatch: jest.fn(),
}));
jest.mock('../../src/shared/observability/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn() },
}));

const goFallback = executeWithGoFallback as jest.Mock;
const lockedBatch = runAdvisoryLockedBatch as jest.Mock;
const errorLog = logger.error as jest.Mock;

const prisma = { $transaction: jest.fn() } as never;
const lockId = 123456789n;

const baseOptions = () => ({
  jobName: 'report:test-job',
  path: '/internal/jobs/test-job' as const,
  lockId,
  validateResult: (value: unknown): value is { ok: true } =>
    typeof value === 'object' && value !== null && (value as { ok?: unknown }).ok === true,
  runExpressFallback: jest.fn().mockResolvedValue({ rows: 3 }),
});

/** Run the coordinator and hand back the options executeWithGoFallback got. */
const capture = async (over: Record<string, unknown> = {}) => {
  const options = { ...baseOptions(), ...over };
  await executeTransactionalJobWithGoFallback(prisma, options as never);
  expect(goFallback).toHaveBeenCalledTimes(1);
  return { captured: goFallback.mock.calls[0][0], options };
};

beforeEach(() => jest.clearAllMocks());

describe('executeTransactionalJobWithGoFallback', () => {
  it('forwards the Go-first configuration with production defaults', async () => {
    const { captured, options } = await capture({ body: { scheduledFor: '2026-12-06' } });
    expect(captured.jobName).toBe('report:test-job');
    expect(captured.path).toBe('/internal/jobs/test-job');
    expect(captured.body).toEqual({ scheduledFor: '2026-12-06' });
    expect(captured.validateResult).toBe(options.validateResult);
    expect(captured.timeoutMs).toBe(100_000);
    expect(typeof captured.runExpressFallback).toBe('function');
  });

  it('defaults the body to an empty object and honors custom timeouts', async () => {
    const { captured } = await capture({ timeoutMs: 42_000, transactionTimeoutMs: 12_000 });
    expect(captured.body).toEqual({});
    expect(captured.timeoutMs).toBe(42_000);

    lockedBatch.mockResolvedValueOnce({ acquired: false });
    await captured.runExpressFallback();
    expect(lockedBatch).toHaveBeenCalledWith(prisma, lockId, expect.any(Function), {
      maxWaitMs: 5_000,
      transactionTimeoutMs: 12_000,
    });
  });

  it('uses the 90s transaction timeout by default', async () => {
    const { captured } = await capture();
    lockedBatch.mockResolvedValueOnce({ acquired: false });
    await captured.runExpressFallback();
    expect(lockedBatch.mock.calls[0][3]).toEqual({ maxWaitMs: 5_000, transactionTimeoutMs: 90_000 });
  });

  it("reports 'busy' when the advisory lock is held by another runner", async () => {
    const onExpressFallbackSuccess = jest.fn();
    const { captured } = await capture({ onExpressFallbackSuccess });
    lockedBatch.mockResolvedValueOnce({ acquired: false });
    await expect(captured.runExpressFallback()).resolves.toBe('busy');
    expect(onExpressFallbackSuccess).not.toHaveBeenCalled();
  });

  it("runs the post-commit hook and reports 'completed' after a fallback win", async () => {
    const onExpressFallbackSuccess = jest.fn();
    const { captured, options } = await capture({ onExpressFallbackSuccess });
    lockedBatch.mockResolvedValueOnce({ acquired: true, value: { rows: 3 } });
    await expect(captured.runExpressFallback()).resolves.toBe('completed');
    // runAdvisoryLockedBatch receives the caller's fallback function itself
    expect(lockedBatch.mock.calls[0][2]).toBe(options.runExpressFallback);
    expect(onExpressFallbackSuccess).toHaveBeenCalledWith({ rows: 3 });
  });

  it('keeps the completed result when the post-commit hook fails', async () => {
    const onExpressFallbackSuccess = jest.fn().mockRejectedValueOnce(new Error('sse down'));
    const { captured } = await capture({ onExpressFallbackSuccess });
    lockedBatch.mockResolvedValueOnce({ acquired: true, value: { rows: 3 } });
    await expect(captured.runExpressFallback()).resolves.toBe('completed');
    expect(errorLog).toHaveBeenCalledWith(
      '[report:test-job] Express post-commit hook failed; database job remains completed',
      { errorType: 'Error' }
    );
  });

  it('works without a post-commit hook', async () => {
    const { captured } = await capture();
    lockedBatch.mockResolvedValueOnce({ acquired: true, value: { rows: 0 } });
    await expect(captured.runExpressFallback()).resolves.toBe('completed');
    expect(errorLog).not.toHaveBeenCalled();
  });
});
