/**
 * Unit tests for requestJsonWithGoFallback — the read-only Express→Go cutover
 * helper. Fetch is stubbed; env vars configure the worker connection per call.
 */
import { requestJsonWithGoFallback } from '../../src/shared/go-worker/requestJsonWithFallback';

type Result = { accepted: number };

const isResult = (value: unknown): value is Result =>
  Boolean(value) &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  Number.isSafeInteger((value as Result).accepted);

const baseOptions = () => ({
  jobName: 'unit-test-job',
  path: '/internal/test' as const,
  body: { ping: true },
  validateResult: isResult,
});

describe('requestJsonWithGoFallback', () => {
  const originalFetch = global.fetch;
  let fetchMock: jest.Mock;

  beforeEach(() => {
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
    process.env.GO_WORKER_URL = 'http://go-worker:9000/';
    process.env.GO_WORKER_TOKEN = 'test-token';
  });

  afterEach(() => {
    global.fetch = originalFetch;
    delete process.env.GO_WORKER_URL;
    delete process.env.GO_WORKER_TOKEN;
    jest.restoreAllMocks();
  });

  it('returns the Go result and skips the Express fallback on a valid response', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ accepted: 3 }),
    });
    const onGoSuccess = jest.fn();
    const runExpressFallback = jest.fn();

    const result = await requestJsonWithGoFallback<Result>({
      ...baseOptions(),
      onGoSuccess,
      runExpressFallback,
    });

    expect(result).toEqual({ accepted: 3 });
    expect(onGoSuccess).toHaveBeenCalledWith({ accepted: 3 });
    expect(runExpressFallback).not.toHaveBeenCalled();
    // Trailing slashes are trimmed from the base URL and the request is authenticated.
    expect(fetchMock).toHaveBeenCalledWith(
      'http://go-worker:9000/internal/test',
      expect.objectContaining({
        method: 'POST',
        redirect: 'error',
        headers: expect.objectContaining({ Authorization: 'Bearer test-token' }),
      })
    );
  });

  it('falls back to Express when the Go result fails validation', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ accepted: 'not-a-number' }),
    });
    const onExpressFallbackSuccess = jest.fn();
    const runExpressFallback = jest.fn().mockResolvedValue({ accepted: 1 });

    const result = await requestJsonWithGoFallback<Result>({
      ...baseOptions(),
      onExpressFallbackSuccess,
      runExpressFallback,
    });

    expect(result).toEqual({ accepted: 1 });
    expect(runExpressFallback).toHaveBeenCalledTimes(1);
    expect(onExpressFallbackSuccess).toHaveBeenCalledWith({ accepted: 1 });
  });

  it('falls back to Express when the Go response body is not JSON', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => {
        throw new SyntaxError('Unexpected token');
      },
    });
    const runExpressFallback = jest.fn().mockResolvedValue({ accepted: 2 });

    const result = await requestJsonWithGoFallback<Result>({
      ...baseOptions(),
      runExpressFallback,
    });

    expect(result).toEqual({ accepted: 2 });
  });

  it('falls back to Express on a non-OK Go status', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 503 });
    const runExpressFallback = jest.fn().mockResolvedValue({ accepted: 4 });

    const result = await requestJsonWithGoFallback<Result>({
      ...baseOptions(),
      runExpressFallback,
    });

    expect(result).toEqual({ accepted: 4 });
  });

  it('falls back to Express when the Go worker is unreachable', async () => {
    fetchMock.mockRejectedValue(new Error('connect ECONNREFUSED'));
    const runExpressFallback = jest.fn().mockResolvedValue({ accepted: 5 });

    const result = await requestJsonWithGoFallback<Result>({
      ...baseOptions(),
      runExpressFallback,
    });

    expect(result).toEqual({ accepted: 5 });
  });

  it('skips the Go call entirely when the worker is not configured', async () => {
    delete process.env.GO_WORKER_URL;
    const runExpressFallback = jest.fn().mockResolvedValue({ accepted: 6 });

    const result = await requestJsonWithGoFallback<Result>({
      ...baseOptions(),
      runExpressFallback,
    });

    expect(result).toEqual({ accepted: 6 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('skips the Go call entirely when the token is blank', async () => {
    process.env.GO_WORKER_TOKEN = '   ';
    const runExpressFallback = jest.fn().mockResolvedValue({ accepted: 7 });

    const result = await requestJsonWithGoFallback<Result>({
      ...baseOptions(),
      runExpressFallback,
    });

    expect(result).toEqual({ accepted: 7 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('propagates an Express fallback failure to the caller', async () => {
    fetchMock.mockRejectedValue(new Error('timeout'));
    const runExpressFallback = jest.fn().mockRejectedValue(new Error('db down'));

    await expect(
      requestJsonWithGoFallback<Result>({ ...baseOptions(), runExpressFallback })
    ).rejects.toThrow('db down');
  });
});
