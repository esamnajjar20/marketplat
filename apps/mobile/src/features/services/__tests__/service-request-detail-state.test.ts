import { expect, it } from 'vitest';
import { serviceRequestDetailState } from '../service-request-detail-state';
it('separates request data by signed-in account but tolerates token refresh', () => {
  const first = serviceRequestDetailState('request', 'a', 'token', false);
  expect(serviceRequestDetailState('request', 'b', 'token', false).key).not.toBe(first.key);
  expect(serviceRequestDetailState('request', 'a', 'refreshed', false)).toEqual(first);
});
it('does not fetch before restore or for missing links and signed-out users', () => {
  expect(serviceRequestDetailState('request', undefined, null, true).state).toBe('loading');
  expect(serviceRequestDetailState('request', undefined, null, false).state).toBe('sign-in');
  expect(serviceRequestDetailState(undefined, 'a', 'token', false).state).toBe('invalid');
});
