import http from 'k6/http';
import exec from 'k6/execution';
import { check } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';
import { buildFrontendRouteUrl } from './route-url.mjs';
import { getLoadTestVerdict } from './load-test-verdict.mjs';

const TARGET = (__ENV.TARGET || '').replace(/\/$/, '');
const INVENTORY = JSON.parse(open(__ENV.ROUTES_FILE));
const ROUTES = INVENTORY.routes || [];
const EXPECTED_HTTP_STATUSES = http.expectedStatuses({ min: 200, max: 399 });
const EXPECTED_GUARDED_HTTP_STATUSES = http.expectedStatuses({ min: 200, max: 399 }, 401, 403);

const pageDuration = new Trend('frontend_page_duration', true);
const pageTtfb = new Trend('frontend_page_ttfb', true);
const pageSuccess = new Rate('frontend_page_success');
const pageRequests = new Counter('frontend_page_requests');
const pageStatusErrors = new Counter('frontend_page_status_errors');
const pageCheckFailures = new Counter('frontend_page_check_failures');
const pageAccessGuardResponses = new Counter('frontend_access_guard_responses');
const adminHttpOkReviews = new Counter('frontend_admin_http_ok_requires_browser_review');
let loggedErrorSamples = 0;

function positiveInteger(name, fallback, min, max) {
  const raw = __ENV[name];
  const value = raw === undefined || raw === '' ? fallback : Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer from ${min} to ${max}; received ${raw}`);
  }
  return value;
}

const RUN_CONFIG = {
  durationSeconds: positiveInteger('DURATION_SECONDS', 60, 10, 900),
  requestsPerSecond: positiveInteger('REQUESTS_PER_SECOND', 2, 1, 10),
  virtualUsers: positiveInteger('VIRTUAL_USERS', 10, 1, 50),
};

export const options = {
  scenarios: {
    frontend_mixed_routes: {
      executor: 'constant-arrival-rate',
      // One iteration performs exactly one GET; redirects are disabled below.
      rate: RUN_CONFIG.requestsPerSecond,
      timeUnit: '1s',
      duration: `${RUN_CONFIG.durationSeconds}s`,
      // This is the available concurrent VU pool, not a count of authenticated accounts.
      preAllocatedVUs: RUN_CONFIG.virtualUsers,
      maxVUs: RUN_CONFIG.virtualUsers,
      gracefulStop: '10s',
    },
  },
  thresholds: {
    // A run with no HTTP traffic must fail; otherwise empty metrics can look healthy.
    http_reqs: ['count>0'],
    frontend_page_requests: ['count>0'],
    http_req_failed: ['rate<0.05'],
    http_req_duration: ['p(95)<4000', 'p(99)<8000'],
    frontend_page_success: ['rate>0.95'],
    frontend_page_duration: ['p(95)<4000'],
  },
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
  // Keep the load generator's memory use low; status and headers are sufficient for these checks.
  discardResponseBodies: true,
  userAgent: 'MarketPlat-Production-Frontend-LoadTest/2.0 (+GitHub Actions)',
};

function selectedRoute() {
  const index = Number(exec.scenario.iterationInTest || 0) % ROUTES.length;
  return ROUTES[index];
}

export default function () {
  if (!TARGET || ROUTES.length === 0) throw new Error('Missing TARGET or frontend route inventory.');
  const route = selectedRoute();
  const url = buildFrontendRouteUrl(TARGET, route.path);
  const isGuardedRoute = route.group === 'protected' || route.group === 'admin';
  const response = http.get(url, {
    headers: {
      Accept: route.group === 'system' ? '*/*' : 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'ar,en;q=0.8',
    },
    tags: { group: route.group, route: route.template, route_name: route.name },
    // Do not follow redirects: one iteration should issue exactly one GET.
    redirects: 0,
    timeout: '20s',
    responseCallback: isGuardedRoute ? EXPECTED_GUARDED_HTTP_STATUSES : EXPECTED_HTTP_STATUSES,
  });

  // 401/403 are expected for routes explicitly classified as requiring a session.
  const expectedAccessBlock = isGuardedRoute && (response.status === 401 || response.status === 403);
  const statusOk = (response.status >= 200 && response.status < 400) || expectedAccessBlock;
  const isHtmlRoute = route.group === 'system' || String(response.headers['Content-Type'] || '').toLowerCase().includes('text/html') || response.status >= 300;
  const ok = check(response, {
    'frontend route is available or access-guarded': () => statusOk,
    'page response is HTML or redirect': () => isHtmlRoute,
  });

  const tags = { group: route.group, route: route.template, route_name: route.name };
  pageDuration.add(response.timings.duration, tags);
  pageTtfb.add(response.timings.waiting, tags);
  pageSuccess.add(ok, tags);
  pageRequests.add(1, tags);
  if (expectedAccessBlock) pageAccessGuardResponses.add(1, tags);
  if (route.group === 'admin' && response.status >= 200 && response.status < 300) {
    adminHttpOkReviews.add(1, tags);
  }
  if (!statusOk) {
    pageStatusErrors.add(1, { ...tags, status: String(response.status) });
  }
  if (!ok) {
    pageCheckFailures.add(1, tags);
    // Keep the error sample small; response bodies are intentionally discarded by k6.
    if (loggedErrorSamples < 10) {
      loggedErrorSamples += 1;
      console.error(JSON.stringify({
      kind: 'frontend-route-error',
      route: route.template,
      routeName: route.name,
      url,
      status: response.status,
      durationMs: Math.round(response.timings.duration),
      ttfbMs: Math.round(response.timings.waiting),
      cfRay: response.headers['Cf-Ray'] || null,
      requestId: response.headers['X-Request-Id'] || response.headers['X-Correlation-Id'] || null,
      contentType: response.headers['Content-Type'] || null,
      error: response.error || null,
      }));
    }
  }
}

function fmt(value) {
  return Number.isFinite(value) ? Number(value).toFixed(1) : 'n/a';
}

function metricTags(metricName) {
  const open = metricName.indexOf('{');
  const close = metricName.lastIndexOf('}');
  if (open < 0 || close < open) return {};
  const tags = {};
  for (const part of metricName.slice(open + 1, close).split(',')) {
    const separator = part.indexOf(':');
    if (separator > 0) tags[part.slice(0, separator)] = part.slice(separator + 1);
  }
  return tags;
}

function findTaggedMetric(metricsMap, prefix, wantedTags) {
  return Object.entries(metricsMap).find(([name]) => {
    if (!(name === prefix || name.startsWith(`${prefix}{`))) return false;
    const actualTags = metricTags(name);
    return Object.entries(wantedTags).every(([key, value]) => actualTags[key] === String(value));
  })?.[1];
}

export function handleSummary(data) {
  const metrics = data.metrics || {};
  const duration = (data.state?.testRunDurationMs || 0) / 1000;
  const requests = metrics.http_reqs?.values?.count || 0;
  const failedRate = (metrics.http_req_failed?.values?.rate || 0) * 100;
  const durationValues = metrics.http_req_duration?.values || {};
  const vusMax = metrics.vus_max?.values?.max || 0;
  const successful = (metrics.frontend_page_success?.values?.rate || 0) * 100;
  const pageRequestCount = metrics.frontend_page_requests?.values?.count || 0;
  const checkFailureCount = metrics.frontend_page_check_failures?.values?.count || 0;
  const pageDurationP95 = metrics.frontend_page_duration?.values?.['p(95)'];
  const hasRequestData = requests > 0 && pageRequestCount > 0;
  const verdict = getLoadTestVerdict({
    requests,
    pageRequestCount,
    failedRatePercent: failedRate,
    successfulChecksPercent: successful,
    pageDurationP95Ms: pageDurationP95,
    httpDurationP99Ms: durationValues['p(99)'],
    checkFailureCount,
  });

  const rows = [];
  for (const [metricName, metric] of Object.entries(metrics)) {
    if (!metricName.startsWith('frontend_page_duration{')) continue;
    const tags = metricTags(metricName);
    const requestMetric = findTaggedMetric(metrics, 'frontend_page_requests', tags);
    const successMetric = findTaggedMetric(metrics, 'frontend_page_success', tags);
    const ttfbMetric = findTaggedMetric(metrics, 'frontend_page_ttfb', tags);
    rows.push({
      group: tags.group || 'unknown',
      route: tags.route || 'unknown',
      count: requestMetric?.values?.count || 0,
      success: successMetric?.values?.rate == null ? null : successMetric.values.rate * 100,
      avg: metric.values?.avg || 0,
      p95: metric.values?.['p(95)'] || 0,
      p99: metric.values?.['p(99)'] || 0,
      ttfb: ttfbMetric?.values?.avg || 0,
    });
  }
  rows.sort((a, b) => b.p95 - a.p95);
  const topSlow = rows.slice(0, 15);
  const groupCounts = {};
  for (const [metricName, metric] of Object.entries(metrics)) {
    if (!metricName.startsWith('frontend_page_requests{')) continue;
    const group = metricTags(metricName).group || 'unknown';
    groupCounts[group] = (groupCounts[group] || 0) + (metric.values?.count || 0);
  }
  const groupRows = Object.entries(groupCounts).sort((a, b) => b[1] - a[1]);
  const statusErrors = Object.entries(metrics)
    .filter(([name]) => name.startsWith('frontend_page_status_errors{'))
    .map(([name, metric]) => ({ ...metricTags(name), count: metric.values?.count || 0 }))
    .filter((item) => item.count > 0)
    .sort((a, b) => b.count - a.count);
  const md = [
    '# MarketPlat — Production Frontend Load Test',
    '',
    `- **Target:** ${TARGET}`,
    `- **Load model:** constant arrival rate (one GET per iteration)`,
    `- **Configured duration:** ${RUN_CONFIG.durationSeconds}s`,
    `- **Target request rate:** ${RUN_CONFIG.requestsPerSecond} GET/s`,
    `- **Configured maximum VUs:** ${RUN_CONFIG.virtualUsers}`,
    `- **Discovered routes:** ${ROUTES.length}`,
    `- **Run duration:** ${fmt(duration)}s`,
    `- **Requests:** ${requests} (${fmt(requests / RUN_CONFIG.durationSeconds)} GET/s effective during load window)`,
    `- **Max VUs observed:** ${vusMax}`,
    `- **Dropped iterations:** ${metrics.dropped_iterations?.values?.count || 0}`,
    `- **Successful frontend checks:** ${fmt(successful)}%`,
    `- **HTTP failed rate:** ${fmt(failedRate)}%`,
    '',
    '## Overall latency',
    '',
    '| Metric | ms |',
    '|---|---:|',
    ...[['Average', 'avg'], ['Median', 'med'], ['p90', 'p(90)'], ['p95', 'p(95)'], ['p99', 'p(99)'], ['Maximum', 'max']].map(([label, key]) => `| ${label} | ${fmt(durationValues[key])} |`),
    '',
    '## Request mix by Frontend route group',
    '',
    '| Route group | Requests | Share |',
    '|---|---:|---:|',
    ...groupRows.map(([group, count]) => `| ${group} | ${count} | ${requests > 0 ? fmt((count / requests) * 100) : '0.0'}% |`),
    '',
    '## Slowest route templates (p95)',
    '',
    '| Group | Route template | Requests | Success | Avg | TTFB avg | p95 | p99 |',
    '|---|---|---:|---:|---:|---:|---:|---:|',
    ...topSlow.map((row) => `| ${row.group} | \`${row.route}\` | ${row.count} | ${row.success == null ? 'n/a' : `${fmt(row.success)}%`} | ${fmt(row.avg)} | ${fmt(row.ttfb)} | ${fmt(row.p95)} | ${fmt(row.p99)} |`),
    '',
    '## HTTP status errors',
    '',
    ...(statusErrors.length ? statusErrors.map((item) => `- HTTP ${item.status || 'unknown'} — ${item.count} request(s) on ${item.route || 'unknown route'}`) : ['- No HTTP 4xx/5xx status errors were recorded.']),
    `- Total failed frontend checks (including invalid content type): ${metrics.frontend_page_check_failures?.values?.count || 0}`,
    '',
    '## Inventory and scope',
    '',
    `- Static routes/resources: ${INVENTORY.staticRouteCount ?? 'n/a'}`,
    `- Explicitly seeded dynamic routes: ${INVENTORY.seededDynamicRouteCount ?? 0}`,
    `- Dynamic route templates to resolve from rendered links: ${INVENTORY.dynamicPatternCount ?? INVENTORY.dynamicPatterns?.length ?? 'n/a'}`,
    `- Dynamic routes included in load: ${INVENTORY.dynamicRouteCount ?? 0}`,
    `- Dynamic route patterns: ${INVENTORY.dynamicPatternCount ?? INVENTORY.dynamicPatterns?.length ?? 'n/a'}`,
    `- Admin routes excluded: ${INVENTORY.excludedRoutes?.length ?? 0}`,
    `- Optional routes skipped (not configured): ${INVENTORY.skippedOptionalRouteCount ?? 0}`,
    `- Dynamic discovery: ${INVENTORY.dynamicDiscovery || 'not recorded'}`,
    '- See the route-audit artifact for unresolved dynamic templates and route-by-route status checks.',
    '',
    '## Connection and transfer timings',
    '',
    '| Metric | ms / value |',
    '|---|---:|',
    ...[['Blocked', 'http_req_blocked'], ['Connecting', 'http_req_connecting'], ['TLS handshake', 'http_req_tls_handshaking'], ['Waiting / TTFB', 'http_req_waiting'], ['Receiving', 'http_req_receiving']].map(([label, key]) => `| ${label} | ${fmt(metrics[key]?.values?.avg)} |`),
    `| Dropped iterations | ${metrics.dropped_iterations?.values?.count || 0} |`,
    `| Data received | ${fmt((metrics.data_received?.values?.count || 0) / (1024 * 1024))} MiB |`,
    `| Data sent | ${fmt((metrics.data_sent?.values?.count || 0) / (1024 * 1024))} MiB |`,
    '',
    '> Scope: read-only GET requests to Frontend page URLs and public resources. This does not submit forms, mutate records, or directly load-test API endpoints. Server-rendered pages may still call their configured APIs as part of normal page rendering.',
    '',
    `## Verdict: ${verdict}`,
    ...(hasRequestData ? [] : ['- **Reason:** No HTTP requests were recorded; this run is invalid and must not be treated as a successful load test.']),
    '',
  ];

  return {
    stdout: `${md.join('\n')}\n`,
    'frontend/load-tests/reports/production-frontend-summary.md': `${md.join('\n')}\n`,
    'frontend/load-tests/reports/production-frontend-summary.json': JSON.stringify({
      target: TARGET,
      loadModel: 'constant-arrival-rate',
      configuration: RUN_CONFIG,
      discoveredRouteCount: ROUTES.length,
      overall: { actualRunDurationSeconds: duration, requests, pageRequestCount, actualRequestsPerSecond: requests / RUN_CONFIG.durationSeconds, targetRequestsPerSecond: RUN_CONFIG.requestsPerSecond, configuredVirtualUsers: RUN_CONFIG.virtualUsers, maxVusObserved: vusMax, droppedIterations: metrics.dropped_iterations?.values?.count || 0, failedRatePercent: failedRate, successfulChecksPercent: successful, checkFailureCount, verdict, latency: durationValues },
      requestMixByGroup: groupCounts,
      slowestRoutes: topSlow,
      statusErrors,
      checkFailureCount: metrics.frontend_page_check_failures?.values?.count || 0,
      accessGuardResponses: metrics.frontend_access_guard_responses?.values?.count || 0,
      adminHttpOkRequiresBrowserReview: metrics.frontend_admin_http_ok_requires_browser_review?.values?.count || 0,
      inventory: INVENTORY,
      k6Metrics: metrics,
    }, null, 2),
  };
}
