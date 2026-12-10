import { describe, expect, it } from 'vitest';
import { salesInsightsFilterError } from '../sales-insights-filter-validation';

describe('sales insights filter validation', () => {
  it('rejects invalid and inverted dates at the filter form', () => {
    expect(salesInsightsFilterError('2026-02-29', '')).not.toBe('');
    expect(salesInsightsFilterError('2026-06-02', '2026-06-01')).not.toBe('');
  });
  it('accepts corrected input and open-ended ranges', () => {
    expect(salesInsightsFilterError('2024-02-29', '2024-02-29')).toBe('');
    expect(salesInsightsFilterError('', '2026-06-02')).toBe('');
  });
});
