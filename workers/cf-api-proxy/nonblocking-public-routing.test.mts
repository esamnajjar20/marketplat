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
const fixture = (overrides = {}, onFetch = () => 200) => {
  const calls = [], waits = [];
  const clock = { now: Date.now() };
  let nextRandom = 0;
  const math = Object.create(Math);
  math.random = () => [0.86, 0.27, 0.27, 0.86][nextRandom++ % 4];
  class Clock extends Date { static now() { return clock.now; } }
  const context = { URL, Request, Response, Headers, Math: math, Date: Clock, setTimeout, clearTimeout, AbortSignal, TextEncoder, TextDecoder, crypto, btoa, Uint8Array, ArrayBuffer,
    console: { log() {}, error() {} },
    fetch: async url => {
      const host = new URL(url).hostname; calls.push(host);
      return Response.json({ ok: true }, { status: await onFetch(host, clock) });
    },
  };
  vm.runInNewContext(`${source}\nglobalThis.__i = {GatewayHealthCoordinator, fetchBackend, loadGatewayRegistry, publicReadRouting, invalidatePublicRegistry, validateGatewayRegistry, originLoad, canonicalize, buildStored};`, context);
  const env = { RENDER_ORIGIN:'https://primary.example.com', GATEWAY_NONBLOCKING_PUBLIC_READS:'true', ...overrides };
  const ctx = { waitUntil: p => waits.push(p) };
  const run = async (fast = true, method = 'GET') => {
    const t = performance.now();
    const r = await context.__i.fetchBackend('/api/v1/categories', {method}, env, method === 'GET', ctx, 'backend', null, undefined, fast);
    return { r, ms: Math.round(performance.now()-t) };
  };
  return { run, env, clock, calls, waits, ctx, worker:context.__worker, ...context.__i };
};

const disableEast = [{...servers[0], enabled:false}, servers[1]];
const coordinator = read => ({idFromName:n=>n,get:()=>({fetch: async url => {
  const parsed = new URL(url);
  return parsed.hostname === 'gateway-registry.internal' ? read() : Response.json({states:{}});
}})});
const reply = (version, targets) => Response.json({registry:registry(version, targets)});

const baseline = await fixture({REFERENCE_KV:{get:never}}).run(false);
assert.equal(baseline.r.serverId, 'render-primary');
assert.ok(baseline.ms >= 2800);

let replicaReads = 0;
const hung = fixture({GATEWAY_HEALTH:coordinator(never),
  REFERENCE_KV:{get:async()=>{replicaReads++;return registry(20);}},
  GATEWAY_PUBLIC_BOOTSTRAP_POOL:JSON.stringify(backend)});
const coldFailures = await Promise.all([hung.run(),hung.run(),hung.run()]);
for (const cold of coldFailures) {
  assert.ok(cold.ms < 850, `cold safety deadline exceeded (${cold.ms}ms)`);
  assert.equal(cold.r.res.status,503);
  assert.equal((await cold.r.res.json()).code,'GATEWAY_REGISTRY_UNAVAILABLE');
  assert.equal(cold.r.attempts,0);
}
assert.equal(replicaReads,0);
assert.deepEqual(hung.calls,[]);
assert.equal((await fixture().run()).r.res.status,503,'missing coordinator fails closed');
assert.equal((await fixture({GATEWAY_HEALTH:coordinator(()=>Response.json({registry:null}))}).run()).r.res.status,503,'empty coordinator does not seed from a replica');

let v=9, targets=servers, readCount=0, release, stall=false;
const pool=fixture({GATEWAY_HEALTH:coordinator(()=>{
  readCount++;
  return stall ? new Promise(resolve=>{release=resolve;}) : reply(v,targets);
}),REFERENCE_KV:{get:async()=>{replicaReads++;return registry(9);}}});
const cold = await pool.run();
const used = new Set([cold.r.serverId]);
for (let i=0;i<12;i++) used.add((await pool.run()).r.serverId);
assert.deepEqual([...used].sort(),['east','west']);
assert.equal(readCount,1);

