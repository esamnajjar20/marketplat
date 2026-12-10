import { expect, it } from 'vitest';
import { openRequestListKey } from '../open-request-list-key';

it('keeps different query and city filters distinct when either contains a pipe', () => {
  expect(openRequestListKey('أ|ب', 'ج', '', 'newest')).not.toBe(openRequestListKey('أ', 'ب|ج', '', 'newest'));
});
