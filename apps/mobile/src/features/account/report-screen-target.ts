const routeTargets = {
  AD: 'ads', USER: 'users', STORE: 'stores', PRODUCT: 'products', SERVICE_LISTING: 'services',
} as const;

type ReportRouteTarget = typeof routeTargets[keyof typeof routeTargets];
const reportPaths = new Set<ReportRouteTarget>(Object.values(routeTargets));

export function normalizeReportRouteTarget(value: string | undefined): ReportRouteTarget | undefined {
  if (!value) return undefined;
  if (Object.hasOwn(routeTargets, value)) return routeTargets[value as keyof typeof routeTargets];
  return reportPaths.has(value as ReportRouteTarget) ? value as ReportRouteTarget : undefined;
}
