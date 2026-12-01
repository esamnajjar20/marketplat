import assert from 'node:assert/strict';
import test from 'node:test';
import { validateLoadTestSummary } from '../verify-production-summary.mjs';

const goodSummary = {
  overall: { requests: 120, successfulChecksPercent: 100, failedRatePercent: 0, checkFailures: 0, droppedIterations: 0 },
  k6Metrics: {
    frontend_page_requests: { values: { count: 120 } },
    frontend_page_success: { values: { rate: 1 } },
    http_req_failed: { values: { rate: 0 } },
    frontend_page_check_failures: { values: { count: 0 } },
    dropped_iterations: { values: { count: 0 } },
  },
  statusErrors: [],
};

test('validity gate reads the canonical handleSummary report', () => {
  const result = validateLoadTestSummary(goodSummary, { k6Outcome: 'success', routeAuditOutcome: 'success' });
  assert.deepEqual(result.errors, []);
  assert.equal(result.httpRequests, 120);
  assert.equal(result.successRate, 1);
});

test('validity gate remains compatible with legacy k6 summary-export JSON', () => {
  const result = validateLoadTestSummary({ metrics: {
    http_reqs: { values: { count: 12 } },
    frontend_page_requests: { values: { count: 12 } },
    frontend_page_success: { values: { rate: 1 } },
    http_req_failed: { values: { rate: 0 } },
    frontend_page_check_failures: { values: { count: 0 } },
    dropped_iterations: { values: { count: 0 } },
  } }, { k6Outcome: 'success', routeAuditOutcome: 'success' });
  assert.deepEqual(result.errors, []);
  assert.equal(result.httpRequests, 12);
});

test('validity gate rejects zero-request runs even when HTTP failed rate is zero', () => {
  const result = validateLoadTestSummary({ overall: { requests: 0, successfulChecksPercent: 0, failedRatePercent: 0 } }, { k6Outcome: 'success', routeAuditOutcome: 'success' });
  assert.ok(result.errors.some((error) => error.includes('No real HTTP requests')));
});

test('validity gate rejects failed checks, drops, status errors, and failed steps', () => {
  const summary = {
    overall: { requests: 10, successfulChecksPercent: 80, failedRatePercent: 10, checkFailures: 2, droppedIterations: 1 },
    k6Metrics: { frontend_page_requests: { values: { count: 9 } } },
    statusErrors: [{ status: 503, count: 2 }],
  };
  const result = validateLoadTestSummary(summary, { k6Outcome: 'failure', routeAuditOutcome: 'failure' });
  assert.ok(result.errors.length >= 8);
  assert.ok(result.errors.some((error) => error.includes('503')));
});