pool.clock.now += 10_001; stall=true;
const warm = await pool.run();
assert.ok(warm.ms < 150,`warm routing awaited authority (${warm.ms}ms)`);
for (let i=0;i<6;i++) assert.equal((await pool.run()).r.res.status,200);
assert.equal(readCount,2,'background refresh is single-flight');
await Promise.all(pool.waits);
release(reply(10,disableEast));
await Promise.resolve();
assert.deepEqual([...new Set(pool.calls)].sort(),['east.example.com','west.example.com']);

// A timed-out response cannot publish after its deadline. Equal-version replica
// data cannot renew the original lease, and a stale authority result is rejected.
pool.clock.now += 5_000; stall=false; v=8;
assert.equal((await pool.run()).r.res.status,503,'authority rollback cannot renew lease');
assert.equal(replicaReads,0);
pool.clock.now += 2_001; v=9; targets=disableEast;
assert.equal((await pool.run()).r.res.status,503,'conflicting authoritative payload with equal version cannot renew lease');
pool.clock.now += 2_001; v=10;
assert.equal((await pool.run()).r.serverId,'west');
for (let i=0;i<8;i++) assert.equal((await pool.run()).r.serverId,'west');

// A cold isolate consults the current authoritative registry and does not
// resurrect an origin present in a stale (even equal-version) replica.
const disabledCold=fixture({GATEWAY_HEALTH:coordinator(()=>reply(10,disableEast)),
  REFERENCE_KV:{get:async()=>registry(10)}});
for (let i=0;i<8;i++) assert.equal((await disabledCold.run()).r.serverId,'west');

// An admin save in this isolate fences a concurrent refresh and invalidates
// the current lease immediately, without waiting for replica writes.
let finishOld;
let reads=0;
const admin=fixture({GATEWAY_HEALTH:coordinator(()=>{
  reads++;
  if (reads===2) return new Promise(resolve=>{finishOld=resolve;});
  return reads===1 ? reply(9,servers) : reply(10,disableEast);
})});
await admin.run();
admin.clock.now+=10_001;
await admin.run();
admin.invalidatePublicRegistry(admin.env,admin.validateGatewayRegistry(registry(10,disableEast),admin.env));
finishOld(reply(9,servers));
assert.equal((await admin.run()).r.serverId,'west');

const strict = fixture({REFERENCE_KV:{get:async()=>registry(4,[servers[1]])}});
assert.equal((await strict.run(true,'POST')).r.serverId,'west','mutations stay on the existing path');
const flagOff=fixture({GATEWAY_NONBLOCKING_PUBLIC_READS:'false',REFERENCE_KV:{get:async()=>registry(4,[servers[1]])}});
assert.equal((await flagOff.run()).r.serverId,'west','default rollback preserves existing path');
const failover=fixture({GATEWAY_HEALTH:coordinator(()=>reply(11,servers))},host=>host==='east.example.com'?503:200);
assert.equal((await failover.run()).r.serverId,'west');
assert.deepEqual(failover.calls, ['east.example.com','west.example.com']);
// Check the real origin-load wrapper: preserve stale-on-error and never cache
// the safety response, preserve Hot API priority, and leave cookie reads strict.
const down = fixture();
const url = new URL('https://gateway.example.com/api/v1/categories');
const origin = (f, cache, headers = {}) => f.originLoad({
  canon:f.canonicalize(url), request:new Request(url,{headers}), cache,
  cacheKey:new Request(url), ctx:f.ctx, env:f.env, renderOrigin:f.env.RENDER_ORIGIN,
});
const missing = await origin(down, {match:async()=>undefined});
assert.equal(missing.status,503);
assert.equal(missing.headers.get('x-mp-route-attempts'),'0');
assert.equal(missing.headers.get('x-mp-route-mode'),'registry-unavailable');
assert.match(missing.headers.get('cache-control'),/no-store/);
assert.equal(missing.cacheable,false);
const cached = await origin(down, {match:async()=>down.buildStored('{"cached":true}',{
  ttl:1,swr:1,storedAt:down.clock.now-3_000,clientCc:'public, max-age=1',
})});
assert.equal(cached.status,200);
assert.equal(cached.headers.get('x-proxy-cache'),'STALE-ERROR');
assert.deepEqual(down.calls,[]);
const hotFirst=fixture({HOT_API_ENABLED:'true',HOT_API:{fetch:async()=>Response.json({ok:true},{headers:{'x-hot-api':'hyperdrive'}})}});
assert.equal((await origin(hotFirst,{})).headers.get('x-mp-backend-id'),'hot-api');
assert.deepEqual(hotFirst.calls,[]);
const cookieRead=fixture({REFERENCE_KV:{get:async()=>registry(4,[servers[1]])}});
assert.equal((await origin(cookieRead,{}, {cookie:'session=test'})).headers.get('x-mp-backend-id'),'west');

