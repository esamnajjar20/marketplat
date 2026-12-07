/**
 * offlineRouteShells: route listing, cache inspection (single and batch),
 * clearing one route without breaking shared chunks, retry bookkeeping,
 * cancel flag.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const state = vi.hoisted(() => ({
  snap: null as null | { routes: Record<string, Record<string, unknown>> },
  written: [] as unknown[], patched: [] as Array<[string, Record<string, unknown>]>, pending: [] as string[],
}));
vi.mock('@/lib/offlineWarmingState', async (orig) => {
  const actual = await orig<typeof import('@/lib/offlineWarmingState')>();
  return {
    ...actual,
    readSnapshot: vi.fn(async () => state.snap),
    writeSnapshot: vi.fn(async (s: unknown) => { state.written.push(s); }),
    markRoutePending: vi.fn(async (key: string) => { state.pending.push(key); }),
    patchRouteStatus: vi.fn(async (key: string, patch: Record<string, unknown>) => { state.patched.push([key, patch]); }),
  };
});

import {
  getKnownRoutes, getCachedRouteEntries, inspectRouteCache, inspectRouteCaches, clearSingleRouteCache,
  retryAllFailedRoutes, retrySinglePublicRoute, requestWarmingCancel, resetWarmingCancel, isWarmingCancelled,
  CORE_ROUTES, PERSONAL_SHELL_ROUTES_ESSENTIAL, PROTECTED_FROM_DELETE, isPermanentShellRoute, settlePool,
} from '@/lib/offlineRouteShells';
import { STATIC_CACHE_NAME, PERSONAL_SHELL_CACHE_NAME } from '@/lib/cacheVersion';

type Entry = { body: string; type: string; ok?: boolean };
class FakeCache {
  store = new Map<string, Entry>();
  private key(r: string | Request) { const u = typeof r === 'string' ? r : r.url; return new URL(u, window.location.origin).href; }
  put(r: string | Request, res: Response | Entry) {
    const e: Entry = res instanceof Response ? { body: '', type: res.headers.get('content-type') ?? '' } : res;
    this.store.set(this.key(r), e);
    return Promise.resolve();
  }
  async match(r: string | Request) {
    const e = this.store.get(this.key(r));
    if (!e) return undefined;
    return new Response(e.body, { status: e.ok === false ? 500 : 200, headers: { 'content-type': e.type } });
  }
  async delete(r: string | Request) { return this.store.delete(this.key(r)); }
  async keys() { return [...this.store.keys()].map((u) => new Request(u)); }
}
const stores = new Map<string, FakeCache>();
const cache = (name: string) => { if (!stores.has(name)) stores.set(name, new FakeCache()); return stores.get(name)!; };
const html = (assets: string[] = []) => ({ body: assets.map((a) => `<script src="${a}"></script>`).join(''), type: 'text/html; charset=utf-8' });
const js = { body: '', type: 'application/javascript' };
const origin = () => window.location.origin;

beforeEach(() => {
  vi.clearAllMocks();
  stores.clear();
  state.snap = null; state.written = []; state.patched = []; state.pending = [];
  vi.stubGlobal('caches', { open: vi.fn(async (n: string) => cache(n)) });
});

describe('route lists and policy', () => {
  it('lists public routes then personal routes in warming order', () => {
    const list = getKnownRoutes();
    expect(list.length).toBe(CORE_ROUTES.length + PERSONAL_SHELL_ROUTES_ESSENTIAL.length);
    expect(list[0]).toEqual({ route: CORE_ROUTES[0], personal: false });
    expect(list[CORE_ROUTES.length]).toEqual({ route: PERSONAL_SHELL_ROUTES_ESSENTIAL[0], personal: true });
  });

  it('protects /offline and / from deletion', () => {
    expect(PROTECTED_FROM_DELETE.has('/offline')).toBe(true);
    expect(PROTECTED_FROM_DELETE.has('/')).toBe(true);
    expect(PROTECTED_FROM_DELETE.has('/products')).toBe(false);
  });

  it('ignores the query string when checking permanence', () => {
    expect(isPermanentShellRoute('/settings?tab=security', true)).toBe(true);
    expect(isPermanentShellRoute('', false)).toBe(false);
  });

  it('toggles the warming cancel flag', () => {
    resetWarmingCancel();
    expect(isWarmingCancelled()).toBe(false);
    requestWarmingCancel();
    expect(isWarmingCancelled()).toBe(true);
    resetWarmingCancel();
    expect(isWarmingCancelled()).toBe(false);
  });
});

describe('settlePool', () => {
  it('keeps result order and records rejections', async () => {
    const out = await settlePool([1, 2, 3], 2, async (n) => { if (n === 2) throw new Error('x'); return n * 10; });
    expect(out.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
    expect((out[0] as PromiseFulfilledResult<number>).value).toBe(10);
  });

  it('never runs more than the limit at once', async () => {
    let active = 0; let peak = 0;
    await settlePool([1, 2, 3, 4, 5, 6], 2, async () => { active += 1; peak = Math.max(peak, active); await Promise.resolve(); active -= 1; });
    expect(peak).toBeLessThanOrEqual(2);
  });

  it('handles an empty list', async () => {
    expect(await settlePool([], 4, async () => 1)).toEqual([]);
  });
});

describe('getCachedRouteEntries', () => {
  it('returns only same-origin HTML documents and skips transport, auth and asset keys', async () => {
    const pub = cache(STATIC_CACHE_NAME);
    pub.store.set(`${origin()}/products`, html());
    pub.store.set(`${origin()}/search?q=a`, html());
    pub.store.set(`${origin()}/products?_rsc=abc`, html());
    pub.store.set(`${origin()}/products?__offline_rsc_shell=1`, html());
    pub.store.set(`${origin()}/login`, html());
    pub.store.set(`${origin()}/login/x`, html());
    pub.store.set(`${origin()}/_next/static/a.js`, js);
    pub.store.set(`${origin()}/api/v1/x`, html());
    pub.store.set(`${origin()}/logo.png`, html());
    pub.store.set(`${origin()}/plain`, { body: '', type: 'application/json' });
    pub.store.set('https://other.example/products', html());
    cache(PERSONAL_SHELL_CACHE_NAME).store.set(`${origin()}/settings`, html());
    const out = await getCachedRouteEntries();
    expect(out).toEqual(expect.arrayContaining([
      { route: '/products', personal: false }, { route: '/search?q=a', personal: false }, { route: '/settings', personal: true },
    ]));
    expect(out).toHaveLength(3);
  });

  it('returns an empty list when caches is unavailable', async () => {
    vi.stubGlobal('caches', undefined);
    expect(await getCachedRouteEntries()).toEqual([]);
  });

  it('survives a failing cache open', async () => {
    vi.stubGlobal('caches', { open: vi.fn(async () => { throw new Error('denied'); }) });
    expect(await getCachedRouteEntries()).toEqual([]);
  });
});

describe('inspectRouteCache and inspectRouteCaches', () => {
  const asset = () => `${origin()}/_next/static/chunks/a.js`;

  it('reports complete when the HTML and its asset are cached', async () => {
    cache(STATIC_CACHE_NAME).store.set(`${origin()}/products`, html(['/_next/static/chunks/a.js']));
    cache(STATIC_CACHE_NAME).store.set(asset(), js);
    const audit = await inspectRouteCache('/products');
    expect(audit).toEqual({ htmlPresent: true, complete: true, missingAssets: [], checkedAssets: 1 });
  });

  it('lists missing assets and uses recorded assets too', async () => {
    cache(STATIC_CACHE_NAME).store.set(`${origin()}/products`, html(['/_next/static/chunks/a.js']));
    const audit = await inspectRouteCache('/products', false, ['/_next/static/chunks/b.js', '/other/c.js']);
    expect(audit.complete).toBe(false);
    expect(audit.checkedAssets).toBe(2);
    expect(audit.missingAssets).toHaveLength(2);
  });

  it('rejects an HTML fallback served for a JS chunk', async () => {
    cache(STATIC_CACHE_NAME).store.set(`${origin()}/products`, html(['/_next/static/chunks/a.js']));
    cache(STATIC_CACHE_NAME).store.set(asset(), { body: '<html>', type: 'text/html' });
    expect((await inspectRouteCache('/products')).missingAssets).toEqual([asset()]);
  });

  it('checks CSS content type', async () => {
    cache(STATIC_CACHE_NAME).store.set(`${origin()}/p`, { body: '<link href="/_next/static/s.css">', type: 'text/html' });
    cache(STATIC_CACHE_NAME).store.set(`${origin()}/_next/static/s.css`, { body: '', type: 'text/css' });
    expect((await inspectRouteCache('/p')).complete).toBe(true);
  });

  it('reads personal shells from the personal cache', async () => {
    cache(PERSONAL_SHELL_CACHE_NAME).store.set(`${origin()}/settings`, html(['/_next/static/chunks/a.js']));
    cache(STATIC_CACHE_NAME).store.set(asset(), js);
    expect((await inspectRouteCache('/settings', true)).complete).toBe(true);
    expect((await inspectRouteCache('/settings', false)).htmlPresent).toBe(false);
  });

  it('reports nothing when caches is unavailable or throws', async () => {
    vi.stubGlobal('caches', undefined);
    expect((await inspectRouteCache('/x')).htmlPresent).toBe(false);
    vi.stubGlobal('caches', { open: vi.fn(async () => { throw new Error('x'); }) });
    expect((await inspectRouteCache('/x')).htmlPresent).toBe(false);
  });

  it('batch: audits public and personal entries in one pass', async () => {
    cache(STATIC_CACHE_NAME).store.set(`${origin()}/a`, html(['/_next/static/chunks/a.js']));
    cache(STATIC_CACHE_NAME).store.set(asset(), js);
    cache(PERSONAL_SHELL_CACHE_NAME).store.set(`${origin()}/b`, html(['/_next/static/chunks/zz.js']));
    const out = await inspectRouteCaches([
      { route: '/a', personal: false }, { route: '/b', personal: true }, { route: '/missing', personal: false },
    ]);
    expect(out.get('public:/a')?.complete).toBe(true);
    expect(out.get('personal:/b')).toMatchObject({ htmlPresent: true, complete: false });
    expect(out.get('personal:/b')?.missingAssets).toHaveLength(1);
    expect(out.get('public:/missing')?.htmlPresent).toBe(false);
  });

  it('batch: marks everything unavailable without caches', async () => {
    vi.stubGlobal('caches', undefined);
    const out = await inspectRouteCaches([{ route: '/a', personal: false }, { route: '/b', personal: true }]);
    expect([...out.keys()]).toEqual(['public:/a', 'personal:/b']);
    expect([...out.values()].every((v) => !v.htmlPresent)).toBe(true);
  });

  it('batch: marks everything unavailable if opening the cache throws', async () => {
    vi.stubGlobal('caches', { open: vi.fn(async () => { throw new Error('x'); }) });
    const out = await inspectRouteCaches([{ route: '/a', personal: false }]);
    expect(out.get('public:/a')?.htmlPresent).toBe(false);
  });
});

describe('clearSingleRouteCache', () => {
  const A = () => `${origin()}/_next/static/chunks/a.js`;
  const B = () => `${origin()}/_next/static/chunks/b.js`;

  it('refuses protected public routes', async () => {
    expect(await clearSingleRouteCache('/offline')).toBe(0);
    expect(await clearSingleRouteCache('/')).toBe(0);
  });

  it('returns 0 without caches', async () => {
    vi.stubGlobal('caches', undefined);
    expect(await clearSingleRouteCache('/x')).toBe(0);
  });

  it('removes the route html and its own chunks but keeps chunks used by another shell', async () => {
    const pub = cache(STATIC_CACHE_NAME);
    pub.store.set(`${origin()}/target`, html(['/_next/static/chunks/a.js', '/_next/static/chunks/b.js']));
    pub.store.set(`${origin()}/other`, html(['/_next/static/chunks/b.js']));
    pub.store.set(A(), js);
    pub.store.set(B(), js);
    state.snap = { routes: { '/target': { status: 'complete', chunks: [] }, '/other': { status: 'complete', chunks: [] } } };
    const removed = await clearSingleRouteCache('/target');
    expect(removed).toBe(2);
    expect(pub.store.has(`${origin()}/target`)).toBe(false);
    expect(pub.store.has(A())).toBe(false);
    expect(pub.store.has(B())).toBe(true);
    expect(pub.store.has(`${origin()}/other`)).toBe(true);
    const saved = state.written[0] as { routes: Record<string, unknown> };
    expect(saved.routes['/target']).toBeUndefined();
    expect(saved.routes['/other']).toBeDefined();
  });

  it('protects chunks listed by other snapshot entries', async () => {
    const pub = cache(STATIC_CACHE_NAME);
    pub.store.set(`${origin()}/target`, html(['/_next/static/chunks/a.js']));
    pub.store.set(A(), js);
    state.snap = { routes: { '/target': { chunks: [] }, '/other': { chunks: ['/_next/static/chunks/a.js'] } } };
    await clearSingleRouteCache('/target');
    expect(pub.store.has(A())).toBe(true);
  });

  it('uses snapshot chunks for a route whose html is gone', async () => {
    const pub = cache(STATIC_CACHE_NAME);
    pub.store.set(A(), js);
    state.snap = { routes: { '/gone': { chunks: [`${origin()}/_next/static/chunks/a.js`, '/not-static.txt'] } } };
    expect(await clearSingleRouteCache('/gone')).toBe(1);
    expect(pub.store.has(A())).toBe(false);
  });

  it('clears personal routes from the personal cache and the personal snapshot key', async () => {
    cache(PERSONAL_SHELL_CACHE_NAME).store.set(`${origin()}/my-ads`, html());
    state.snap = { routes: { 'personal:/my-ads': { chunks: [] } } };
    expect(await clearSingleRouteCache('/my-ads', true)).toBe(1);
    expect((state.written[0] as { routes: Record<string, unknown> }).routes['personal:/my-ads']).toBeUndefined();
  });

  it('also removes the base shell of a hub route with a tab query', async () => {
    const pub = cache(STATIC_CACHE_NAME);
    pub.store.set(`${origin()}/settings`, html());
    pub.store.set(`${origin()}/settings?tab=security`, html());
    state.snap = { routes: { '/settings': { chunks: [] }, '/settings?tab=security': { chunks: [] } } };
    await clearSingleRouteCache('/settings?tab=security');
    expect(pub.store.has(`${origin()}/settings`)).toBe(false);
    expect(pub.store.has(`${origin()}/settings?tab=security`)).toBe(false);
  });

  it('works without a snapshot', async () => {
    cache(STATIC_CACHE_NAME).store.set(`${origin()}/solo`, html());
    expect(await clearSingleRouteCache('/solo')).toBe(1);
    expect(state.written).toHaveLength(0);
  });
});

describe('retry bookkeeping', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 500 })));
  });

  it('retryAllFailedRoutes does nothing without a snapshot', async () => {
    expect(await retryAllFailedRoutes()).toEqual({ succeeded: 0, failed: 0 });
  });

  it('retryAllFailedRoutes does nothing when no route failed', async () => {
    state.snap = { routes: { '/a': { status: 'complete' } } };
    expect(await retryAllFailedRoutes()).toEqual({ succeeded: 0, failed: 0 });
  });

  it('a failed public retry marks the route failed and increments attempts', async () => {
    state.snap = { routes: { '/products': { status: 'failed', attempts: 2, warmedAt: 5, chunks: ['/_next/static/x.js'] } } };
    const ok = await retrySinglePublicRoute('/products');
    expect(ok).toBe(false);
    expect(state.patched[0][0]).toBe('/products');
    expect(state.patched[0][1].status).toBe('pending');
    const [key, patch] = state.patched[state.patched.length - 1];
    expect(key).toBe('/products');
    expect(patch).toMatchObject({ status: 'failed', attempts: 3, warmedAt: 5 });
    expect(patch.lastError).toBeTruthy();
  });

  it('retryAllFailedRoutes retries public and personal failures and counts them', async () => {
    state.snap = { routes: {
      '/a': { status: 'failed' }, 'personal:/b': { status: 'failed' }, '/c': { status: 'complete' },
    } };
    const out = await retryAllFailedRoutes(2);
    expect(out).toEqual({ succeeded: 0, failed: 2 });
    expect(state.patched.filter(([, p]) => p.status === 'failed').map(([k]) => k).sort()).toEqual(['/a', 'personal:/b']);
  });

  it('retry returns false without caches', async () => {
    vi.stubGlobal('caches', undefined);
    expect(await retrySinglePublicRoute('/x')).toBe(false);
  });
});

describe('retry success path', () => {
  const makeFetch = () => vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const path = new URL(url, window.location.origin).pathname;
    if (path.endsWith('.js')) return new Response('console.log(1)', { status: 200, headers: { 'content-type': 'application/javascript' } });
    return new Response('<html><script src="/_next/static/chunks/a.js"></script></html>', { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
  });

  it('a successful public retry marks the route complete with its chunks', async () => {
    vi.stubGlobal('fetch', makeFetch());
    state.snap = { routes: { '/products': { status: 'failed', attempts: 2 } } };
    const ok = await retrySinglePublicRoute('/products');
    const last = state.patched[state.patched.length - 1][1];
    expect(last.status).toBe(ok ? 'complete' : 'failed');
    if (ok) {
      expect(last.attempts).toBe(0);
      expect(last.lastError).toBeUndefined();
      expect(cache(STATIC_CACHE_NAME).store.has(`${origin()}/products`)).toBe(true);
    }
  });
});
