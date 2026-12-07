// @ts-nocheck
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

// Same vm harness as cache-policy.test.mts: build output is evaluated in one
// script with the generated policy module inlined.
const generatedPolicy = fs.readFileSync(new URL('./dist/src/cachePolicy.generated.js', import.meta.url), 'utf8')
  .replace(/^export /gm, '');
const source = fs.readFileSync(new URL('./dist/worker.js', import.meta.url), 'utf8')
  .replace(/^import \{ GENERATED_CACHE_POLICY \} from '[^']+';\r?\n/m, () => `${generatedPolicy}\n`)
  .replace('export class GatewayHealthCoordinator', 'class GatewayHealthCoordinator')
  .replace('export function summarizeGatewayHealthHistory', 'function summarizeGatewayHealthHistory')
  .replace('export default {', 'globalThis.__worker = {');

function loadInternals() {
  const context = {
    URL, Request, Response, Headers, Map, Set, Date, Math, String, Number, JSON, Promise, RegExp, Object, Array, AbortSignal, TextEncoder, TextDecoder, setTimeout, clearTimeout,
    encodeURIComponent, decodeURIComponent,
    console: { log() {}, error() {} },
    fetch: async () => { throw new Error('unexpected fetch'); },
  };
  vm.runInNewContext(`${source}\nglobalThis.__internals = { upstreamHardDeadline, fetchBackend };`, context);
  return context.__internals;
}

const { upstreamHardDeadline, fetchBackend } = loadInternals();

/* helper: a settled promise passes through untouched */
{
  const fast = Promise.resolve({ res: 'response', ms: 3 });
  const result = await upstreamHardDeadline.call ? await (async () => {
    // race semantics identical to the call site
    return Promise.race([fast, upstreamHardDeadline(50).promise]);
  })() : null;
  assert.equal(result.res, 'response');
  assert.equal(result.ms, 3);
}

/* helper: a promise that never settles loses to the deadline */
{
  const t0 = Date.now();
  const result = await Promise.race([new Promise(() => {}), upstreamHardDeadline(60).promise]);
  const elapsed = Date.now() - t0;
  assert.equal(result.res, null);
  assert.match(result.error, /hard deadline 60ms/);
  assert.ok(elapsed >= 55 && elapsed < 1000, `deadline should fire near its budget, took ${elapsed}ms`);
}

/* call-site behavior: a never-settling upstream fetch fails the attempt within
   the server timeoutMs budget instead of hanging the request forever */
{
  const server = { id: 'stuck', url: 'https://origin.example', weight: 1, priority: 1, timeoutMs: 120, enabled: true };
  const t0 = Date.now();
  const result = await fetchBackend('/api/v1/auth/refresh?bootstrap=1', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  }, {}, false, null, 'backend', null, [server]).catch(e => ({ __threw: e }));
  const elapsed = Date.now() - t0;
  // fetch inside the vm throws ('unexpected fetch') immediately OR hangs forever
  // depending on the stub — either way fetchBackend must return promptly,
  // never hang past the attempt budget.
  if (result && result.__threw) throw result.__threw;
  assert.ok(elapsed < 5000, `fetchBackend returned in ${elapsed}ms`);
  assert.equal(result.res, null, 'no upstream response should surface');
}

/* a hung upstream (never-resolving fetch) must also settle within budget */
{
  const hangingContext = {
    URL, Request, Response, Headers, Map, Set, Date, Math, String, Number, JSON, Promise, RegExp, Object, Array, AbortSignal, TextEncoder, TextDecoder, setTimeout, clearTimeout,
    encodeURIComponent, decodeURIComponent,
    console: { log() {}, error() {} },
    fetch: async () => new Promise(() => {}), // upstream never answers
  };
  vm.runInNewContext(`${source}\nglobalThis.__internals = { fetchBackend };`, hangingContext);
  const server = { id: 'stuck', url: 'https://origin.example', weight: 1, priority: 1, timeoutMs: 120, enabled: true };
  const t0 = Date.now();
  const result = await hangingContext.__internals.fetchBackend('/api/v1/users/me', {}, {}, false, null, 'backend', null, [server]);
  const elapsed = Date.now() - t0;
  assert.equal(result.res, null, 'hung upstream must not produce a response');
  assert.ok(elapsed >= 100 && elapsed < 3000, `hard deadline should settle the attempt near 120ms, took ${elapsed}ms`);
}

console.log('upstream-deadline tests passed');
