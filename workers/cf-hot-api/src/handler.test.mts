import test from 'node:test';
import assert from 'node:assert/strict';
import { handle, matchRoute, normalizeDecimal, type Deps, type Queryable } from './handler.ts';

const env = {
  UPSTREAM_ORIGIN: 'https://up.example',
  FRONTEND_ORIGIN: 'https://app.example',
  HOT_API_ENABLED: 'true',
  HOT_API_ROUTES: 'categories,categoryBySlug',
};
const created = new Date('2026-01-01T00:00:00Z');
const parent = { id: 'p1', name: 'Cars', nameAr: 'سيارات', slug: 'cars', parentId: null, createdAt: created };
const child = { id: 'c1', name: 'Vans', nameAr: 'فانات', slug: 'vans', parentId: 'p1', createdAt: created };

function mk(opts: { fail?: boolean; slugRow?: unknown } = {}) {
  const calls = { forwarded: 0, queries: 0, clients: 0 };
  const deps: Deps = {
    async withDb<T>(fn: (db: Queryable) => Promise<T>) {
      calls.clients++;
      if (opts.fail) throw new Error('hyperdrive limit');
      return fn({
        async query(sql: string) {
          calls.queries++;
          if (sql.includes('WHERE slug')) return { rows: opts.slugRow ? [opts.slugRow as Record<string, unknown>] : [] };
          if (sql.includes('IS NULL ORDER')) return { rows: [parent] };
          return { rows: [child] };
        },
      });
    },
    async forward() {
      calls.forwarded++;
      return new Response('express', { status: 200 });
    },
  };
  return { deps, calls };
}
const get = (p: string, h: Record<string, string> = {}) => new Request('https://x.example' + p, { headers: h });

test('serves categories with Prisma-shaped envelope', async () => {
  const { deps, calls } = mk();
  const res = await handle(get('/api/v1/categories', { origin: 'https://app.example' }), env, deps);
  const body = (await res.json()) as any;
  assert.equal(body.success, true);
  assert.equal(body.message, 'Categories fetched');
  assert.deepEqual(Object.keys(body.data[0]), ['id', 'name', 'nameAr', 'slug', 'parentId', 'createdAt', 'children']);
  assert.equal(body.data[0].children[0].id, 'c1');
  assert.equal(calls.forwarded, 0);
  assert.equal(res.headers.get('access-control-allow-origin'), 'https://app.example');
  assert.match(res.headers.get('cache-control')!, /max-age=300/);
});
test('db failure falls back to express', async () => {
  const { deps, calls } = mk({ fail: true });
  const res = await handle(get('/api/v1/categories'), env, deps);
  assert.equal(await res.text(), 'express');
  assert.equal(calls.forwarded, 1);
});
test('kill switch, auth, query string and unknown routes pass through without touching the db', async () => {
  for (const [e, req] of [
    [{ ...env, HOT_API_ENABLED: 'false' }, get('/api/v1/categories')],
    [env, get('/api/v1/categories', { authorization: 'Bearer x' })],
    [env, get('/api/v1/categories', { cookie: 'refreshToken=abc' })],
    [env, get('/api/v1/categories?x=1')],
    [env, get('/api/v1/ads')],
    [env, new Request('https://x.example/api/v1/categories', { method: 'POST' })],
  ] as const) {
    const { deps, calls } = mk();
    await handle(req, e, deps);
    assert.equal(calls.forwarded, 1);
    assert.equal(calls.clients, 0);
  }
});
test('slug: hit served, miss forwarded for canonical 404', async () => {
  let m = mk({ slugRow: parent });
  const hit = (await (await handle(get('/api/v1/categories/slug/cars'), env, m.deps)).json()) as any;
  assert.equal(hit.message, 'Category fetched');
  m = mk();
  await handle(get('/api/v1/categories/slug/nope'), env, m.deps);
  assert.equal(m.calls.forwarded, 1);
});
test('matchRoute rejects bad paths', () => {
  assert.equal(matchRoute('GET', '/api/v1/categories/slug/%E0%A4%A'), null);
  assert.equal(matchRoute('GET', '/api/v1/categories/abc'), null);
});

