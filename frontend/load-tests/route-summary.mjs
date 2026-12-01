/** Build per-route and per-group summaries from explicitly named k6 metrics. */
export function buildRouteSummary(metrics = {}, routes = []) {
  const rows = routes.map((route, index) => {
    const count = metrics[`frontend_route_${index}_requests`]?.values?.count || 0;
    const duration = metrics[`frontend_route_${index}_duration`]?.values || {};
    const ttfb = metrics[`frontend_route_${index}_ttfb`]?.values || {};
    const successRate = metrics[`frontend_route_${index}_success`]?.values?.rate;
    return {
      group: route.group || 'unknown',
      route: route.template || route.path || 'unknown',
      routeName: route.name || `route-${index}`,
      count,
      success: typeof successRate === 'number' ? successRate * 100 : null,
      avg: duration.avg || 0,
      p95: duration['p(95)'] || 0,
      p99: duration['p(99)'] || 0,
      ttfb: ttfb.avg || 0,
    };
  }).filter((row) => row.count > 0);

  rows.sort((a, b) => b.p95 - a.p95);
  const groupCounts = {};
  for (const row of rows) groupCounts[row.group] = (groupCounts[row.group] || 0) + row.count;
  return { rows, topSlow: rows.slice(0, 15), groupCounts };
}
