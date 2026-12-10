import { describe, expect, it } from 'vitest';
import { normalizeReportRouteTarget } from '../report-screen-target';

describe('report screen route targets', () => {
  it.each([
    ['AD', 'ads'], ['USER', 'users'], ['STORE', 'stores'], ['PRODUCT', 'products'], ['SERVICE_LISTING', 'services'],
  ])('normalizes %s to the matching endpoint and preserves that endpoint', (kind, path) => {
    expect(normalizeReportRouteTarget(kind)).toBe(path);
    expect(normalizeReportRouteTarget(path)).toBe(path);
  });

  it.each([undefined, '', 'constructor', 'toString', 'unknown', 'ads/users'])('rejects %s', (value) => {
    expect(normalizeReportRouteTarget(value)).toBeUndefined();
  });
});
