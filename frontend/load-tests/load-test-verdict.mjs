/**
 * Keep the human-readable load-test verdict consistent with k6 thresholds.
 * An empty run is invalid, never a PASS.
 */
export function getLoadTestVerdict({
  requests,
  pageRequestCount,
  failedRatePercent,
  successfulChecksPercent,
  pageDurationP95Ms,
  httpDurationP99Ms,
  checkFailureCount,
}) {
  if (!(requests > 0) || !(pageRequestCount > 0)) return 'NO DATA';

  const thresholdsPassed = failedRatePercent < 5
    && successfulChecksPercent > 95
    && Number.isFinite(pageDurationP95Ms)
    && pageDurationP95Ms < 4000
    && Number.isFinite(httpDurationP99Ms)
    && httpDurationP99Ms < 8000;

  if (!thresholdsPassed) return 'FAIL';
  return failedRatePercent < 2 && checkFailureCount === 0 ? 'PASS' : 'WARN';
}