const expiry=fixture({GATEWAY_HEALTH:coordinator(()=>reply(11,servers))},(host, clock)=>{
  clock.now+=15_001;
  return host==='east.example.com'?503:200;
});
const expired = await expiry.run();
assert.equal(expired.r.res.status,503);
assert.equal(expired.r.attempts,1);
assert.deepEqual(expiry.calls,['east.example.com'],'expired lease cannot begin another upstream attempt');

// Diagnostic: no auth, no call; authenticated GET, only one direct registry read.
const rpc=[];
let diagnosticsReply=()=>reply(16,disableEast);
const diagnostics=fixture({GATEWAY_ADMIN_TOKEN:'test-admin',GATEWAY_HEALTH:{idFromName:n=>n,get:name=>({fetch:async (url,init)=>{
  rpc.push([name,new URL(url).pathname,init.method]);return diagnosticsReply();
}})},REFERENCE_KV:{get:async()=>{throw new Error('unexpected replica read');}}});
const diagnosticRequest=(method='GET', token='test-admin') => diagnostics.worker.fetch(new Request(
  'https://gateway.example.com/__gateway/registry/authority',{method,headers:{'x-gateway-admin-token':token}}),diagnostics.env,diagnostics.ctx);
assert.equal((await diagnosticRequest('GET','invalid')).status,403);
assert.equal((await diagnosticRequest('POST')).status,405);
assert.equal(rpc.length,0);
const info=await diagnosticRequest();
assert.equal(info.status,200);
assert.match(info.headers.get('cache-control'),/no-store/);
const result=await info.json();
assert.deepEqual(Object.keys(result).sort(),['budgetMs','elapsedMs','ok','source','status','version']);
assert.equal(result.source,'durable-object'); assert.equal(result.version,16);
assert.equal(result.budgetMs,450); assert.ok(result.elapsedMs<=450);
assert.deepEqual(rpc,[['gateway-registry-v1','/registry','GET']]);
diagnosticsReply=()=>Response.json({registry:null});
const empty=await diagnosticRequest(); assert.equal(empty.status,503); assert.equal((await empty.json()).status,'empty');
diagnosticsReply=()=>Response.json({registry:{version:0}});
const invalidBody=await diagnosticRequest(); assert.equal(invalidBody.status,503); assert.equal((await invalidBody.json()).status,'invalid');
diagnosticsReply=never;
const timeout=await diagnosticRequest(); assert.equal(timeout.status,503); assert.equal((await timeout.json()).status,'timeout');
assert.deepEqual(rpc,Array(4).fill(['gateway-registry-v1','/registry','GET']),'no diagnostics ever seed or touch health');
assert.deepEqual(diagnostics.calls,[]);

// Stage diagnostic: correlated tagged reads, capped samples, longer admin-only
// budget, no seeds. The public 450 ms authority check above is untouched.
const stageRpc=[];
let stageReply;
let storageReads=0;
let dispatchDelay=0;
const stages=fixture({GATEWAY_ADMIN_TOKEN:'test-admin',GATEWAY_HEALTH:{idFromName:n=>n,get:name=>({fetch:async (url,init)=>{
  stageRpc.push([name,new URL(url).pathname,init.method,(init.headers||{})['x-gateway-diag-id']??null]);return stageReply(url,init);
}})},REFERENCE_KV:{get:async()=>{throw new Error('unexpected replica read');}}});
const object = new stages.GatewayHealthCoordinator({storage:{get:async()=>{
  storageReads++; stages.clock.now+=3; return registry(16,disableEast);
}}});
const actualObjectReply = (url, init) => {
  stages.clock.now+=dispatchDelay;
  return object.fetch(new Request(url, init));
};
stageReply=actualObjectReply;
const stageRequest=(query='',token='test-admin') => stages.worker.fetch(new Request(
  `https://gateway.example.com/__gateway/registry/authority/stages${query}`,{method:'GET',headers:{'x-gateway-admin-token':token}}),stages.env,stages.ctx);
