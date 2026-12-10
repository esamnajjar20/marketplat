import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import ts from 'typescript';

const operationId = 'foreground-reconnect-test';
const token = (version: string) =>
  `e30.${Buffer.from(JSON.stringify({ userId: 'preview-owner' })).toString('base64url')}.${version}`;

test('a visible signed-in tab completes a queued write exactly once on reconnect', async ({ page, context }) => {
  // Serve the actual worker and page bridge on a loopback origin. Only the
  // application auth store and API are fixtures; no real backend is contacted.
  const publicDir = resolve('public');
  const bridge = ts.transpileModule(await readFile(resolve('lib/swTokenSync.ts'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const files = new Map<string, string>(await Promise.all(['sw.js', 'cache-policy.js', 'cache-contract.js'].map(async (file) =>
    [`/${file}`, await readFile(resolve(publicDir, file), 'utf8')] as const,
  )));
  const sent: Array<{ id?: string; authorization?: string; csrf?: string }> = [];
  let refreshes = 0;
  const server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;
    if (path === '/api/v1/auth/refresh' && req.method === 'POST') {
      refreshes += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: { tokens: { accessToken: token('fresh') }, csrfToken: 'fresh-csrf' } }));
    } else if (path === '/api/v1/ads' && req.method === 'POST') {
      sent.push({
        id: String(req.headers['x-offline-op-id'] ?? ''),
        authorization: req.headers.authorization,
        csrf: String(req.headers['x-csrf-token'] ?? ''),
      });
      req.resume();
      res.writeHead(201, { 'Content-Type': 'application/json' }).end('{"success":true}');
    } else if (files.has(path) || path === '/bridge.js' || path === '/auth.js' || path === '/old-replay.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript' });
      res.end(files.get(path) ?? (path === '/bridge.js' ? bridge : path === '/old-replay.js'
        ? `export function requestQueueReplay() { navigator.serviceWorker.controller.postMessage({type:'REPLAY_QUEUE_NOW'}); }`
        : `
        const state = { accessToken: ${JSON.stringify(token('old'))}, setCsrfToken() {} };
        export const useAuthStore = { getState: () => state };
        export function isSessionRevoked() { return false; }
        export async function refreshSessionShared() {
          const r = await fetch('/api/v1/auth/refresh', { method: 'POST' });
          const data = await r.json();
          state.accessToken = data.data.tokens.accessToken;
          return { data };
        }
      `));
    } else if (path === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(`<!doctype html><title>Foreground replay fixture</title>
        <script type="importmap">{"imports":{"@/api/client":"/auth.js","@/store/auth.store":"/auth.js","@/lib/offlineQueue":"/old-replay.js"}}</script>
        <script type="module">
          import { initSwTokenSync } from '/bridge.js';
          initSwTokenSync();
          window.drains = [];
          navigator.serviceWorker.addEventListener('message', ({data}) => {
            if (data?.type === 'QUEUE_DRAIN_FINISHED') window.drains.push(data);
          });
          window.replay = () => navigator.serviceWorker.controller?.postMessage({type:'REPLAY_QUEUE_NOW'});
          window.addEventListener('online', window.replay);
          const registration = await navigator.serviceWorker.register('/sw.js');
          const ready = await navigator.serviceWorker.ready;
          if (!navigator.serviceWorker.controller) (registration.waiting ?? ready.active)?.postMessage({type:'SKIP_WAITING'});
        </script>`);
    } else {
      res.writeHead(404).end();
    }
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Expected loopback test server');
  const readDrains = () => page.evaluate(() =>
    (window as Window & { drains?: Array<{ sent: number }> }).drains ?? []);
  try {
    await page.goto(`http://127.0.0.1:${addr.port}/`);
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
    expect(await page.evaluate(() => document.visibilityState)).toBe('visible');
    await context.setOffline(true);
    expect(await page.evaluate(async ({ id, authorization }) => {
      const r = await fetch('/api/v1/ads', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-offline-op-id': id, authorization,
          'x-csrf-token': 'old-csrf' },
        body: JSON.stringify({ title: 'Synthetic queued ad' }),
      });
      return r.status;
    }, { id: operationId, authorization: `Bearer ${token('old')}` })).toBe(202);
    expect(sent).toHaveLength(0);
    await context.setOffline(false);
    await expect.poll(() => sent.length).toBe(1);
    await expect.poll(async () => (await readDrains()).some(({ sent: count }) => count === 1)).toBe(true);
    expect(sent).toEqual([{ id: operationId, authorization: `Bearer ${token('fresh')}`, csrf: 'fresh-csrf' }]);
    const completed = (await readDrains()).length;
    await page.evaluate(() => navigator.serviceWorker.controller!.postMessage({ type: 'REPLAY_QUEUE_NOW' }));
    await expect.poll(async () => (await readDrains()).length).toBeGreaterThan(completed);
    expect(sent).toHaveLength(1);
    expect(refreshes).toBe(1);
  } finally {
    await context.setOffline(false);
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  }
});
