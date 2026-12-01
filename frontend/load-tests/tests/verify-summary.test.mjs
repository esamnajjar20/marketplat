import assert from 'node:assert/strict';
import test from 'node:test';
import { validateLoadTestSummary } from '../verify-production-summary.mjs';

const goodSummary = {
  metrics: {
    http_reqs: { values: { count: 120 } },
    frontend_page_requests: { values: { count: 120 } },
    frontend_page_success: { values: { rate: 0.99 } },
    http_req_failed: { values: { rate: 0.01 } },
    frontend_page_check_failures: { values: { count: 0 } },
    dropped_iterations: { values: { count: 0 } },
  },
};

test('validity gate accepts real successful HTTP traffic only when both steps pass', () => {
  const result = validateLoadTestSummary(goodSummary, { k6Outcome: 'success', routeAuditOutcome: 'success' });
  assert.deepEqual(result.errors, []);
  assert.equal(result.httpRequests, 120);
});

test('validity gate rejects zero-request runs even when HTTP failed rate is zero', () => {
  const summary = { metrics: { http_req_failed: { values: { rate: 0 } } } };
  const result = validateLoadTestSummary(summary, { k6Outcome: 'success', routeAuditOutcome: 'success' });
  assert.ok(result.errors.some((error) => error.includes('No real HTTP requests')));
});

test('validity gate rejects mismatched counters, failed checks, drops, and failed steps', () => {
  const summary = {
    metrics: {
      http_reqs: { values: { count: 10 } },
      frontend_page_requests: { values: { count: 9 } },
      frontend_page_success: { values: { rate: 0.8 } },
      http_req_failed: { values: { rate: 0.1 } },
      frontend_page_check_failures: { values: { count: 2 } },
      dropped_iterations: { values: { count: 1 } },
    },
  };
  const result = validateLoadTestSummary(summary, { k6Outcome: 'failure', routeAuditOutcome: 'failure' });
  assert.ok(result.errors.length >= 7);
});
