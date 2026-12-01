import assert from 'node:assert/strict';
import test from 'node:test';
import { buildRouteSummary } from '../route-summary.mjs';

test('route summary reports per-route latency and aggregates request groups', () => {
  const routes = [
    { name: 'home', path: '/', template: '/', group: 'public' },
    { name: 'ad-detail', path: '/ads/a1', template: '/ads/[id]', group: 'public' },
    { name: 'account', path: '/account', template: '/account', group: 'protected' },
  ];
  const metrics = {
    frontend_route_0_requests: { values: { count: 10 } },
    frontend_route_0_duration: { values: { avg: 80, 'p(95)': 120, 'p(99)': 150 } },
    frontend_route_0_ttfb: { values: { avg: 30 } },
    frontend_route_0_success: { values: { rate: 1 } },
    frontend_route_1_requests: { values: { count: 5 } },
    frontend_route_1_duration: { values: { avg: 400, 'p(95)': 900, 'p(99)': 1000 } },
    frontend_route_1_ttfb: { values: { avg: 200 } },
    frontend_route_1_success: { values: { rate: 0.8 } },
  };

  const result = buildRouteSummary(metrics, routes);
  assert.equal(result.rows.length, 2, 'routes without samples should not appear');
  assert.equal(result.topSlow[0].route, '/ads/[id]');
  assert.deepEqual(result.groupCounts, { public: 15 });
  assert.equal(result.topSlow[0].count, 5);
  assert.equal(result.topSlow[0].success, 80);
});

test('route summary returns empty groups when no HTTP samples exist', () => {
  const result = buildRouteSummary({}, [{ name: 'home', path: '/', template: '/', group: 'public' }]);
  assert.deepEqual(result.rows, []);
  assert.deepEqual(result.groupCounts, {});
});
