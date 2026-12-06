/**
 * __tests__/unit/lib/swReady.test.ts
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { getActiveSW, getServiceWorkerStatus } from '@/lib/swReady';

type SWGlobal = {
  getRegistration: () => Promise<unknown>;
  ready: Promise<unknown>;
  controller?: unknown;
};

const stubSW = (sw: Partial<SWGlobal> | undefined) => {
  if (sw === undefined) {
    // Navigator without the serviceWorker key at all.
    vi.stubGlobal('navigator', {});
    return;
  }
  vi.stubGlobal('navigator', { serviceWorker: sw });
};

describe('getActiveSW', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('returns null when serviceWorker is unsupported', async () => {
    stubSW(undefined);
    await expect(getActiveSW()).resolves.toBeNull();
  });

  it('returns an existing registration immediately without touching ready', async () => {
    const reg = { active: {} };
    const ready = new Promise(() => {}); // never settles — must not matter
    stubSW({ getRegistration: vi.fn().mockResolvedValue(reg), ready });
    await expect(getActiveSW()).resolves.toBe(reg);
  });

  it('resolves null after the timeout when no SW is registered', async () => {
    stubSW({ getRegistration: vi.fn().mockResolvedValue(undefined), ready: new Promise(() => {}) });
    const p = getActiveSW(1_500);
    await vi.advanceTimersByTimeAsync(1_500);
    await expect(p).resolves.toBeNull();
  });

  it('resolves with the registration when ready wins the race', async () => {
    const reg = { active: {} };
    stubSW({ getRegistration: vi.fn().mockResolvedValue(undefined), ready: Promise.resolve(reg) });
    await expect(getActiveSW()).resolves.toBe(reg);
  });

  it('resolves null when ready rejects and when getRegistration throws then ready rejects', async () => {
    stubSW({ getRegistration: vi.fn().mockResolvedValue(undefined), ready: Promise.reject(new Error('no sw')) });
    await expect(getActiveSW()).resolves.toBeNull();

    stubSW({ getRegistration: vi.fn().mockRejectedValue(new Error('blocked')), ready: Promise.reject(new Error('no sw')) });
    await expect(getActiveSW()).resolves.toBeNull();
  });
});

describe('getServiceWorkerStatus', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const withWorker = (postMessage: (msg: unknown, ports: unknown[]) => void) => {
    const worker = { postMessage };
    stubSW({
      getRegistration: vi.fn().mockResolvedValue({ active: worker }),
      ready: Promise.resolve({ active: worker }),
    });
    return worker;
  };

  it('returns null when there is no active worker and no controller', async () => {
    stubSW({ getRegistration: vi.fn().mockResolvedValue({ active: null }), ready: Promise.resolve(null) });
    const p = getServiceWorkerStatus(100);
    await vi.advanceTimersByTimeAsync(100);
    await expect(p).resolves.toBeNull();
  });

  it('returns the SW status when the worker answers the handshake', async () => {
    withWorker((_msg, ports) => {
      const port = (ports as MessagePort[])[0]!;
      port.postMessage({
        type: 'SW_STATUS',
        cacheVersion: 'v38',
        state: 'active',
        timestamp: 123,
      });
    });
    await expect(getServiceWorkerStatus()).resolves.toEqual({
      type: 'SW_STATUS', cacheVersion: 'v38', state: 'active', timestamp: 123,
    });
  });

  it('rejects a malformed handshake reply', async () => {
    withWorker((_msg, ports) => {
      (ports as MessagePort[])[0]!.postMessage({ type: 'OTHER' });
    });
    await expect(getServiceWorkerStatus()).resolves.toBeNull();
  });

  it('returns null on timeout when the worker never answers', async () => {
    withWorker(() => {});
    const p = getServiceWorkerStatus(200);
    await vi.advanceTimersByTimeAsync(200);
    await expect(p).resolves.toBeNull();
  });

  it('returns null when postMessage throws', async () => {
    withWorker(() => {
      throw new Error('dead worker');
    });
    await expect(getServiceWorkerStatus()).resolves.toBeNull();
  });
});
