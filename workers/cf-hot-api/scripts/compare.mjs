#!/usr/bin/env node
// Compares cf-hot-api responses with the Express gateway, GET only.
// Usage: node scripts/compare.mjs [maxAds=40]
// Env: HOT_URL, GATEWAY_URL (defaults to the production workers.dev hosts).
const HOT = process.env.HOT_URL ?? 'https://marketplat-hot-api.esamnajjar6.workers.dev';
const GW = process.env.GATEWAY_URL ?? 'https://marketplat-api.esamnajjar6.workers.dev';
const max = Number(process.argv[2] ?? 40);
// views changes between requests (buffered counter), so it is compared with a tolerance below.
const IGNORE_TOP = new Set(['views']);

function diff(a, b, path = '') {
  if (typeof a !== typeof b) return [`${path}: type ${typeof a} vs ${typeof b}`];
  if (a === null || b === null || typeof a !== 'object') return a === b ? [] : [`${path}: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`];
  if (Array.isArray(a) !== Array.isArray(b)) return [`${path}: array vs object`];
  const out = [];
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    if (path === 'data' && IGNORE_TOP.has(k)) continue;
    if (!(k in a)) out.push(`${path}.${k}: missing in hot`);
    else if (!(k in b)) out.push(`${path}.${k}: missing in gateway`);
    else out.push(...diff(a[k], b[k], path ? `${path}.${k}` : k));
  }
  if (!Array.isArray(a) && JSON.stringify(Object.keys(a)) !== JSON.stringify(Object.keys(b))) out.push(`${path}: key order differs`);
  return out;
}

async function get(base, path) {
  const r = await fetch(base + path);
  let body = null;
  try { body = await r.json(); } catch {}
  if (body && typeof body === 'object') delete body.requestId; // unique per request
  return { status: r.status, hotHeader: r.headers.get('x-hot-api'), cc: r.headers.get('cache-control'), body };
}

const results = { checked: 0, served: 0, fallback: 0, mismatches: [] };
async function check(path, expectServed) {
  const [h, g] = await Promise.all([get(HOT, path), get(GW, path)]);
  results.checked++;
  if (h.hotHeader) results.served++; else results.fallback++;
  if (expectServed && !h.hotHeader) results.mismatches.push(`${path}: expected hot path but got fallback`);
  if (h.status !== g.status) results.mismatches.push(`${path}: status ${h.status} vs ${g.status}`);
  else {
    const d = diff(h.body, g.body);
    if (d.length) results.mismatches.push(`${path}: ${d.slice(0, 5).join('; ')}`);
    if (h.body?.data?.views !== undefined && Math.abs(h.body.data.views - g.body.data.views) > 5) results.mismatches.push(`${path}: views ${h.body.data.views} vs ${g.body.data.views}`);
  }
}

await check('/api/v1/categories', true);
const cats = (await get(GW, '/api/v1/categories')).body?.data ?? [];
for (const c of cats.slice(0, 5)) await check(`/api/v1/categories/slug/${encodeURIComponent(c.slug)}`, true);
await check('/api/v1/categories/slug/does-not-exist', false);

const ids = [];
for (let page = 1; ids.length < max && page <= 5; page++) {
  const list = (await get(GW, `/api/v1/ads?limit=20&page=${page}`)).body?.data ?? [];
  if (!list.length) break;
  ids.push(...list.map(a => a.id));
}
for (const id of ids.slice(0, max)) await check(`/api/v1/ads/${id}`, true);
await check('/api/v1/ads/does-not-exist', false);

console.log(JSON.stringify({ ads: Math.min(ids.length, max), ...results, mismatches: results.mismatches.length }, null, 2));
for (const m of results.mismatches) console.log('MISMATCH', m);
process.exit(results.mismatches.length ? 1 : 0);