const adRow = {
  id: 'a1', title: 't', description: 'd', price: '10.00', images: ['i'], city: 'c', latitude: '31.500000', longitude: null,
  condition: null, isNegotiable: false, status: 'ACTIVE', expiresAt: created, expirationNotifiedAt: null, views: 3,
  viewsAtLastReport: 1, isFeatured: false, isPinned: false, pinnedByAdmin: false, riskScore: 0, flaggedForReview: false,
  createdAt: created, updatedAt: created, userId: 'u1', categoryId: 'p1', sellerProfileId: 'sp1', storeId: null, offlineOperationId: null,
  u_id: 'u1', u_name: 'N', u_city: 'c', u_avatar: null, u_active: true, c_id: 'p1', c_name: 'Cars', c_name_ar: 'سيارات',
  sp_id: 'sp1', sp_verified: true, sp_rating: '4.50', sp_total: 2, sp_suspended: false, sp_owner_active: true,
  s_id: null, s_name: null, s_slug: null, s_logo: null, s_status: null,
};
function mkAd(row: Record<string, unknown> | null) {
  const calls = { forwarded: [] as string[], after: 0 };
  const deps: Deps = {
    async withDb<T>(fn: (db: Queryable) => Promise<T>) {
      return fn({ async query() { return { rows: row ? [row] : [] }; } });
    },
    async forward(r: Request) { calls.forwarded.push(r.method + ' ' + new URL(r.url).pathname); return new Response('express'); },
    afterResponse() { calls.after++; },
  };
  return { deps, calls };
}
const adEnv = { ...env, HOT_API_ROUTES: 'adDetail' };
test('normalizeDecimal matches decimal.js toString', () => {
  assert.equal(normalizeDecimal('10.00'), '10');
  assert.equal(normalizeDecimal('4.50'), '4.5');
  assert.equal(normalizeDecimal('31.500000'), '31.5');
  assert.equal(normalizeDecimal('100'), '100');
  assert.equal(normalizeDecimal(null), null);
});
test('ad detail: served, shaped like Prisma, view beacon posted via forward', async () => {
  const { deps, calls } = mkAd(adRow);
  const res = await handle(get('/api/v1/ads/a1'), adEnv, deps);
  const body = (await res.json()) as any;
  assert.equal(body.message, 'Ad fetched');
  assert.equal(body.data.price, '10');
  assert.equal(body.data.latitude, '31.5');
  assert.equal(body.data.sellerProfile.averageRating, '4.5');
  assert.equal('isActive' in body.data.user, false);
  assert.equal('suspended' in body.data.sellerProfile, false);
  assert.equal(body.data.store, null);
  assert.equal(res.headers.get('cache-control'), 'public, max-age=30, stale-while-revalidate=120');
  assert.equal(calls.after, 1);
});
test('ad detail: every Express error case is forwarded, not served', async () => {
  for (const row of [null, { ...adRow, status: 'DELETED' }, { ...adRow, sp_suspended: true }, { ...adRow, sp_owner_active: false },
    { ...adRow, u_active: false }, { ...adRow, storeId: 's1', s_id: null }, { ...adRow, storeId: 's1', s_id: 's1', s_status: 'BLOCKED' }]) {
    const { deps, calls } = mkAd(row as any);
    await handle(get('/api/v1/ads/a1'), adEnv, deps);
    assert.deepEqual(calls.forwarded, ['GET /api/v1/ads/a1']);
    assert.equal(calls.after, 0);
  }
});
test('ads static routes are not treated as ids', () => {
  assert.equal(matchRoute('GET', '/api/v1/ads/me'), null);
  assert.equal(matchRoute('GET', '/api/v1/ads/search'), null);
  assert.equal(matchRoute('GET', '/api/v1/ads/a1/related'), null);
  assert.deepEqual(matchRoute('GET', '/api/v1/ads/abc123'), { id: 'adDetail', adId: 'abc123' });
});

test('gateway-internal call: served normally, and never forwarded back when not served', async () => {
  const a = mk();
  const ok = await handle(get('/api/v1/categories', { 'x-gateway-internal': '1' }), env, a.deps);
  assert.equal(ok.status, 200);
  assert.equal(a.calls.forwarded, 0);
  const b = mk({ fail: true });
  const declined = await handle(get('/api/v1/categories', { 'x-gateway-internal': '1' }), env, b.deps);
  assert.equal(declined.status, 503);
  assert.equal(declined.headers.get('x-hot-api-declined'), '1');
  assert.equal(b.calls.forwarded, 0);
  const c = mk();
  const off = await handle(get('/api/v1/categories', { 'x-gateway-internal': '1' }), { ...env, HOT_API_ENABLED: 'false' }, c.deps);
  assert.equal(off.status, 503);
  assert.equal(c.calls.forwarded, 0);
  const d = mk();
  const other = await handle(get('/api/v1/ads?page=1', { 'x-gateway-internal': '1' }), env, d.deps);
  assert.equal(other.status, 503);
  assert.equal(d.calls.forwarded, 0);
});
