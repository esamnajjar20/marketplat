import { describe, expect, it } from 'vitest';
import { getAppointmentCreateState } from '../appointment-create-state';

const ready = { isRestoring: false, signedIn: true, loadingProvider: false, providerId: 'provider' };

describe('appointment create form', () => {
  it('does not show booking controls during session restore or provider load', () => {
    expect(getAppointmentCreateState({ ...ready, isRestoring: true })).toBe('loading');
    expect(getAppointmentCreateState({ ...ready, loadingProvider: true })).toBe('loading');
  });

  it('does not show booking controls for a signed-out user even with an old provider', () => {
    expect(getAppointmentCreateState({ ...ready, signedIn: false })).toBe('sign-in');
  });

  it('only shows booking controls after the provider is resolved', () => {
    expect(getAppointmentCreateState({ ...ready, providerId: '' })).toBe('unavailable');
    expect(getAppointmentCreateState(ready)).toBe('ready');
  });
});
