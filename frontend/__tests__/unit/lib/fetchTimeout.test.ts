/**
 * __tests__/unit/lib/fetchTimeout.test.ts
 * NETWORK-FETCH-TIMEOUT-01: fetchWithTimeout enforces a hard deadline
 * unless the caller supplied their own AbortSignal.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fetchWithTimeout } from '@/lib/fetchTimeout';

const fetchMock = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('fetchWithTimeout', () => {
  it('passes through a caller-supplied signal without adding a second controller', async () => {
    const controller = new AbortController();
    fetchMock.mockResolvedValue(new Response('ok'));
    await fetchWithTimeout('/api/x', { signal: controller.signal });
    expect(fetchMock).toHaveBeenCalledWith('/api/x', { signal: controller.signal });
  });

  it('resolves normally when the fetch answers before the deadline', async () => {
    fetchMock.mockResolvedValue(new Response('ok'));
    const res = await fetchWithTimeout('/api/x');
    expect(res.status).toBe(200);
    const [, init] = fetchMock.mock.calls[0];
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init.signal.aborted).toBe(false);
  });

  it('aborts the request after the timeout', async () => {
    fetchMock.mockImplementation((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
      }));
    const pending = fetchWithTimeout('/api/slow', {}, 5000);
    const assertion = expect(pending).rejects.toThrow('Aborted');
    await vi.advanceTimersByTimeAsync(5000);
    await assertion;
  });

  it('defaults to a 15 second deadline', async () => {
    fetchMock.mockImplementation((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
      }));
    const pending = fetchWithTimeout('/api/slow');
    const assertion = expect(pending).rejects.toThrow('Aborted');
    await vi.advanceTimersByTimeAsync(14_999);
    await vi.advanceTimersByTimeAsync(1);
    await assertion;
  });

  it('clears the timer once the fetch settles', async () => {
    const clearSpy = vi.spyOn(globalThis, 'clearTimeout');
    fetchMock.mockResolvedValue(new Response('ok'));
    await fetchWithTimeout('/api/x');
    expect(clearSpy).toHaveBeenCalled();
  });
});
