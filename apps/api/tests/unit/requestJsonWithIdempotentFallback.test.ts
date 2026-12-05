/**
 * Unit tests for requestJsonWithGoIdempotentFallback — the idempotent-write
 * Express→Go cutover helper used by analytics ingest and similar writes.
 */
import { requestJsonWithGoIdempotentFallback } from '../../src/shared/go-worker/requestJsonWithIdempotentFallback';

type Result = { accepted: number; queued: number };

const isResult = (value: unknown): value is Result =>
  Boolean(value) &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  Number.isSafeInteger((value as Result).accepted) &&
  Number.isSafeInteger((value as Result).queued);

const baseOptions = () => ({
  jobName: 'unit-test-write',
  path: '/internal/write' as const,
  body: { events: [] },
  idempotencyKey: 'stable-key-1',
  validateResult: isResult,
});

describe('requestJsonWithGoIdempotentFallback', () => {
  const originalFetch = global.fetch;
  let fetchMock: jest.Mock;

  beforeEach(() => {
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
    process.env.GO_WORKER_URL = 'http://go-worker:9000';
    process.env.GO_WORKER_TOKEN = 'test-token';
  });

  afterEach(() => {
    global.fetch = originalFetch;
    delete process.env.GO_WORKER_URL;
    delete process.env.GO_WORKER_TOKEN;
    jest.restoreAllMocks();
  });

  it('sends the Idempotency-Key header and returns the Go result', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ accepted: 2, queued: 2 }) });
    const runExpressFallback = jest.fn();

    const result = await requestJsonWithGoIdempotentFallback<Result>({
      ...baseOptions(),
      runExpressFallback,
    });

    expect(result).toEqual({ accepted: 2, queued: 2 });
    expect(runExpressFallback).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledWith(
      'http://go-worker:9000/internal/write',
      expect.objectContaining({
        headers: expect.objectContaining({ 'Idempotency-Key': 'stable-key-1' }),
      })
    );
  });

  it('rejects a blank or over-long idempotency key before any network call', async () => {
    await expect(
      requestJsonWithGoIdempotentFallback<Result>({
        ...baseOptions(),
        idempotencyKey: '   ',
        runExpressFallback: jest.fn(),
      })
    ).rejects.toThrow('idempotency key');
    await expect(
      requestJsonWithGoIdempotentFallback<Result>({
        ...baseOptions(),
        idempotencyKey: 'x'.repeat(201),
        runExpressFallback: jest.fn(),
      })
    ).rejects.toThrow('idempotency key');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('falls back once when Go rejects the write, and cancels the response body', async () => {
    const cancel = jest.fn().mockResolvedValue(undefined);
    fetchMock.mockResolvedValue({ ok: false, status: 409, body: { cancel } });
    const runExpressFallback = jest.fn().mockResolvedValue({ accepted: 1, queued: 0 });

    const result = await requestJsonWithGoIdempotentFallback<Result>({
      ...baseOptions(),
      runExpressFallback,
    });

    expect(result).toEqual({ accepted: 1, queued: 0 });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1); // never replays the Go write
  });

  it('falls back on an invalid Go write response', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ accepted: 'x' }) });
    const runExpressFallback = jest.fn().mockResolvedValue({ accepted: 3, queued: 3 });

    const result = await requestJsonWithGoIdempotentFallback<Result>({
      ...baseOptions(),
      runExpressFallback,
    });

    expect(result).toEqual({ accepted: 3, queued: 3 });
  });

  it('falls back when the Go worker is unreachable or unconfigured', async () => {
    fetchMock.mockRejectedValue(new Error('socket hangup'));
    const runExpressFallback = jest.fn().mockResolvedValue({ accepted: 4, queued: 0 });

    const result = await requestJsonWithGoIdempotentFallback<Result>({
      ...baseOptions(),
      runExpressFallback,
    });
    expect(result).toEqual({ accepted: 4, queued: 0 });

    delete process.env.GO_WORKER_TOKEN;
    fetchMock.mockClear();
    const again = await requestJsonWithGoIdempotentFallback<Result>({
      ...baseOptions(),
      runExpressFallback,
    });
    expect(again).toEqual({ accepted: 4, queued: 0 });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
