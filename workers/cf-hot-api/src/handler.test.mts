import test from 'node:test';
import assert from 'node:assert/strict';
import { handle, matchRoute, type Deps, type Queryable } from './handler.ts';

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
