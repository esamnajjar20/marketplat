import http from 'k6/http';
import { check } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';

const EXPRESS_URL = (__ENV.EXPRESS_URL || 'http://127.0.0.1:5000').replace(/\/$/, '');
const GO_URL = (__ENV.GO_URL || 'http://127.0.0.1:8081').replace(/\/$/, '');
const GO_TOKEN = __ENV.GO_TOKEN || '';
const CONCURRENT_USERS = Number.parseInt(__ENV.CONCURRENT_USERS || '30', 10);
const REQUEST_RATE = Number.parseInt(__ENV.REQUEST_RATE || '30', 10);
const DURATION_SECONDS = Number.parseInt(__ENV.DURATION_SECONDS || '60', 10);
const RAMP_SECONDS = Number.parseInt(__ENV.RAMP_SECONDS || '15', 10);
const P95_LIMIT_MS = Number.parseInt(__ENV.P95_LIMIT_MS || '2500', 10);
const ERROR_RATE_LIMIT = Number.parseFloat(__ENV.ERROR_RATE_LIMIT || '0.05');
const EXPRESS_CPU_LIMIT = __ENV.EXPRESS_CPU || 'not-set';
const GO_CPU_LIMIT = __ENV.GO_CPU || 'not-set';
const RUN_ID = __ENV.RUN_ID || 'local';

if (!GO_TOKEN) throw new Error('GO_TOKEN is required for protected Go worker routes.');
for (const [name, value] of Object.entries({
  CONCURRENT_USERS,
  REQUEST_RATE,
  DURATION_SECONDS,
  RAMP_SECONDS,
  P95_LIMIT_MS,
})) {
  if (!Number.isInteger(value) || value < 1) throw new Error(`${name} must be a positive integer.`);
}
if (!(ERROR_RATE_LIMIT > 0 && ERROR_RATE_LIMIT < 1)) {
  throw new Error('ERROR_RATE_LIMIT must be greater than 0 and less than 1.');
}

const expressRequests = new Counter('express_requests_total');
const goRequests = new Counter('go_requests_total');
const expressErrors = new Rate('express_error_rate');
const goErrors = new Rate('go_error_rate');
const expressLatency = new Trend('express_latency_ms', true);
const goLatency = new Trend('go_latency_ms', true);
const expressLightLatency = new Trend('express_light_latency_ms', true);
const expressMediumLatency = new Trend('express_medium_latency_ms', true);
const expressHeavyLatency = new Trend('express_heavy_latency_ms', true);
const goLightLatency = new Trend('go_light_latency_ms', true);
const goMediumLatency = new Trend('go_medium_latency_ms', true);
const goHeavyLatency = new Trend('go_heavy_latency_ms', true);
const expressLightRequests = new Counter('express_light_requests');
const expressMediumRequests = new Counter('express_medium_requests');
const expressHeavyRequests = new Counter('express_heavy_requests');
const goLightRequests = new Counter('go_light_requests');
const goMediumRequests = new Counter('go_medium_requests');
const goHeavyRequests = new Counter('go_heavy_requests');

const jsonHeaders = {
  Accept: 'application/json',
  'Content-Type': 'application/json',
};
const goHeaders = {
  ...jsonHeaders,
  Authorization: `Bearer ${GO_TOKEN}`,
};

