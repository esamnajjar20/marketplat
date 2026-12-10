import { describe, expect, it } from 'vitest';
import { serviceProviderHoursState } from '../service-provider-hours-state';
const state = { restoring: false, signedIn: true, loading: false, profile: undefined, error: false };
describe('service provider hours', () => {
  it('never shows editable defaults until the active profile has loaded', () => {
    expect(serviceProviderHoursState(state)).toBe('loading');
    expect(serviceProviderHoursState({ ...state, profile: true })).toBe('editor');
    expect(serviceProviderHoursState({ ...state, profile: false })).toBe('no-profile');
  });
  it('prioritizes restoration and load failure over editing', () => {
    expect(serviceProviderHoursState({ ...state, restoring: true, signedIn: false })).toBe('loading');
    expect(serviceProviderHoursState({ ...state, error: true })).toBe('error');
  });
});
