import { describe, expect, it } from 'vitest';
import { getStoreAnalyticsScreenState } from '../store-analytics-screen-state';

const data = { restoring: false, signedIn: true, loading: false, hasData: true, error: false };
describe('store analytics screen', () => {
  it('keeps figures visible after a soft refresh fails', () => {
    expect(getStoreAnalyticsScreenState({ ...data, error: true })).toBe('data');
  });
  it('shows an initial failure without stale data', () => {
    expect(getStoreAnalyticsScreenState({ ...data, hasData: false, error: true })).toBe('error');
    expect(getStoreAnalyticsScreenState({ ...data, hasData: false })).toBe('loading');
  });
  it('prioritizes session restore and shows sign-in before considering data', () => {
    expect(getStoreAnalyticsScreenState({ ...data, signedIn: false, restoring: true })).toBe('loading');
    expect(getStoreAnalyticsScreenState({ ...data, signedIn: false })).toBe('sign-in');
  });
});