export const options = {
  scenarios: {
    express_user_traffic: {
      executor: 'ramping-arrival-rate',
      exec: 'expressOperation',
      startRate: Math.max(1, Math.ceil(REQUEST_RATE * 0.1)),
      timeUnit: '1s',
      preAllocatedVUs: CONCURRENT_USERS,
      maxVUs: CONCURRENT_USERS,
      stages: [
        { duration: `${RAMP_SECONDS}s`, target: REQUEST_RATE },
        { duration: `${DURATION_SECONDS}s`, target: REQUEST_RATE },
        { duration: `${RAMP_SECONDS}s`, target: 0 },
      ],
      gracefulStop: '15s',
      tags: { service: 'express' },
    },
    go_worker_traffic: {
      executor: 'ramping-arrival-rate',
      exec: 'goOperation',
      startRate: Math.max(1, Math.ceil(REQUEST_RATE * 0.1)),
      timeUnit: '1s',
      preAllocatedVUs: CONCURRENT_USERS,
      maxVUs: CONCURRENT_USERS,
      stages: [
        { duration: `${RAMP_SECONDS}s`, target: REQUEST_RATE },
        { duration: `${DURATION_SECONDS}s`, target: REQUEST_RATE },
        { duration: `${RAMP_SECONDS}s`, target: 0 },
      ],
      gracefulStop: '15s',
      tags: { service: 'go' },
    },
  },
  thresholds: {
    express_error_rate: [`rate<${ERROR_RATE_LIMIT}`],
    go_error_rate: [`rate<${ERROR_RATE_LIMIT}`],
    express_latency_ms: [`p(95)<${P95_LIMIT_MS}`],
    go_latency_ms: [`p(95)<${P95_LIMIT_MS}`],
    dropped_iterations: ['count==0'],
  },
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
  discardResponseBodies: true,
  noConnectionReuse: false,
  userAgent: `MarketPlat-Dual-Backend-LoadTest/${RUN_ID}`,
};

function pickOperation(bucket) {
  return bucket[Math.floor(Math.random() * bucket.length)];
}

function execute({ service, weight, operation, method, path, body, token }) {
  const baseUrl = service === 'express' ? EXPRESS_URL : GO_URL;
  const headers = token ? goHeaders : jsonHeaders;
  const url = `${baseUrl}${path}`;
  const params = {
    headers,
    timeout: '20s',
    tags: { service, weight, operation },
  };

  const response = method === 'POST'
    ? http.post(url, JSON.stringify(body), params)
    : http.get(url, params);

  const ok = check(response, {
    [`${service} ${operation}: HTTP 2xx/3xx`]: res => res.status >= 200 && res.status < 400,
  });

  const latency = response.timings.duration;
  if (service === 'express') {
    expressRequests.add(1);
    expressErrors.add(ok ? 0 : 1);
    expressLatency.add(latency);
    if (weight === 'light') {
      expressLightRequests.add(1);
      expressLightLatency.add(latency);
    } else if (weight === 'medium') {
      expressMediumRequests.add(1);
      expressMediumLatency.add(latency);
    } else {
      expressHeavyRequests.add(1);
      expressHeavyLatency.add(latency);
    }
  } else {
    goRequests.add(1);
    goErrors.add(ok ? 0 : 1);
    goLatency.add(latency);
    if (weight === 'light') {
      goLightRequests.add(1);
      goLightLatency.add(latency);
    } else if (weight === 'medium') {
      goMediumRequests.add(1);
      goMediumLatency.add(latency);
    } else {
      goHeavyRequests.add(1);
      goHeavyLatency.add(latency);
    }
  }
}

const expressLight = [
  { operation: 'categories', path: '/api/v1/categories' },
  { operation: 'product_categories', path: '/api/v1/product-categories' },
  { operation: 'service_categories', path: '/api/v1/service-categories' },
];
const expressMedium = [
  { operation: 'ads_list', path: '/api/v1/ads?page=1&limit=12' },
  { operation: 'products_list', path: '/api/v1/products?page=1&limit=12' },
  { operation: 'stores_list', path: '/api/v1/stores?page=1&limit=10' },
  { operation: 'services_list', path: '/api/v1/service-listings?page=1&limit=10' },
];
const expressHeavy = [
  { operation: 'homepage_aggregate', path: '/api/v1/home' },
  { operation: 'guest_home_feed', path: '/api/v1/home/static' },
  { operation: 'unified_cross_entity_search', path: '/api/v1/search?q=%D8%B3%D9%8A%D8%A7%D8%B1%D8%A9%20%D9%84%D9%84%D8%A8%D9%8A%D8%B9%20%D9%84%D9%84%D8%A7%D8%AE%D8%AA%D8%A8%D8%A7%D8%B1%20%D9%81%D9%8A%20%D8%BA%D8%B2%D8%A9&type=all&limit=12' },
  { operation: 'ad_search', path: '/api/v1/ads/search?q=%D8%B3%D9%8A%D8%A7%D8%B1%D8%A9%20%D9%84%D9%84%D8%A8%D9%8A%D8%B9%20%D9%84%D9%84%D8%A7%D8%AE%D8%AA%D8%A8%D8%A7%D8%B1%20%D9%81%D9%8A%20%D8%BA%D8%B2%D8%A9&limit=12' },
];

