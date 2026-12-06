/**
 * __tests__/unit/lib/offlineWarmingState.test.ts
 * Warming snapshot persistence (IndexedDB-backed, tested against an
 * in-memory IDB fake), cache-version invalidation and the pure helpers
 * (isBuildChanged / shouldSweep / backoffForAttempts).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { WarmingSnapshot } from '@/lib/offlineWarmingState';

// ── In-memory IndexedDB fake (only what this module touches) ─────
function makeFakeIDB() {
  const store = new Map<string, unknown>();
  const db = {
    objectStoreNames: { contains: (n: string) => n === 'state' },
    createObjectStore: () => ({}),
    onversionchange: null as null | (() => void),
    onclose: null as null | (() => void),
    close: () => {},
    transaction: () => {
      const tx: {
        oncomplete: null | (() => void);
        onerror: null | (() => void);
        onabort: null | (() => void);
        error: null;
        objectStore: () => unknown;
      } = { oncomplete: null, onerror: null, onabort: null, error: null, objectStore: () => ({}) };
      tx.objectStore = () => ({
        get: (key: string) => {
          const req: { result?: unknown; error: null; onsuccess: null | (() => void); onerror: null | (() => void) } =
            { error: null, onsuccess: null, onerror: null };
          queueMicrotask(() => { req.result = store.get(key); req.onsuccess?.(); });
          return req;
        },
        put: (value: unknown, key: string) => {
          queueMicrotask(() => { store.set(key, value); tx.oncomplete?.(); });
          return {};
        },
        delete: (key: string) => {
          queueMicrotask(() => { store.delete(key); tx.oncomplete?.(); });
        },
      });
      return tx;
    },
  };
  return {
    open: () => {
      const req: {
        result: unknown; error: null;
        onsuccess: null | (() => void); onerror: null | (() => void);
        onblocked: null | (() => void); onupgradeneeded: null | (() => void);
      } = { result: db, error: null, onsuccess: null, onerror: null, onblocked: null, onupgradeneeded: null };
      queueMicrotask(() => { req.onupgradeneeded?.(); req.onsuccess?.(); });
      return req;
    },
    _store: store,
  };
}

let fake: ReturnType<typeof makeFakeIDB>;
type Mod = typeof import('@/lib/offlineWarmingState');
const fresh = async (): Promise<Mod> => {
  vi.resetModules();
  return import('@/lib/offlineWarmingState');
};
const meta = (status: 'pending' | 'complete' | 'failed' = 'complete') => ({
  status, chunks: ['/_next/static/a.js'], attempts: 1, lastAttempt: Date.now(),
});
const seed = async (mod: Mod, over: Partial<WarmingSnapshot> = {}) => {
  await mod.writeSnapshot({
    version: 1, cacheVersion: 'v1', liveUrls: [], routes: {},
    lastSweepAt: 0, updatedAt: 0, ...over,
  });
};

beforeEach(() => {
  localStorage.clear();
  fake = makeFakeIDB();
  vi.stubGlobal('indexedDB', fake);
});

describe('pure helpers', () => {
  it('isBuildChanged: two empty lists mean no change', async () => {
    const { isBuildChanged } = await fresh();
    expect(isBuildChanged([], [])).toBe(false);
  });

  it('isBuildChanged: an empty side against a non-empty side means a new build', async () => {
    const { isBuildChanged } = await fresh();
    expect(isBuildChanged([], ['/a.js'])).toBe(true);
    expect(isBuildChanged(['/a.js'], [])).toBe(true);
  });

  it('isBuildChanged: identical lists do not trigger a sweep', async () => {
    const { isBuildChanged } = await fresh();
    expect(isBuildChanged(['/a', '/b'], ['/b', '/a'])).toBe(false);
  });

  it('isBuildChanged: fewer than 5 differing URLs never triggers, whatever the ratio', async () => {
    const { isBuildChanged } = await fresh();
    expect(isBuildChanged(['/a', '/b'], ['/a', '/c'])).toBe(false);
  });

  it('isBuildChanged: 5+ differences under a 20% ratio does not trigger', async () => {
    const { isBuildChanged } = await fresh();
    const oldUrls = Array.from({ length: 100 }, (_, i) => `/chunk-${i}.js`);
    const newUrls = [...oldUrls.slice(5), '/new-1', '/new-2', '/new-3', '/new-4', '/new-5'];
    // 10 differing URLs / 100 max = 10% — under threshold.
    expect(isBuildChanged(oldUrls, newUrls)).toBe(false);
  });

  it('isBuildChanged: 5+ differences at or above a 20% ratio triggers the sweep', async () => {
    const { isBuildChanged } = await fresh();
    const oldUrls = Array.from({ length: 10 }, (_, i) => `/old-${i}.js`);
    const newUrls = Array.from({ length: 10 }, (_, i) => `/new-${i}.js`);
    expect(isBuildChanged(oldUrls, newUrls)).toBe(true);
  });

  it('shouldSweep: never swept (0) or over an hour ago → sweep; recent → wait', async () => {
    const { shouldSweep } = await fresh();
    expect(shouldSweep(0)).toBe(true);
    expect(shouldSweep(Date.now() - 61 * 60 * 1000)).toBe(true);
    expect(shouldSweep(Date.now() - 5 * 60 * 1000)).toBe(false);
  });

  it('backoffForAttempts: exponential from 2s, capped at 30 minutes', async () => {
    const { backoffForAttempts } = await fresh();
    expect(backoffForAttempts(0)).toBe(0);
    expect(backoffForAttempts(1)).toBe(2_000);
    expect(backoffForAttempts(2)).toBe(4_000);
    expect(backoffForAttempts(3)).toBe(8_000);
    expect(backoffForAttempts(20)).toBe(30 * 60 * 1000);
  });
});

describe('snapshot persistence', () => {
  it('readSnapshot returns null before anything is written', async () => {
    const mod = await fresh();
    expect(await mod.readSnapshot()).toBeNull();
  });

  it('writeSnapshot + readSnapshot round-trips and stamps updatedAt', async () => {
    const mod = await fresh();
    const before = Date.now();
    await seed(mod, { cacheVersion: 'v42' });
    const snap = await mod.readSnapshot();
    expect(snap?.cacheVersion).toBe('v42');
    expect(snap?.updatedAt).toBeGreaterThanOrEqual(before);
  });

  it('readSnapshot rejects a foreign schema version', async () => {
    const mod = await fresh();
    await seed(mod);
    fake._store.set('current', { version: 99, cacheVersion: 'v1' });
    expect(await mod.readSnapshot()).toBeNull();
  });

  it('patchRouteStatus creates the snapshot and records the route', async () => {
    const mod = await fresh();
    mod.setActiveCacheVersion('v7');
    await mod.patchRouteStatus('/products', meta('complete'));
    const snap = await mod.readSnapshot();
    expect(snap?.routes['/products']?.status).toBe('complete');
    expect(snap?.cacheVersion).toBe('v7');
  });

  it('patchRouteStatus merges into an existing snapshot without dropping other routes', async () => {
    const mod = await fresh();
    await mod.patchRouteStatus('/a', meta('complete'));
    await mod.patchRouteStatus('/b', meta('failed'));
    const snap = await mod.readSnapshot();
    expect(Object.keys(snap?.routes ?? {}).sort()).toEqual(['/a', '/b']);
    expect(snap?.routes['/b']?.status).toBe('failed');
  });

  it('recordLiveUrls deduplicates and sorts the list', async () => {
    const mod = await fresh();
    await mod.recordLiveUrls(['/z.js', '/a.js', '/z.js']);
    expect((await mod.readSnapshot())?.liveUrls).toEqual(['/a.js', '/z.js']);
  });

  it('recordSweepTime stores roughly now', async () => {
    const mod = await fresh();
    const before = Date.now();
    await mod.recordSweepTime();
    expect((await mod.readSnapshot())?.lastSweepAt).toBeGreaterThanOrEqual(before);
  });

  it('clearSnapshot wipes the stored snapshot', async () => {
    const mod = await fresh();
    await seed(mod);
    await mod.clearSnapshot();
    expect(await mod.readSnapshot()).toBeNull();
  });

  it('clearPersonalWarmingState drops only personal:* routes', async () => {
    const mod = await fresh();
    await seed(mod, {
      routes: {
        'personal:/profile': meta(),
        'personal:/orders': meta(),
        '/products': meta(),
      },
    });
    await mod.clearPersonalWarmingState();
    const snap = await mod.readSnapshot();
    expect(Object.keys(snap?.routes ?? {})).toEqual(['/products']);
  });

  it('clearPersonalWarmingState is a no-op when no snapshot exists', async () => {
    const mod = await fresh();
    await expect(mod.clearPersonalWarmingState()).resolves.toBeUndefined();
  });
});

describe('readSnapshotForCacheVersion', () => {
  it('returns the snapshot when the cache version matches', async () => {
    const mod = await fresh();
    await seed(mod, { cacheVersion: 'v9' });
    expect((await mod.readSnapshotForCacheVersion('v9'))?.cacheVersion).toBe('v9');
  });

  it('wipes the snapshot and stale localStorage markers on a version mismatch', async () => {
    const mod = await fresh();
    await seed(mod, { cacheVersion: 'old' });
    localStorage.setItem('marketplat:route-shells:last-warmed:old', '1');
    localStorage.setItem('marketplat:personal-shells:last-warmed:old', '1');
    localStorage.setItem('marketplat:core-bundle:last-warmed:old', '1');
    localStorage.setItem('marketplat:drip-last-pass:old', '1');
    localStorage.setItem('marketplat:warming-pref', 'full');
    expect(await mod.readSnapshotForCacheVersion('new')).toBeNull();
    expect(await mod.readSnapshot()).toBeNull();
    expect(localStorage.getItem('marketplat:route-shells:last-warmed:old')).toBeNull();
    expect(localStorage.getItem('marketplat:personal-shells:last-warmed:old')).toBeNull();
    expect(localStorage.getItem('marketplat:core-bundle:last-warmed:old')).toBeNull();
    expect(localStorage.getItem('marketplat:drip-last-pass:old')).toBeNull();
    // The user's own warming mode choice survives a deploy.
    expect(localStorage.getItem('marketplat:warming-pref')).toBe('full');
  });

  it('prunes stale cache-version-installed-at keys but keeps the current one', async () => {
    const mod = await fresh();
    await seed(mod, { cacheVersion: 'current' });
    localStorage.setItem('marketplat:cache-version-installed-at:current', '1');
    localStorage.setItem('marketplat:cache-version-installed-at:old-1', '1');
    localStorage.setItem('marketplat:cache-version-installed-at:old-2', '1');
    await mod.readSnapshotForCacheVersion('current');
    expect(localStorage.getItem('marketplat:cache-version-installed-at:current')).toBe('1');
    expect(localStorage.getItem('marketplat:cache-version-installed-at:old-1')).toBeNull();
    expect(localStorage.getItem('marketplat:cache-version-installed-at:old-2')).toBeNull();
  });
});

describe('degraded environments', () => {
  it('readSnapshot returns null and writers stay silent when IndexedDB is unavailable', async () => {
    vi.stubGlobal('indexedDB', undefined);
    const mod = await fresh();
    expect(await mod.readSnapshot()).toBeNull();
    await expect(mod.patchRouteStatus('/x', meta())).resolves.toBeUndefined();
    await expect(mod.recordLiveUrls(['/a'])).resolves.toBeUndefined();
    await expect(mod.clearSnapshot()).resolves.toBeUndefined();
  });
});
