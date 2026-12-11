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

import { performance } from 'node:perf_hooks';
const never = () => new Promise(() => {});
const servers = ['east', 'west'].map(id => ({ id, url: `https://${id}.example.com`, enabled: true, weight: 100 }));
const backend = { strategy: 'weighted-random', servers };
const registry = (version, targets = servers) => ({ version, backend: { ...backend, servers: targets } });
const fixture = (overrides = {}, failEast = false) => {
  const calls = [], waits = [];
  const clock = { now: Date.now() };
  let nextRandom = 0;
  const math = Object.create(Math);
  math.random = () => [0.27, 0.86, 0.86, 0.27][nextRandom++ % 4];
  class Clock extends Date { static now() { return clock.now; } }
  const context = { URL, Request, Response, Headers, Math: math, Date: Clock, setTimeout, clearTimeout, AbortSignal, TextEncoder, TextDecoder, crypto, btoa, Uint8Array, ArrayBuffer,
    console: { log() {}, error() {} },
    fetch: async url => {
      const host = new URL(url).hostname; calls.push(host);
      return Response.json({ ok: true }, { status: failEast && host === 'east.example.com' ? 503 : 200 });
    },
  };
  vm.runInNewContext(`${source}\nglobalThis.__i = {fetchBackend, loadGatewayRegistry, publicReadRouting};`, context);
  const env = { RENDER_ORIGIN:'https://primary.example.com', GATEWAY_NONBLOCKING_PUBLIC_READS:'true', GATEWAY_PUBLIC_BOOTSTRAP_POOL:JSON.stringify(backend), ...overrides };
  const ctx = { waitUntil: p => waits.push(p) };
  const run = async (fast = true, method = 'GET') => {
    const t = performance.now();
    const r = await context.__i.fetchBackend('/api/v1/categories', {method}, env, method === 'GET', ctx, 'backend', null, undefined, fast);
    return { r, ms: Math.round(performance.now()-t) };
  };
  return { run, env, clock, calls, waits, ctx, ...context.__i };
};
const before = fixture({REFERENCE_KV:{ get:never }});
const baseline = await before.run(false);
assert.equal(baseline.r.serverId, 'render-primary');
assert.ok(baseline.ms >= 2800);
const doHung = {idFromName: n=>n,get:()=>({fetch:never})};
const after = fixture({REFERENCE_KV:{get:never}, GATEWAY_HEALTH:doHung});
const first = await after.run();
assert.ok(first.ms < 500, `public read awaited control plane (${first.ms}ms)`);
assert.ok(['east','west'].includes(first.r.serverId));
assert.equal(first.r.res.status, 200);
const initialWaits = after.waits.length;
const used = new Set([first.r.serverId]);
for(let i=0;i<24;i+=1)used.add((await after.run()).r.serverId);
assert.equal(after.waits.length,initialWaits,'one refresh of each kind in flight');
assert.deepEqual([...used].sort(), ['east','west']);
await Promise.all(after.waits);
console.log(`mock stalled registry: ${baseline.ms}ms before, ${first.ms}ms after`);

// A stalled replica cannot discard a good peer on the background refresh.
const dbHung = {prepare(){return {run:never}}};
const oneGood = fixture({REFERENCE_KV:{get:async()=>registry(7)}, DB:dbHung});
await oneGood.run(); await Promise.all(oneGood.waits);
assert.equal(oneGood.publicReadRouting(oneGood.env,oneGood.ctx).registry.version,7);

// Newer registry wins; a late older refresh doesn't overwrite it or renew it.
let version=9; let targets=servers;
const stable = fixture({REFERENCE_KV:{get:async()=>registry(version,targets)}});
await stable.run(); await Promise.all(stable.waits);
version=8; stable.clock.now += 301000;
let known = stable.publicReadRouting(stable.env,stable.ctx);
assert.equal(known.registry.version,9);
await Promise.all(stable.waits);
assert.equal(stable.publicReadRouting(stable.env,stable.ctx).registry.version,9);
await Promise.all(stable.waits);
stable.clock.now += 2100;
version=10; targets=[{...servers[0],enabled:false},servers[1]];
await Promise.all((stable.publicReadRouting(stable.env,stable.ctx),stable.waits));
known=stable.publicReadRouting(stable.env,stable.ctx);
assert.equal(known.registry.version,10);
assert.equal((await stable.run()).r.serverId,'west');
stable.clock.now += 331000;
assert.equal(stable.publicReadRouting(stable.env,stable.ctx),null,'cold pool must not resurrect a known disabled origin');

const invalid = fixture({GATEWAY_PUBLIC_BOOTSTRAP_POOL:JSON.stringify({...backend,servers:[servers[0]]}),REFERENCE_KV:{get:async()=>registry(3)}});
assert.equal((await invalid.run()).r.mode,'pool','incomplete cold bootstrap uses existing registry behavior');
const strict = fixture({REFERENCE_KV:{get:async()=>registry(4,[servers[1]])}});
assert.equal((await strict.run(true,'POST')).r.serverId,'west','mutations use existing registry and never use the bootstrap arm');
const retry = fixture({}, true);
const retryResult=await retry.run();
assert.equal(retryResult.r.serverId,'west');
assert.equal(retryResult.r.res.status,200);
// Wait for all locally queued work before the test process exits.
await Promise.all([...invalid.waits,...strict.waits,...retry.waits]);
console.log('nonblocking public routing tests passed');
