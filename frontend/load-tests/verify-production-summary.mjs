#!/usr/bin/env node
import fs from 'node:fs';
import process from 'node:process';

/** Accept the canonical custom handleSummary report, with legacy k6 summary compatibility. */
export function validateLoadTestSummary(summary, { k6Outcome, routeAuditOutcome } = {}) {
  const errors = [];
  if (routeAuditOutcome !== 'success') errors.push(`Route audit did not succeed (outcome: ${routeAuditOutcome || 'unknown'}).`);
  if (k6Outcome !== 'success') errors.push(`k6 did not complete successfully (outcome: ${k6Outcome || 'unknown'}).`);

  const metrics = summary?.k6Metrics || summary?.metrics || {};
  const overall = summary?.overall || {};
  const httpRequests = Number(overall.requests ?? metrics.http_reqs?.values?.count ?? 0);
  const pageRequests = Number(metrics.frontend_page_requests?.values?.count ?? overall.requests ?? 0);
  const rawSuccessRate = overall.successfulChecksPercent;
  const successRate = typeof rawSuccessRate === 'number'
    ? rawSuccessRate / 100
    : metrics.frontend_page_success?.values?.rate;
  const rawFailedRate = overall.failedRatePercent;
  const failedRate = typeof rawFailedRate === 'number'
    ? rawFailedRate / 100
    : Number(metrics.http_req_failed?.values?.rate ?? 0);
  const checkFailures = Number(overall.checkFailures ?? overall.checkFailureCount ?? metrics.frontend_page_check_failures?.values?.count ?? 0);
  const droppedIterations = Number(overall.droppedIterations ?? metrics.dropped_iterations?.values?.count ?? 0);
  const statusErrors = Array.isArray(summary?.statusErrors) ? summary.statusErrors : [];

  if (!Number.isFinite(httpRequests) || httpRequests < 1 || !Number.isFinite(pageRequests) || pageRequests < 1) {
    errors.push(`No real HTTP requests were recorded (http_reqs=${httpRequests}, frontend_page_requests=${pageRequests}).`);
  }
  if (httpRequests !== pageRequests) errors.push(`HTTP/custom request counters differ (${httpRequests} vs ${pageRequests}).`);
  if (typeof successRate !== 'number' || !Number.isFinite(successRate) || successRate < 0.95) {
    errors.push(`Frontend check success rate is below 95% (${successRate == null ? 'missing' : (successRate * 100).toFixed(2) + '%'}).`);
  }
  if (!Number.isFinite(failedRate) || failedRate >= 0.05) errors.push(`HTTP failed rate is at least 5% (${(failedRate * 100).toFixed(2)}%).`);
  if (checkFailures > 0) errors.push(`Frontend checks failed ${checkFailures} time(s).`);
  if (droppedIterations > 0) errors.push(`${droppedIterations} iterations were dropped.`);
  if (statusErrors.length > 0) errors.push(`HTTP status errors were recorded: ${statusErrors.map((item) => `${item.status} (${item.count})`).join(', ')}.`);

  return { errors, httpRequests, pageRequests, successRate, failedRate, checkFailures, droppedIterations, statusErrors };
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const summaryPath = process.argv[2];
  if (!summaryPath || !fs.existsSync(summaryPath)) {
    console.error('::error::Canonical k6 custom summary is missing.');
    process.exit(1);
  }
  let summary;
  try { summary = JSON.parse(fs.readFileSync(summaryPath, 'utf8')); }
  catch (error) { console.error(`::error::Could not parse k6 custom summary: ${error.message}`); process.exit(1); }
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
