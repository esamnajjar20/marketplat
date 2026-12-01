import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

function runAudit({ inventoryPath, outputPath, dynamicLimit }) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [
      'frontend/load-tests/check-production-routes.mjs',
      '--inventory', inventoryPath,
      '--out', outputPath,
      '--concurrency', '2',
      '--dynamic-limit', String(dynamicLimit),
    ], { cwd: PROJECT_ROOT, stdio: ['ignore', 'pipe', 'pipe'] });

    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    child.once('error', reject);
    child.once('close', (code) => resolve({ code, stdout, stderr }));
  });
}

test('route audit treats protected 401/403 as expected and still fails real 404s', async (t) => {
  const server = http.createServer((req, res) => {
    if (req.url === '/protected') {
      res.writeHead(401, { 'content-type': 'text/html' });
      res.end('Login required');
      return;
    }
    if (req.url === '/admin') {
      res.writeHead(403, { 'content-type': 'text/html' });
      res.end('Forbidden');
      return;
    }
    if (req.url === '/admin-shell') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('Client guarded shell');
      return;
    }
    if (req.url === '/protected-redirect') {
      res.writeHead(302, { location: '/login' });
      res.end();
      return;
    }
    if (req.url === '/missing') {
      res.writeHead(404, { 'content-type': 'text/html' });
      res.end('Not found');
      return;
    }
    if (req.url === '/optional-app-links') {
      res.writeHead(503, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'integration_not_configured' }));
      return;
    }
    if (req.url === '/robots.txt') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end(`Sitemap: http://127.0.0.1:${server.address().port}/sitemap.xml\n`);
      return;
    }
    if (req.url === '/sitemap.xml') {
      res.writeHead(200, { 'content-type': 'application/xml' });
      res.end(`<urlset><url><loc>http://127.0.0.1:${server.address().port}/products/sitemap-456</loc></url></urlset>`);
      return;
    }
    if (req.url === '/') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<a href="/products/sample-123">Item</a>');
      return;
    }
    if (req.url === '/products/sample-123') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('Detail');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('OK');
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(async () => {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  });

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'marketplat-route-audit-'));
  t.after(() => fs.rm(tempDir, { recursive: true, force: true }));

  const inventoryPath = path.join(tempDir, 'routes.json');
  const outputPath = path.join(tempDir, 'report.json');
  const inventory = {
    target: `http://127.0.0.1:${server.address().port}`,
    routes: [
      { name: 'home', path: '/', template: '/', group: 'public', source: 'test' },
      { name: 'protected', path: '/protected', template: '/protected', group: 'protected', source: 'test' },
      { name: 'protected-redirect', path: '/protected-redirect', template: '/protected-redirect', group: 'protected', source: 'test' },
      { name: 'admin', path: '/admin', template: '/admin', group: 'admin', source: 'test' },
      { name: 'admin-shell', path: '/admin-shell', template: '/admin-shell', group: 'admin', source: 'test' },
      { name: 'missing', path: '/missing', template: '/missing', group: 'public', source: 'test' },
      { name: 'optional-app-links', path: '/optional-app-links', template: '/optional-app-links', group: 'system', source: 'test', optionalWhenUnavailable: true },
      { name: 'robots', path: '/robots.txt', template: '/robots.txt', group: 'system', source: 'test' },
    ],
    dynamicPatterns: [{ name: 'product-detail', template: '/products/[id]', group: 'public' }],
  };
  await fs.writeFile(inventoryPath, `${JSON.stringify(inventory)}\n`);

  const run = await runAudit({ inventoryPath, outputPath, dynamicLimit: 2 });
  assert.equal(run.code, 2, `expected only the real 404 to fail\n${run.stdout}\n${run.stderr}`);
  assert.match(run.stderr, /"path":"\/missing"/);
  const report = JSON.parse(await fs.readFile(outputPath, 'utf8'));
  assert.equal(report.passed, 9);
  assert.equal(report.failed, 1);
  assert.equal(report.dynamicDiscovered, 2, 'dynamic routes should be discovered from HTML and same-origin sitemap');
  assert.equal(report.optionalIntegrationsNotConfigured.length, 1);
  assert.equal(report.results.find((item) => item.path === '/optional-app-links').optionalUnavailable, true);
  assert.equal(report.guardedRoutesBlocked, 3);
  assert.equal(report.results.find((item) => item.path === '/protected-redirect').accessOutcome, 'redirected-unauthenticated');
  assert.deepEqual(report.adminHttpOkNeedsBrowserReview.map((item) => item.path), ['/admin-shell']);

  const zeroLimitOutput = path.join(tempDir, 'report-zero-limit.json');
  const zeroLimitRun = await runAudit({ inventoryPath, outputPath: zeroLimitOutput, dynamicLimit: 0 });
  assert.equal(zeroLimitRun.code, 2);
  const zeroLimitReport = JSON.parse(await fs.readFile(zeroLimitOutput, 'utf8'));
  assert.equal(zeroLimitReport.dynamicDiscovered, 0, 'dynamic-limit=0 must disable link discovery');
});
