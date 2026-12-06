/**
 * __tests__/unit/lib/offlineWarmingCoordinator.test.ts
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const reportBackgroundFailure = vi.hoisted(() => vi.fn());
vi.mock('@/lib/backgroundTask', () => ({ reportBackgroundFailure }));

const storage = vi.hoisted(() => ({
  data: new Map<string, string>(),
  get: vi.fn((key: string) => storage.data.get(key) ?? null),
  set: vi.fn((key: string, value: string) => void storage.data.set(key, value)),
  remove: vi.fn((key: string) => void storage.data.delete(key)),
}));
vi.mock('@/lib/browserStorage', () => ({
  safeStorageGet: storage.get,
  safeStorageSet: storage.set,
  safeStorageRemove: storage.remove,
}));

import {
  acquireWarmingLock,
  runUnderWarmingLock,
  describeCoordination,
} from '@/lib/offlineWarmingCoordinator';

type LockCallback = (lock: { name: string } | null) => Promise<void> | void;

const withWebLocks = (impl: (cb: LockCallback) => Promise<void>) => {
  const request = vi.fn(
    (_name: string, _opts: unknown, cb: LockCallback) => impl(cb),
  );
  vi.stubGlobal('navigator', { locks: { request } });
  return request;
};

describe('acquireWarmingLock — Web Locks path', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('acquires and releases through navigator.locks', async () => {
    let callbackDone!: () => void;
    const callbackGate = new Promise<void>((r) => (callbackDone = r));
    const request = withWebLocks(async (cb) => {
      const inner = cb({ name: 'marketplat-warming' });
      await callbackGate;
      await inner;
    });

    const release = await acquireWarmingLock();
    expect(release).not.toBeNull();
    expect(request).toHaveBeenCalledWith(
      'marketplat-warming',
      { mode: 'exclusive', ifAvailable: true },
      expect.any(Function),
    );

    callbackDone();
    await release!();
    // idempotent release
    await release!();
  });

  it('returns null when another tab holds the lock', async () => {
    withWebLocks(async (cb) => {
      await cb(null);
    });
    await expect(acquireWarmingLock()).resolves.toBeNull();
  });

  it('reports a rejected lock request instead of leaking an unhandled rejection', async () => {
    withWebLocks(async (cb) => {
      await cb({ name: 'x' });
      throw new Error('locks exploded');
    });
    const release = await acquireWarmingLock();
    await release!();
    await new Promise((r) => setTimeout(r, 0));
    expect(reportBackgroundFailure).toHaveBeenCalledWith(
      'frontend/lib/offlineWarmingCoordinator.ts',
      expect.any(Error),
    );
  });
});

describe('acquireWarmingLock — localStorage fallback', () => {
  beforeEach(() => {
    storage.data.clear();
    vi.clearAllMocks();
    vi.stubGlobal('navigator', {}); // no locks
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('acquires when free and refuses while a fresh lock is held', async () => {
    const first = await acquireWarmingLock();
    expect(first).not.toBeNull();

    const second = await acquireWarmingLock();
    expect(second).toBeNull();

    await first!();
    const third = await acquireWarmingLock();
    expect(third).not.toBeNull();
    await third!();
  });

  it('steals a lock older than the 5-minute TTL', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    storage.data.set('marketplat-warming-lock:marketplat-warming', '1000');
    const release = await acquireWarmingLock();
    expect(release).not.toBeNull();
    await release!();
  });

  it('keeps per-name locks independent', async () => {
    const a = await acquireWarmingLock('lock-a');
    const b = await acquireWarmingLock('lock-b');
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    await a!();
    await b!();
  });

  it('only clears the fallback key if it still owns it', async () => {
    const release = await acquireWarmingLock('own-test');
    // another writer overwrote the key after we took it
    storage.data.set('marketplat-warming-lock:own-test', '999999999999');
    await release!();
    expect(storage.data.has('marketplat-warming-lock:own-test')).toBe(true);
  });

  it('treats unreadable and corrupt storage as no lock', async () => {
    storage.data.set('marketplat-warming-lock:corrupt', 'not-a-number');
    const release = await acquireWarmingLock('corrupt');
    expect(release).not.toBeNull();
    await release!();
  });
});

describe('runUnderWarmingLock', () => {
  beforeEach(() => storage.data.clear());
  afterEach(() => vi.unstubAllGlobals());

  it('runs fn under the lock and releases afterwards', async () => {
    vi.stubGlobal('navigator', {});
    const fn = vi.fn().mockResolvedValue(undefined);
    await expect(runUnderWarmingLock(fn)).resolves.toBe(true);
    expect(fn).toHaveBeenCalledTimes(1);
    // lock released: a second run also proceeds
    await expect(runUnderWarmingLock(fn)).resolves.toBe(true);
  });

  it('no-ops when another tab holds the lock', async () => {
    vi.stubGlobal('navigator', {});
    storage.data.set('marketplat-warming-lock:marketplat-warming', String(Date.now()));
    const fn = vi.fn();
    await expect(runUnderWarmingLock(fn)).resolves.toBe(false);
    expect(fn).not.toHaveBeenCalled();
  });

  it('releases even when fn throws', async () => {
    vi.stubGlobal('navigator', {});
    const fn = vi.fn().mockRejectedValue(new Error('warming broke'));
    await expect(runUnderWarmingLock(fn)).rejects.toThrow('warming broke');
    expect(storage.data.has('marketplat-warming-lock:marketplat-warming')).toBe(false);
  });
});

describe('describeCoordination', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reports web-locks when navigator.locks exists', () => {
    vi.stubGlobal('navigator', { locks: { request: vi.fn() } });
    expect(describeCoordination()).toBe('web-locks');
  });

  it('reports localstorage when only localStorage works', () => {
    vi.stubGlobal('navigator', {});
    expect(describeCoordination()).toBe('localstorage');
  });

  it('reports none when localStorage throws', () => {
    vi.stubGlobal('navigator', {});
    const original = globalThis.localStorage;
    vi.stubGlobal('localStorage', {
      setItem: () => {
        throw new Error('denied');
      },
      removeItem: () => {},
    });
    expect(describeCoordination()).toBe('none');
    vi.stubGlobal('localStorage', original);
  });
});
