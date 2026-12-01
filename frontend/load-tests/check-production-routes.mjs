#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import process from 'node:process';

const args = {};
for (let i = 2; i < process.argv.length; i += 1) {
  if (process.argv[i].startsWith('--')) {
    const next = process.argv[i + 1];
    if (typeof next !== 'undefined' && !next.startsWith('--')) {
      args[process.argv[i].slice(2)] = next;
      i += 1;
    } else {
      args[process.argv[i].slice(2)] = 'true';
    }
  }
}

const inventoryPath = args.inventory;
const outputPath = args.out;
function boundedInteger(value, fallback, min, max, name) {
  const parsed = value === undefined || value === '' ? fallback : Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${name} must be an integer from ${min} to ${max}; received ${value}`);
  }
  return parsed;
}

const concurrency = boundedInteger(args.concurrency, 2, 1, 3, '--concurrency');
// Preserve 0 as a real value: it intentionally disables dynamic-link collection.
const dynamicLimit = boundedInteger(args['dynamic-limit'], 60, 0, 200, '--dynamic-limit');
const timeoutMs = boundedInteger(args['timeout-ms'], 20_000, 5_000, 30_000, '--timeout-ms');
if (!inventoryPath || !outputPath) throw new Error('Usage: --inventory <routes.json> --out <report.json> [--concurrency 1..3]');

const inventory = JSON.parse(await fs.readFile(inventoryPath, 'utf8'));
const target = new URL(inventory.target);
const staticRoutes = [...inventory.routes];
const dynamicRoutes = [];
const seenPaths = new Set(staticRoutes.map((route) => route.path));
const results = [];

function templateMatcher(template) {
  const segments = template.split('/').map((segment) => {
    if (/^\[\[\.\.\.[^\]]+\]\]$/.test(segment)) return '(?:.+)?';
    if (/^\[\.\.\.[^\]]+\]$/.test(segment)) return '.+';
    if (/^\[[^\]]+\]$/.test(segment)) return '[^/]+';
    return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }).join('/');
  return new RegExp(`^${segments}/?$`);
}

const patterns = (inventory.dynamicPatterns || []).map((pattern) => ({ ...pattern, matcher: templateMatcher(pattern.template) }));

function addDynamicCandidate(href, source) {
  if (dynamicRoutes.length >= dynamicLimit || !href) return;
  let parsed;
  try { parsed = new URL(href, target); } catch { return; }
  if (parsed.origin !== target.origin || parsed.pathname.startsWith('/api/')) return;
  const matching = patterns.find((pattern) => pattern.matcher.test(parsed.pathname));
  if (!matching) return;
  const candidate = `${parsed.pathname}${parsed.search}`;
  if (seenPaths.has(candidate)) return;
  seenPaths.add(candidate);
  dynamicRoutes.push({
    name: `${matching.name}:${source}-${dynamicRoutes.length + 1}`,
    path: candidate,
    template: matching.template,
    group: matching.group,
    source,
    dynamic: true,
  });
}

function collectDynamicLinks(html, source = 'server-rendered-link') {
  if (dynamicRoutes.length >= dynamicLimit || typeof html !== 'string') return;
  const hrefs = html.matchAll(/\bhref\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi);
  for (const match of hrefs) {
    if (dynamicRoutes.length >= dynamicLimit) break;
    const href = (match[1] || match[2] || match[3] || '').replaceAll('&amp;', '&');
    if (!href || href.startsWith('#') || href.startsWith('javascript:') || href.startsWith('mailto:') || href.startsWith('tel:')) continue;
    addDynamicCandidate(href, source);
  }
}

function collectSitemapLocations(xml) {
  if (typeof xml !== 'string') return;
  const locations = xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/gi);
  for (const match of locations) {
    if (dynamicRoutes.length >= dynamicLimit) break;
    addDynamicCandidate(match[1].trim().replaceAll('&amp;', '&'), 'sitemap');
  }
}

async function discoverSitemapRoutes() {
  if (dynamicLimit === 0 || patterns.length === 0) return;
  const candidates = new Set(['/sitemap.xml', '/sitemap_index.xml']);
  try {
    const robots = await fetch(new URL('/robots.txt', target), { signal: AbortSignal.timeout(timeoutMs) });
    if (robots.ok) {
      const body = await robots.text();
      for (const match of body.matchAll(/^\s*Sitemap:\s*(\S+)\s*$/gim)) candidates.add(match[1]);
    }
  } catch { /* Sitemap discovery is best-effort; static route checks remain authoritative. */ }

  const visited = new Set();
  let fetched = 0;
  while (candidates.size && fetched < 4 && dynamicRoutes.length < dynamicLimit) {
    const candidate = candidates.values().next().value;
    candidates.delete(candidate);
    let sitemapUrl;
    try { sitemapUrl = new URL(candidate, target); } catch { continue; }
    if (sitemapUrl.origin !== target.origin || visited.has(sitemapUrl.href)) continue;
    visited.add(sitemapUrl.href);
    fetched += 1;
    try {
      const response = await fetch(sitemapUrl, { headers: { accept: 'application/xml,text/xml,*/*' }, signal: AbortSignal.timeout(timeoutMs) });
      if (!response.ok) continue;
      const xml = await response.text();
      collectSitemapLocations(xml);
      // Support a bounded sitemap index without allowing unbounded fan-out.
      if (/<sitemapindex[\s>]/i.test(xml)) {
        for (const match of xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/gi)) {
          if (candidates.size + visited.size >= 4) break;
          candidates.add(match[1].trim().replaceAll('&amp;', '&'));
        }
      }
    } catch { /* A missing/blocked sitemap is not a route failure. */ }
  }
}

async function runQueue(queue, phase) {
  let cursor = 0;
  async function worker() {
    while (true) {
      const index = cursor++;
      if (index >= queue.length) return;
      const route = queue[index];
      const url = new URL(route.path, `${target.origin}/`).toString();
      const started = performance.now();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetch(url, {
          method: 'GET',
          redirect: 'follow',
          signal: controller.signal,
          headers: {
            accept: route.group === 'system' ? '*/*' : 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'accept-language': 'ar,en;q=0.8',
            'user-agent': 'MarketPlat-Production-Frontend-RouteAudit/1.0',
          },
        });
        const body = await response.text();
        const durationMs = performance.now() - started;
        if (phase === 'static' && route.group === 'public') collectDynamicLinks(body);
        const isGuardedRoute = route.group === 'protected' || route.group === 'admin';
        const expectedAccessBlock = isGuardedRoute && (response.status === 401 || response.status === 403);
        const wasRedirected = response.redirected || response.url !== url;
        const optionalIntegration = route.optionalWhenUnavailable === true && response.status === 503;
        const statusOk = (response.status >= 200 && response.status < 400) || expectedAccessBlock || optionalIntegration;
        const accessOutcome = !isGuardedRoute
          ? null
          : expectedAccessBlock
            ? 'blocked-unauthenticated'
            : wasRedirected
              ? 'redirected-unauthenticated'
              : response.status >= 200 && response.status < 300
                ? 'http-ok-browser-guard-not-verified'
                : 'unexpected-status';
        results.push({
          name: route.name,
          route: route.template,
          path: route.path,
          group: route.group,
          source: route.source,
          phase,
          status: response.status,
          ok: statusOk,
          optionalUnavailable: optionalIntegration,
          accessOutcome,
          durationMs: Number(durationMs.toFixed(1)),
          contentType: response.headers.get('content-type'),
          cfRay: response.headers.get('cf-ray'),
          requestId: response.headers.get('x-request-id') || response.headers.get('x-correlation-id'),
          finalUrl: response.url,
        });
      } catch (error) {
        results.push({
          name: route.name,
          route: route.template,
          path: route.path,
          group: route.group,
          source: route.source,
          phase,
          status: null,
          ok: false,
          accessOutcome: null,
          durationMs: Number((performance.now() - started).toFixed(1)),
          error: error instanceof Error ? error.message : String(error),
        });
      } finally {
        clearTimeout(timer);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, queue.length || 1) }, () => worker()));
}

// First pass covers every statically discovered App Router page and public resource.
await runQueue(staticRoutes, 'static');
// Discover dynamic detail URLs from public HTML and same-origin sitemap files.
await discoverSitemapRoutes();
// Second pass tests dynamic detail pages found through rendered links or sitemap.
await runQueue(dynamicRoutes, 'dynamic');

const failed = results.filter((result) => !result.ok);
const optionalIntegrationsNotConfigured = results.filter((result) => result.optionalUnavailable).map(({ path, status, durationMs }) => ({ path, status, durationMs }));
const guardedResults = results.filter((result) => result.group === 'admin' || result.group === 'protected');
const adminHttpOkNeedsBrowserReview = results.filter((result) =>
  result.group === 'admin' && result.accessOutcome === 'http-ok-browser-guard-not-verified',
);
const durations = results.map((result) => result.durationMs).sort((a, b) => a - b);
const percentile = (p) => durations.length ? durations[Math.min(durations.length - 1, Math.ceil(p * durations.length) - 1)] : null;
const discoveredTemplates = new Set(dynamicRoutes.map((route) => route.template));
const unresolvedDynamicPatterns = patterns
  .filter((pattern) => !discoveredTemplates.has(pattern.template))
  .map(({ name, template, group }) => ({ name, template, group, reason: 'no matching same-origin rendered link or sitemap URL was found; provide a real route seed if this route should be covered' }));
const report = {
  generatedAt: new Date().toISOString(),
  target: inventory.target,
  total: results.length,
  staticTotal: staticRoutes.length,
  dynamicDiscovered: dynamicRoutes.length,
  guardedRoutesChecked: guardedResults.length,
  guardedRoutesBlocked: guardedResults.filter((result) => result.accessOutcome === 'blocked-unauthenticated' || result.accessOutcome === 'redirected-unauthenticated').length,
  adminHttpOkNeedsBrowserReview: adminHttpOkNeedsBrowserReview.map(({ path, status, finalUrl }) => ({ path, status, finalUrl })),
  passed: results.length - failed.length,
  failed: failed.length,
  optionalIntegrationsNotConfigured,
  concurrency,
  latencyMs: {
    average: durations.length ? Number((durations.reduce((sum, value) => sum + value, 0) / durations.length).toFixed(1)) : null,
    p50: percentile(0.50),
    p95: percentile(0.95),
    p99: percentile(0.99),
    max: durations.at(-1) ?? null,
  },
  unresolvedDynamicPatterns,
  results,
};
await fs.mkdir(path.dirname(path.resolve(outputPath)), { recursive: true });
await fs.writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`);

