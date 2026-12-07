/**
 * Basics of lib/offlineRouteShells.ts that need no network: route lists,
 * permanent-route check, settlePool, warming cancel flag, protected routes,
 * and the cached-route scan over a fake Cache Storage.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  isPermanentShellRoute, PERMANENT_PUBLIC_SHELL_ROUTES, PERMANENT_PERSONAL_SHELL_ROUTES,
  CORE_ROUTES, PERSONAL_SHELL_ROUTES, PERSONAL_SHELL_ROUTES_ESSENTIAL, CACHE_VERSION_SUFFIX,
  settlePool, requestWarmingCancel, resetWarmingCancel, isWarmingCancelled,
  PROTECTED_FROM_DELETE, getKnownRoutes, getCachedRouteEntries,
} from '@/lib/offlineRouteShells';

afterEach(() => { resetWarmingCancel(); vi.unstubAllGlobals(); });

describe('route lists', () => {
  it('permanent routes are recognised, ignoring the query string', () => {
    const pub = PERMANENT_PUBLIC_SHELL_ROUTES[0];
    expect(isPermanentShellRoute(pub)).toBe(true);
    expect(isPermanentShellRoute(`${pub}?x=1`)).toBe(true);
    expect(isPermanentShellRoute('/definitely-not-a-route')).toBe(false);
    const personal = PERMANENT_PERSONAL_SHELL_ROUTES[0];
    expect(isPermanentShellRoute(personal, true)).toBe(true);
    expect(isPermanentShellRoute('', false)).toBe(isPermanentShellRoute('/', false));
  });
  it('core routes include the offline fallback and home, with no duplicates', () => {
    expect(CORE_ROUTES).toContain('/');
    expect(CORE_ROUTES).toContain('/offline');
    expect(new Set(CORE_ROUTES).size).toBe(CORE_ROUTES.length);
    expect(PERSONAL_SHELL_ROUTES).toBe(PERSONAL_SHELL_ROUTES_ESSENTIAL);
    expect(CACHE_VERSION_SUFFIX).toMatch(/^v\d+$/);
  });
  it('getKnownRoutes lists public routes first, then personal', () => {
    const all = getKnownRoutes();
    expect(all).toHaveLength(CORE_ROUTES.length + PERSONAL_SHELL_ROUTES_ESSENTIAL.length);
    expect(all[0]).toEqual({ route: CORE_ROUTES[0], personal: false });
    expect(all.at(-1)?.personal).toBe(true);
  });
  it('/ and /offline can never be deleted', () => {
    expect(PROTECTED_FROM_DELETE.has('/')).toBe(true);
    expect(PROTECTED_FROM_DELETE.has('/offline')).toBe(true);
    expect(PROTECTED_FROM_DELETE.size).toBe(2);
  });
});

describe('settlePool', () => {
  it('keeps result order and captures rejections', async () => {
    const res = await settlePool([1, 2, 3, 4], 2, async (n) => {
      if (n === 3) throw new Error('bad');
      return n * 10;
    });
    expect(res.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled', 'rejected', 'fulfilled']);
    expect((res[3] as PromiseFulfilledResult<number>).value).toBe(40);
  });
  it('never exceeds the concurrency limit', async () => {
    let active = 0; let peak = 0;
    await settlePool(Array.from({ length: 8 }, (_, i) => i), 3, async () => {
      active += 1; peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      active -= 1;
    });
    expect(peak).toBe(3);
  });
  it('handles empty input and a zero limit', async () => {
    expect(await settlePool([], 4, async () => 1)).toEqual([]);
    const res = await settlePool([1, 2], 0, async (n) => n);
    expect(res.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
  });
});

describe('warming cancel flag', () => {
  it('request/reset toggles the flag', () => {
    expect(isWarmingCancelled()).toBe(false);
    requestWarmingCancel();
    expect(isWarmingCancelled()).toBe(true);
    resetWarmingCancel();
    expect(isWarmingCancelled()).toBe(false);
  });
});

describe('getCachedRouteEntries', () => {
  function fakeCaches(entries: Record<string, Array<{ url: string; type?: string }>>) {
    return {
      open: vi.fn(async (name: string) => {
        const list = entries[name] ?? [];
        return {
          keys: async () => list.map((e) => ({ url: e.url })),
          match: async (req: { url: string }) => {
            const hit = list.find((e) => e.url === req.url);
            return hit ? { headers: { get: () => hit.type ?? 'text/html; charset=utf-8' } } : undefined;
          },
        };
      }),
    };
  }

  it('returns an empty list when Cache Storage is missing', async () => {
    vi.stubGlobal('caches', undefined);
    expect(await getCachedRouteEntries()).toEqual([]);
  });

  it('keeps visited HTML pages and skips assets, api, auth, rsc and cross-origin entries', async () => {
    const o = window.location.origin;
    // the caches are keyed by name, so feed the same list to whichever name is asked
    const list = [
      { url: `${o}/products?sort=new` },
      { url: `${o}/_next/static/a.js` },
      { url: `${o}/api/v1/ads` },
      { url: `${o}/login` },
      { url: `${o}/reset-password/abc` },
      { url: `${o}/products?_rsc=1` },
      { url: `${o}/logo.png` },
      { url: `${o}/json-page`, type: 'application/json' },
      { url: 'https://other.example/x' },
    ];
    vi.stubGlobal('caches', { open: async () => fakeCaches({ any: list }).open('any') });
    const result = await getCachedRouteEntries();
    const routes = result.map((r) => r.route);
    expect(new Set(routes)).toEqual(new Set(['/products?sort=new']));
    // the same entry is visible in both caches, so it is reported once per scope
    expect(result.map((r) => r.personal).sort()).toEqual([false, true]);
  });

  it('survives a cache that throws', async () => {
    vi.stubGlobal('caches', { open: async () => { throw new Error('nope'); } });
    expect(await getCachedRouteEntries()).toEqual([]);
  });
});
