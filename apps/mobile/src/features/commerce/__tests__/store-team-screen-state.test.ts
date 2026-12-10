import { describe, expect, it } from 'vitest';
import { storeTeamScreenState } from '../store-team-screen-state';

describe('store team screen identity', () => {
  it('separates owners on the same route and stores for the same owner', () => {
    const first = storeTeamScreenState('a', true, false, 'one');
    expect(storeTeamScreenState('b', true, false, 'one').key).not.toBe(first.key);
    expect(storeTeamScreenState('a', true, false, 'two').key).not.toBe(first.key);
  });
  it('does not mount team controls while restoring or without a signed-in user', () => {
    expect(storeTeamScreenState('a', true, true, 'one').state).toBe('loading');
    expect(storeTeamScreenState(undefined, true, false, 'one').state).toBe('sign-in');
    expect(storeTeamScreenState('a', true, false, 'one').state).toBe('team');
  });
});
