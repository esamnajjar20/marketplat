import { describe, expect, it } from 'vitest';
import { getActivityEmptyState } from '../activity-empty-state';

const defaults = { loading: false, error: null, group: 'ALL', query: '' };

describe('activity empty state', () => {
  it('does not show an empty result after a load failure', () => {
    expect(getActivityEmptyState({ ...defaults, error: 'offline' })).toBe('error');
  });

  it('distinguishes a new activity log from no filter matches', () => {
    expect(getActivityEmptyState(defaults)).toBe('empty');
    expect(getActivityEmptyState({ ...defaults, query: 'منتج' })).toBe('filtered');
    expect(getActivityEmptyState({ ...defaults, group: 'ADS' })).toBe('filtered');
    expect(getActivityEmptyState({ ...defaults, query: '  ' })).toBe('empty');
  });

  it('keeps the skeleton while loading', () => {
    expect(getActivityEmptyState({ ...defaults, loading: true })).toBe('loading');
  });
});
