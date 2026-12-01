#!/usr/bin/env node
import fs from 'node:fs';
import process from 'node:process';

export function validateLoadTestSummary(summary, { k6Outcome, routeAuditOutcome } = {}) {
  const errors = [];
  if (routeAuditOutcome !== 'success') {
    errors.push(`Route audit did not succeed (outcome: ${routeAuditOutcome || 'unknown'}).`);
  }
  if (k6Outcome !== 'success') {
    errors.push(`k6 did not complete successfully (outcome: ${k6Outcome || 'unknown'}).`);
  }

  const metrics = summary?.metrics || {};
  const httpRequests = metrics.http_reqs?.values?.count || 0;
  const pageRequests = metrics.frontend_page_requests?.values?.count || 0;
  const successRate = metrics.frontend_page_success?.values?.rate;
  const failedRate = metrics.http_req_failed?.values?.rate || 0;
  const checkFailures = metrics.frontend_page_check_failures?.values?.count || 0;
  const droppedIterations = metrics.dropped_iterations?.values?.count || 0;

  if (httpRequests < 1 || pageRequests < 1) {
    errors.push(`No real HTTP requests were recorded (http_reqs=${httpRequests}, frontend_page_requests=${pageRequests}).`);
  }
  if (httpRequests !== pageRequests) {
    errors.push(`HTTP/custom request counters differ (${httpRequests} vs ${pageRequests}).`);
  }
  if (typeof successRate !== 'number' || successRate < 0.95) {
    errors.push(`Frontend check success rate is below 95% (${successRate ?? 'missing'}).`);
  }
  if (failedRate >= 0.05) errors.push(`HTTP failed rate is at least 5% (${(failedRate * 100).toFixed(2)}%).`);
  if (checkFailures > 0) errors.push(`Frontend checks failed ${checkFailures} time(s).`);
  if (droppedIterations > 0) errors.push(`${droppedIterations} iterations were dropped.`);

  return { errors, httpRequests, successRate, failedRate, checkFailures, droppedIterations };
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const summaryPath = process.argv[2];
  if (!summaryPath || !fs.existsSync(summaryPath)) {
    console.error('::error::k6 summary export is missing.');
    process.exit(1);
  }
  const summary = JSON.parse(fs.readFileSync(summaryPath, 'utf8'));
  const result = validateLoadTestSummary(summary, {
    k6Outcome: process.env.K6_OUTCOME,
    routeAuditOutcome: process.env.ROUTE_AUDIT_OUTCOME,
  });
  console.log(`Verified ${result.httpRequests} HTTP requests; frontend success ${(typeof result.successRate === 'number' ? result.successRate * 100 : 0).toFixed(2)}%.`);
  if (result.errors.length) {
    for (const error of result.errors) console.error(`::error::${error}`);
    process.exit(1);
  }
  console.log('Load-test validity gate passed.');
}