export function expressOperation() {
  const roll = Math.random() * 100;
  if (roll < 30) {
    const item = pickOperation(expressLight);
    execute({ service: 'express', weight: 'light', method: 'GET', ...item });
  } else if (roll < 75) {
    const item = pickOperation(expressMedium);
    execute({ service: 'express', weight: 'medium', method: 'GET', ...item });
  } else {
    const item = pickOperation(expressHeavy);
    execute({ service: 'express', weight: 'heavy', method: 'GET', ...item });
  }
}

function isoDaysAgo(days) {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
}

export function goOperation() {
  const roll = Math.random() * 100;
  if (roll < 25) {
    execute({
      service: 'go',
      weight: 'light',
      operation: 'worker_health',
      method: 'GET',
      path: '/healthz',
    });
    return;
  }

  if (roll < 45) {
    execute({
      service: 'go',
      weight: 'medium',
      operation: 'internal_diagnostics',
      method: 'GET',
      path: '/internal/diagnostics',
      token: true,
    });
    return;
  }

  if (roll < 70) {
    execute({
      service: 'go',
      weight: 'medium',
      operation: 'analytics_summary',
      method: 'POST',
      path: '/internal/analytics/summary',
      body: {
        from: isoDaysAgo(30),
        to: new Date().toISOString(),
        bucket: 'week',
      },
      token: true,
    });
    return;
  }

  execute({
    service: 'go',
    weight: 'heavy',
    operation: 'seller_sales_insights',
    method: 'POST',
    path: '/internal/reports/sales-insights',
    body: { userId: 'e2e-seller-user' },
    token: true,
  });
}

function metricValues(data, name) {
  return data.metrics[name]?.values || {};
}

function numberMetric(data, name, key = 'count') {
  const value = metricValues(data, name)[key];
  return Number.isFinite(value) ? value : 0;
}

function fmt(value, digits = 1) {
  return Number.isFinite(value) ? value.toFixed(digits) : 'n/a';
}

function latencyRow(data, name) {
  const value = metricValues(data, name);
  return {
    avg: value.avg || 0,
    p50: value.med || 0,
    p90: value['p(90)'] || 0,
    p95: value['p(95)'] || 0,
    p99: value['p(99)'] || 0,
    max: value.max || 0,
  };
}

function serviceReport(data, service, durationSeconds) {
  const express = service === 'express';
  const totalName = express ? 'express_requests_total' : 'go_requests_total';
  const lightName = express ? 'express_light_requests' : 'go_light_requests';
  const mediumName = express ? 'express_medium_requests' : 'go_medium_requests';
  const heavyName = express ? 'express_heavy_requests' : 'go_heavy_requests';
  const errorName = express ? 'express_error_rate' : 'go_error_rate';
  const latencyName = express ? 'express_latency_ms' : 'go_latency_ms';
  return {
    total: numberMetric(data, totalName),
    averageRps: durationSeconds > 0 ? numberMetric(data, totalName) / durationSeconds : 0,
    errorRate: numberMetric(data, errorName, 'rate'),
    light: numberMetric(data, lightName),
    medium: numberMetric(data, mediumName),
    heavy: numberMetric(data, heavyName),
    latency: latencyRow(data, latencyName),
    lightLatency: latencyRow(data, `${service}_light_latency_ms`),
    mediumLatency: latencyRow(data, `${service}_medium_latency_ms`),
    heavyLatency: latencyRow(data, `${service}_heavy_latency_ms`),
  };
}

