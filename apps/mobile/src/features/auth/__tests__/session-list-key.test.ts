import { expect, it } from 'vitest';
import { sessionListKey } from '../session-list-key';
it('isolates device lists between users and from the signed-out screen', () => {
  expect(new Set([sessionListKey('first'), sessionListKey('second'), sessionListKey(undefined)]).size).toBe(3);
});