const md = [
  '# Frontend route coverage check',
  '',
  `- Target: ${inventory.target}`,
  `- Static routes/resources checked: ${report.staticTotal}`,
  `- Dynamic detail routes discovered and checked: ${report.dynamicDiscovered}`,
  `- Total checked: ${report.total}`,
  `- Passed: ${report.passed}`,
  `- Failed: ${report.failed}`,
  `- Optional integrations not configured (503, excluded from load): ${report.optionalIntegrationsNotConfigured.length}`,
  `- Concurrency: ${concurrency}`,
  `- Latency p50/p95/p99: ${report.latencyMs.p50 ?? 'n/a'} / ${report.latencyMs.p95 ?? 'n/a'} / ${report.latencyMs.p99 ?? 'n/a'} ms`,
  '',
  '## Protected-route access checks (unauthenticated)',
  '',
  `- Protected/admin routes checked: ${report.guardedRoutesChecked}`,
  `- Expected blocked or redirected responses (401/403/3xx): ${report.guardedRoutesBlocked}`,
  ...(report.adminHttpOkNeedsBrowserReview.length
    ? report.adminHttpOkNeedsBrowserReview.map((item) => `- **Review required:** admin URL \`${item.path}\` returned HTTP ${item.status}; a 2xx response alone cannot prove that client-side access control is secure.`)
    : ['- No admin route returned HTTP 2xx during this unauthenticated HTTP-only check.']),
  '',
  '## Failed routes',
  '',
  '| Group | Route | HTTP | Time | Access outcome | Error | CF-Ray / Request ID |',
  '|---|---|---:|---:|---|---|',
  ...(failed.length ? failed.map((item) => `| ${item.group} | \`${item.path}\` | ${item.status ?? 'n/a'} | ${item.durationMs}ms | ${item.accessOutcome || 'n/a'} | ${(item.error || '').replaceAll('|', '\\|')} | ${item.cfRay || item.requestId || ''} |`) : ['| — | — | — | — | — | No route failures | — |']),
  '',
  '## Optional integrations not configured',
  '',
  ...(optionalIntegrationsNotConfigured.length ? optionalIntegrationsNotConfigured.map((item) => `- \`${item.path}\` returned HTTP ${item.status}; treated as unconfigured optional integration and excluded from load.`) : ['- None.']),
  '',
  '## Dynamic routes not resolved',
  '',
  ...(unresolvedDynamicPatterns.length ? unresolvedDynamicPatterns.map((item) => `- \`${item.template}\` (${item.group}): ${item.reason}`) : ['- All discovered dynamic templates had at least one matching public link.']),
  ...(dynamicRoutes.length === 0 && patterns.length ? ['- No dynamic example URLs were present in server-rendered public HTML. This can happen when links are created after client-side hydration; add real URLs to the workflow input \`additional_paths\` to include those detail routes.'] : []),
  '',
];
await fs.writeFile(outputPath.replace(/\.json$/i, '.md'), `${md.join('\n')}\n`);
console.log(`Frontend route coverage: ${report.passed}/${report.total} passed; ${report.failed} failed; ${report.optionalIntegrationsNotConfigured.length} optional integrations not configured; ${report.dynamicDiscovered} dynamic detail routes discovered.`);
console.log(`Protected routes: ${report.guardedRoutesBlocked}/${report.guardedRoutesChecked} returned an expected unauthenticated block/redirect.`);
if (report.adminHttpOkNeedsBrowserReview.length) {
  console.warn(`Admin routes returning HTTP 2xx need browser-level authorization review: ${report.adminHttpOkNeedsBrowserReview.map((item) => `${item.path} (${item.status})`).join(', ')}`);
}
if (failed.length) {
  console.error('Failed route details:');
  for (const item of failed) {
    console.error(JSON.stringify({ path: item.path, group: item.group, status: item.status, durationMs: item.durationMs, error: item.error || null, cfRay: item.cfRay || null, requestId: item.requestId || null }));
  }
}
if (dynamicLimit === 0 && patterns.length) console.log(`Dynamic-link collection disabled; ${patterns.length} dynamic templates remain available for manual seeds.`);
console.log(`Route audit report: ${outputPath}`);
if (failed.length) process.exitCode = 2;
