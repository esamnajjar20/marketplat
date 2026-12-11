// @ts-nocheck
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

// Same vm harness as upstream-deadline.test.mts.
const generatedPolicy = fs.readFileSync(new URL('./dist/src/cachePolicy.generated.js', import.meta.url), 'utf8').replace(/^export /gm, '');
const source = fs.readFileSync(new URL('./dist/worker.js', import.meta.url), 'utf8')
  .replace(/^import \{ GENERATED_CACHE_POLICY \} from '[^']+';\r?\n/m, () => `${generatedPolicy}\n`)
  .replace('export class GatewayHealthCoordinator', 'class GatewayHealthCoordinator')
  .replace('export function summarizeGatewayHealthHistory', 'function summarizeGatewayHealthHistory')
  .replace('export default {', 'globalThis.__worker = {');

const renderCalls = [];
const context = {
  URL, Request, Response, Headers, Map, Set, Date, Math, String, Number, JSON, Promise, RegExp, Object, Array, AbortSignal, TextEncoder, TextDecoder, setTimeout, clearTimeout,
  encodeURIComponent, decodeURIComponent, crypto, btoa, Uint8Array, ArrayBuffer,
  console: { log() {}, error() {} },
  fetch: async (url, init) => {
    renderCalls.push(`${init?.method ?? 'GET'} ${new URL(String(url)).pathname}`);
    return new Response('{"from":"render"}', { status: 200, headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=300, stale-while-revalidate=600' } });
  },
};
vm.runInNewContext(`${source}\nglobalThis.__i = { originLoad, canonicalize };`, context);
const { originLoad, canonicalize } = context.__i;

const cache = { match: async () => undefined, put: async () => undefined };
function run(path, { env = {}, headers = {} } = {}) {
  const waits = [];
  const ctx = { waitUntil: (p) => waits.push(p) };
  const url = new URL(`https://gw.example${path}`);
  const canon = canonicalize(url);
  const request = new Request(url, { headers });
  renderCalls.length = 0;
  const args = { canon, request, cache, cacheKey: new Request(url), ctx, env, renderOrigin: 'https://render.example' };
  return originLoad(args).then(async (desc) => { await Promise.all(waits); return desc; });
}
const hotOk = (calls) => ({ fetch: async (req) => { calls.push(req.url + ' ' + req.headers.get('x-gateway-internal')); return new Response('{"success":true,"from":"hot"}', { status: 200, headers: { 'x-hot-api': 'hyperdrive', 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=30' } }); } });
const text = async (desc) => new TextDecoder().decode(desc.body);

/* flag off (default): the binding is never touched */
{
  const calls = [];
  const desc = await run('/api/v1/categories', { env: { HOT_API: hotOk(calls) } });
  assert.equal(calls.length, 0);
  assert.deepEqual(renderCalls, ['GET /api/v1/categories']);
  assert.equal(await text(desc), '{"from":"render"}');
}
/* flag on, binding missing: same as off */
{
  await run('/api/v1/categories', { env: { HOT_API_ENABLED: 'true' } });
  assert.deepEqual(renderCalls, ['GET /api/v1/categories']);
}
/* flag on, categories served by hot, Render untouched, gateway cache policy intact */
{
  const calls = [];
  const desc = await run('/api/v1/categories', { env: { HOT_API_ENABLED: 'true', HOT_API: hotOk(calls) } });
  assert.deepEqual(calls, ['https://hot-api.internal/api/v1/categories 1']);
  assert.deepEqual(renderCalls, []);
  assert.equal(await text(desc), '{"success":true,"from":"hot"}');
  assert.equal(desc.status, 200);
  assert.equal(desc.cacheable, true);
  assert.match(desc.headers.get('cache-control'), /s-maxage=300/);
  assert.equal(desc.headers.get('x-proxy-cache'), 'MISS');
  assert.match(desc.etag, /^W\/"/);
}
/* ad detail: served by hot with s-maxage=3600 and the view beacon goes to Render as POST */
{
  const calls = [];
  const desc = await run('/api/v1/ads/abc123', { env: { HOT_API_ENABLED: 'true', HOT_API: hotOk(calls) } });
  assert.equal(calls.length, 1);
  assert.deepEqual(renderCalls, ['POST /api/v1/ads/abc123/view']);
  assert.match(desc.headers.get('cache-control'), /s-maxage=3600/);
}
/* declined (503), error, or wrong marker: fall back to Render */
for (const hot of [
  { fetch: async () => new Response(null, { status: 503, headers: { 'x-hot-api-declined': '1' } }) },
  { fetch: async () => { throw new Error('boom'); } },
  { fetch: async () => new Response('{}', { status: 200 }) },
  { fetch: async () => new Response('{}', { status: 404, headers: { 'x-hot-api': 'hyperdrive' } }) },
]) {
  const desc = await run('/api/v1/ads/abc123', { env: { HOT_API_ENABLED: 'true', HOT_API: hot } });
  assert.deepEqual(renderCalls, ['GET /api/v1/ads/abc123']);
  assert.equal(await text(desc), '{"from":"render"}');
}
/* hung hot API: falls back within the 2.5s budget */
{
  const t0 = Date.now();
  await run('/api/v1/categories', { env: { HOT_API_ENABLED: 'true', HOT_API: { fetch: () => new Promise(() => {}) } } });
  const ms = Date.now() - t0;
  assert.deepEqual(renderCalls, ['GET /api/v1/categories']);
  assert.ok(ms >= 2400 && ms < 4000, `fallback after ${ms}ms`);
}
/* successful headers with a stalled body are bounded by the same deadline */
{
  const t0 = Date.now();
  const stream = new ReadableStream({ start() {} });
  const desc = await run('/api/v1/ads/abc123', { env: { HOT_API_ENABLED: 'true', HOT_API: {
    fetch: async () => new Response(stream, {headers:{'x-hot-api':'hyperdrive'}}),
  } } });
  assert.deepEqual(renderCalls, ['GET /api/v1/ads/abc123'], 'no extra view beacon from a timed-out Hot response');
  assert.equal(await text(desc), '{"from":"render"}');
  assert.ok(Date.now() - t0 < 4000);
}
/* never used for authenticated requests, query strings, or other routes */
{
  const calls = [];
  const env = { HOT_API_ENABLED: 'true', HOT_API: hotOk(calls) };
  await run('/api/v1/categories', { env, headers: { cookie: 'refreshToken=x' } });
  await run('/api/v1/categories', { env, headers: { authorization: 'Bearer x' } });
  await run('/api/v1/ads/abc123?x=1', { env });
  await run('/api/v1/ads/search', { env });
  await run('/api/v1/ads/me', { env });
  await run('/api/v1/ads', { env });
  await run('/api/v1/categories/slug/cars/extra', { env });
  assert.equal(calls.length, 0);
}
console.log('hot-api-origin tests passed');