const stagePost=() => stages.worker.fetch(new Request(
  'https://gateway.example.com/__gateway/registry/authority/stages',{method:'POST',headers:{'x-gateway-admin-token':'test-admin'}}),stages.env,stages.ctx);
assert.equal((await stageRequest('','invalid')).status,403);
assert.equal((await stagePost()).status,405);
assert.equal(stageRpc.length,0);
const deep=await stageRequest();
assert.equal(deep.status,200);
assert.match(deep.headers.get('cache-control'),/no-store/);
const deepBody=await deep.json();
assert.deepEqual(Object.keys(deepBody).sort(),['budgetMs','ok','publicBudgetMs','samples','status','version']);
assert.equal(deepBody.ok,true); assert.equal(deepBody.status,'ok'); assert.equal(deepBody.version,16);
assert.equal(deepBody.budgetMs,2500,'admin diagnostic budget is extended');
assert.equal(deepBody.publicBudgetMs,450,'public routing budget unchanged');
assert.equal(deepBody.samples.length,1);
const s0=deepBody.samples[0];
assert.deepEqual(Object.keys(s0).sort(),['diagId','dispatchMs','elapsedMs','status','storageMs','version']);
assert.equal(s0.status,'ok'); assert.equal(s0.version,16); assert.equal(s0.storageMs,3);
assert.equal(typeof s0.dispatchMs,'number'); assert.equal(typeof s0.elapsedMs,'number');
assert.equal(typeof s0.diagId,'string'); assert.ok(s0.diagId.length>0);
assert.equal(stageRpc[0][3],s0.diagId,'coordinator saw the same correlation id the diagnostic reported');
const capped=await stageRequest('?samples=9');
assert.equal((await capped.json()).samples.length,3,'samples capped');
const one=await stageRequest('?samples=0');
assert.equal((await one.json()).samples.length,1,'invalid samples falls back to one');
assert.equal(storageReads,5);
dispatchDelay=600;
const late=await stageRequest();
assert.equal(late.status,200);
const lateBody=await late.json();
assert.ok(lateBody.samples[0].elapsedMs > lateBody.publicBudgetMs);
assert.equal(lateBody.samples[0].status,'ok');
assert.equal(lateBody.samples[0].dispatchMs,603);
assert.equal(lateBody.samples[0].storageMs,3);
dispatchDelay=2600;
const expiredReply=await stageRequest();
assert.equal(expiredReply.status,503);
assert.equal((await expiredReply.json()).samples[0].storageMs,null);
stageReply=()=>Response.json({registry:registry(16)},{headers:{'x-registry-storage-ms':'3'}});
assert.equal((await (await stageRequest()).json()).samples[0].storageMs,null,'uncorrelated timing is not trusted');
stageReply=never;
const deepTimeout=await stageRequest();
assert.equal(deepTimeout.status,503);
const deepTimeoutBody=await deepTimeout.json();
assert.equal(deepTimeoutBody.status,'timeout');
assert.equal(deepTimeoutBody.samples[0].dispatchMs,null,'a hung dispatch reports no stage timings');
assert.equal(deepTimeoutBody.samples[0].storageMs,null);
assert.ok(stageRpc.every(([,path,method])=>path==='/registry'&&method==='GET'),'stage diagnostic never seeds or writes');
assert.deepEqual(stages.calls,[]);

await Promise.all([hung,pool,admin,disabledCold,strict,flagOff,failover,expiry,down,hotFirst,cookieRead].flatMap(f=>f.waits));
console.log(`mock routing: ${baseline.ms}ms old hung-registry fallback, ${cold.ms}ms healthy authority cold start, ${warm.ms}ms warm with hung refresh, ${coldFailures[0].ms}ms cold authority timeout (503, no origin called)`);
console.log('nonblocking public routing tests passed');
