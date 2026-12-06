/**
 * __tests__/unit/lib/listLimits.test.ts
 */
import { describe, it, expect } from 'vitest';
import { homeSectionLimit } from '@/lib/listLimits';

describe('homeSectionLimit', () => {
  it('returns the normal limit by default', () => {
    expect(homeSectionLimit()).toBe(8);
    expect(homeSectionLimit(10, 3)).toBe(10);
  });

  it('returns the saver limit when data saver is enabled', () => {
    expect(homeSectionLimit(8, 4, true)).toBe(4);
  });

  it('keeps the normal limit when the flag is explicitly off', () => {
    expect(homeSectionLimit(6, 2, false)).toBe(6);
  });
});
