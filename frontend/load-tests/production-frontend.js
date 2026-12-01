import http from 'k6/http';
import exec from 'k6/execution';
import { check } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';
import { buildTargetUrl } from './url.mjs';
import { buildRouteSummary } from './route-summary.mjs';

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
// Named status counters make HTTP error reporting independent of tagged-submetric materialization.
const statusCodeCounters = Object.fromEntries([400, 401, 403, 404, 408, 409, 422, 429, 500, 501, 502, 503, 504, 520, 522, 524].map((status) => {
  const name = `frontend_http_status_${status}`;
  return [status, { name, counter: new Counter(name) }];
}));
const pageCheckFailures = new Counter('frontend_page_check_failures');
const pageAccessGuardResponses = new Counter('frontend_access_guard_responses');
const adminHttpOkReviews = new Counter('frontend_admin_http_ok_requires_browser_review');
// k6 only materializes tagged sub-metrics in summaries when selectors are registered.
// Give each inventory route explicit low-cardinality metric names so per-route reports
// are always present without relying on implicit tagged-submetric export behavior.
const routeMetrics = ROUTES.map((route, index) => ({
  requests: new Counter(`frontend_route_${index}_requests`),
  duration: new Trend(`frontend_route_${index}_duration`, true),
  ttfb: new Trend(`frontend_route_${index}_ttfb`, true),
  success: new Rate(`frontend_route_${index}_success`),
}));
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
    // A run with zero requests must never pass just because no HTTP errors were recorded.
    http_reqs: ['count>0'],
    frontend_page_requests: ['count>0'],
    frontend_page_check_failures: ['count==0'],
    dropped_iterations: ['count==0'],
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

function selectedRouteIndex() {
  return Number(exec.scenario.iterationInTest || 0) % ROUTES.length;
}

export default function () {
  if (!TARGET || ROUTES.length === 0) throw new Error('Missing TARGET or frontend route inventory.');
  const routeIndex = selectedRouteIndex();
  const route = ROUTES[routeIndex];
  const url = buildTargetUrl(TARGET, route.path);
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

  const routeMetric = routeMetrics[routeIndex];
  pageDuration.add(response.timings.duration);
  pageTtfb.add(response.timings.waiting);
  pageSuccess.add(ok);
  pageRequests.add(1);
  routeMetric.duration.add(response.timings.duration);
  routeMetric.ttfb.add(response.timings.waiting);
  routeMetric.success.add(ok);
  routeMetric.requests.add(1);
  if (expectedAccessBlock) pageAccessGuardResponses.add(1);
  if (route.group === 'admin' && response.status >= 200 && response.status < 300) {
    adminHttpOkReviews.add(1);
  }
  if (!statusOk) {
    pageStatusErrors.add(1, { status: String(response.status), route: route.template });
    statusCodeCounters[response.status]?.counter.add(1);
  }
  if (!ok) {
    pageCheckFailures.add(1);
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


export function handleSummary(data) {
  const metrics = data.metrics || {};
  const duration = (data.state?.testRunDurationMs || 0) / 1000;
  const requests = metrics.http_reqs?.values?.count || 0;
  const failedRate = (metrics.http_req_failed?.values?.rate || 0) * 100;
  const durationValues = metrics.http_req_duration?.values || {};
  const vusMax = metrics.vus_max?.values?.max || 0;
  const successful = (metrics.frontend_page_success?.values?.rate || 0) * 100;
  const checkFailures = metrics.frontend_page_check_failures?.values?.count || 0;
  const droppedIterations = metrics.dropped_iterations?.values?.count || 0;

  const { rows, topSlow, groupCounts } = buildRouteSummary(metrics, ROUTES);
  const groupRows = Object.entries(groupCounts).sort((a, b) => b[1] - a[1]);
  const statusErrors = Object.entries(statusCodeCounters)
    .map(([status, entry]) => ({ status, count: metrics[entry.name]?.values?.count || 0 }))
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
    `- **Frontend check failures:** ${checkFailures}`,
    `- **Dropped iterations:** ${droppedIterations}`,
    `- **Run validity:** ${requests > 0 ? 'valid (HTTP requests were sent)' : 'INVALID — no HTTP requests were sent'}`,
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
    `- Optional integrations not configured (excluded from load): ${INVENTORY.optionalIntegrationsNotConfigured?.length ?? 0}`,
    `- Dynamic route patterns: ${INVENTORY.dynamicPatternCount ?? INVENTORY.dynamicPatterns?.length ?? 'n/a'}`,
    `- Admin routes excluded: ${INVENTORY.excludedRoutes?.length ?? 0}`,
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
    `## Verdict: ${requests === 0 ? 'FAIL — NO HTTP REQUESTS' : failedRate < 2 && successful >= 95 && checkFailures === 0 && droppedIterations === 0 && (durationValues['p(95)'] || Infinity) < 4000 ? 'PASS' : failedRate < 5 && successful >= 95 ? 'WARN' : 'FAIL'}`,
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
      overall: { actualRunDurationSeconds: duration, requests, actualRequestsPerSecond: requests / RUN_CONFIG.durationSeconds, targetRequestsPerSecond: RUN_CONFIG.requestsPerSecond, configuredVirtualUsers: RUN_CONFIG.virtualUsers, maxVusObserved: vusMax, droppedIterations, failedRatePercent: failedRate, successfulChecksPercent: successful, checkFailures, latency: durationValues },
      requestMixByGroup: groupCounts,
      slowestRoutes: topSlow,
      statusErrors,
      checkFailureCount: checkFailures,
      accessGuardResponses: metrics.frontend_access_guard_responses?.values?.count || 0,
      adminHttpOkRequiresBrowserReview: metrics.frontend_admin_http_ok_requires_browser_review?.values?.count || 0,
      inventory: INVENTORY,
      k6Metrics: metrics,
    }, null, 2),
  };
}