export function handleSummary(data) {
  const runSeconds = (data.state?.testRunDurationMs || 0) / 1000;
  const express = serviceReport(data, 'express', runSeconds);
  const go = serviceReport(data, 'go', runSeconds);
  const dropped = numberMetric(data, 'dropped_iterations');
  const actualVus = numberMetric(data, 'vus_max', 'max');
  const httpDuration = latencyRow(data, 'http_req_duration');
  const totalRequests = numberMetric(data, 'http_reqs');
  const totalErrors = numberMetric(data, 'http_req_failed', 'rate');

  const md = [
    '# MarketPlat — Express + Go local load test',
    '',
    `- **Run:** ${RUN_ID}`,
    `- **Peak target:** ${REQUEST_RATE} HTTP requests/second **per service** (${REQUEST_RATE * 2} combined)`,
    `- **CPU quota:** Express ${EXPRESS_CPU_LIMIT} cores; Go ${GO_CPU_LIMIT} cores`,
    `- **Concurrency cap:** ${CONCURRENT_USERS} k6 VUs per service`,
    `- **Steady duration:** ${DURATION_SECONDS}s; ramp up/down: ${RAMP_SECONDS}s each`,
    `- **k6 actual duration:** ${fmt(runSeconds, 1)}s`,
    `- **Observed maximum VUs:** ${fmt(actualVus, 0)}`,
    `- **Total HTTP requests:** ${totalRequests}`,
    `- **Dropped iterations:** ${dropped}`,
    '',
    '## Service comparison',
    '',
    '| Metric | Express | Go Worker |',
    '|---|---:|---:|',
    `| Requests | ${express.total} | ${go.total} |`,
    `| Average RPS over full run | ${fmt(express.averageRps)} | ${fmt(go.averageRps)} |`,
    `| Error rate | ${fmt(express.errorRate * 100)}% | ${fmt(go.errorRate * 100)}% |`,
    `| p50 | ${fmt(express.latency.p50)} ms | ${fmt(go.latency.p50)} ms |`,
    `| p90 | ${fmt(express.latency.p90)} ms | ${fmt(go.latency.p90)} ms |`,
    `| p95 | ${fmt(express.latency.p95)} ms | ${fmt(go.latency.p95)} ms |`,
    `| p99 | ${fmt(express.latency.p99)} ms | ${fmt(go.latency.p99)} ms |`,
    `| max | ${fmt(express.latency.max)} ms | ${fmt(go.latency.max)} ms |`,
    '',
    '## Workload composition',
    '',
    '| Service / level | Requests | p95 latency |',
    '|---|---:|---:|',
    `| Express · light | ${express.light} | ${fmt(express.lightLatency.p95)} ms |`,
    `| Express · medium | ${express.medium} | ${fmt(express.mediumLatency.p95)} ms |`,
    `| Express · heavy | ${express.heavy} | ${fmt(express.heavyLatency.p95)} ms |`,
    `| Go · light | ${go.light} | ${fmt(go.lightLatency.p95)} ms |`,
    `| Go · medium | ${go.medium} | ${fmt(go.mediumLatency.p95)} ms |`,
    `| Go · heavy | ${go.heavy} | ${fmt(go.heavyLatency.p95)} ms |`,
    '',
    '## Combined HTTP diagnostics',
    '',
    `- HTTP p95: **${fmt(httpDuration.p95)} ms**` ,
    `- HTTP p99: **${fmt(httpDuration.p99)} ms**`,
    `- HTTP failure ratio: **${fmt(totalErrors * 100)}%**`,
    '',
    '## Interpretation',
    '',
    '- Each k6 iteration makes exactly one HTTP request, so the configured arrival rate is expressed in HTTP requests/second, not journeys/second.',
    '- VUs are a hard concurrency ceiling per service. Any dropped iteration fails the test because the requested arrival rate was not fully delivered within that ceiling or the load generator was saturated.',
    '- CPU and memory are sampled separately from Docker stats in `docker-stats.csv`.',
    '- Both services share the same temporary PostgreSQL and Redis instances; this measures their behavior under shared dependency contention.',
    '- The test database is disposable and seeded with synthetic E2E users, listings, analytics events, and sales rows. No production URL or database is used.',
    '',
  ];

  const csvRows = [
    'service,level,requests,avg_ms,p50_ms,p90_ms,p95_ms,p99_ms,max_ms',
    `express,all,${express.total},${fmt(express.latency.avg)},${fmt(express.latency.p50)},${fmt(express.latency.p90)},${fmt(express.latency.p95)},${fmt(express.latency.p99)},${fmt(express.latency.max)}`,
    `express,light,${express.light},${fmt(express.lightLatency.avg)},${fmt(express.lightLatency.p50)},${fmt(express.lightLatency.p90)},${fmt(express.lightLatency.p95)},${fmt(express.lightLatency.p99)},${fmt(express.lightLatency.max)}`,
    `express,medium,${express.medium},${fmt(express.mediumLatency.avg)},${fmt(express.mediumLatency.p50)},${fmt(express.mediumLatency.p90)},${fmt(express.mediumLatency.p95)},${fmt(express.mediumLatency.p99)},${fmt(express.mediumLatency.max)}`,
    `express,heavy,${express.heavy},${fmt(express.heavyLatency.avg)},${fmt(express.heavyLatency.p50)},${fmt(express.heavyLatency.p90)},${fmt(express.heavyLatency.p95)},${fmt(express.heavyLatency.p99)},${fmt(express.heavyLatency.max)}`,
    `go,all,${go.total},${fmt(go.latency.avg)},${fmt(go.latency.p50)},${fmt(go.latency.p90)},${fmt(go.latency.p95)},${fmt(go.latency.p99)},${fmt(go.latency.max)}`,
    `go,light,${go.light},${fmt(go.lightLatency.avg)},${fmt(go.lightLatency.p50)},${fmt(go.lightLatency.p90)},${fmt(go.lightLatency.p95)},${fmt(go.lightLatency.p99)},${fmt(go.lightLatency.max)}`,
    `go,medium,${go.medium},${fmt(go.mediumLatency.avg)},${fmt(go.mediumLatency.p50)},${fmt(go.mediumLatency.p90)},${fmt(go.mediumLatency.p95)},${fmt(go.mediumLatency.p99)},${fmt(go.mediumLatency.max)}`,
    `go,heavy,${go.heavy},${fmt(go.heavyLatency.avg)},${fmt(go.heavyLatency.p50)},${fmt(go.heavyLatency.p90)},${fmt(go.heavyLatency.p95)},${fmt(go.heavyLatency.p99)},${fmt(go.heavyLatency.max)}`,
  ];

  return {
    stdout: JSON.stringify({
      runId: RUN_ID,
      configured: {
        requestRatePerService: REQUEST_RATE,
        concurrentUsersPerService: CONCURRENT_USERS,
        cpuQuotaCores: { express: EXPRESS_CPU_LIMIT, go: GO_CPU_LIMIT },
        durationSeconds: DURATION_SECONDS,
        rampSeconds: RAMP_SECONDS,
      },
      observed: {
        durationSeconds: runSeconds,
        requests: totalRequests,
        droppedIterations: dropped,
        maxVUs: actualVus,
      },
      express,
      go,
    }, null, 2),
    'tools/backend-load-test/reports/latest-report.md': md.join('\n'),
    'tools/backend-load-test/reports/latest-summary.json': JSON.stringify(data, null, 2),
    'tools/backend-load-test/reports/latest-operations.csv': `${csvRows.join('\n')}\n`,
  };
}
