/**
 * __tests__/unit/lib/progressiveRadius.test.ts
 * Gaza-tuned progressive search radius: the ladder itself and its labels.
 */
import { describe, it, expect } from 'vitest';
import {
  PROGRESSIVE_RADIUS_KM,
  MIN_RESULTS_ACCEPT,
  formatRadiusLabel,
} from '@/lib/progressiveRadius';

describe('PROGRESSIVE_RADIUS_KM', () => {
  it('is the documented 1 → 3 → 7 → 15 → 40 ladder', () => {
    expect([...PROGRESSIVE_RADIUS_KM]).toEqual([1, 3, 7, 15, 40]);
  });

  it('stays strictly increasing and within the API maximum of 100', () => {
    const values = [...PROGRESSIVE_RADIUS_KM];
    for (let i = 1; i < values.length; i += 1) {
      expect(values[i]).toBeGreaterThan(values[i - 1]);
    }
    expect(Math.max(...values)).toBeLessThanOrEqual(100);
  });

  it('accepts a single result as enough to stop widening', () => {
    expect(MIN_RESULTS_ACCEPT).toBe(1);
  });
});

describe('formatRadiusLabel', () => {
  it('labels sub-40 km radii with the exact distance', () => {
    expect(formatRadiusLabel(1)).toBe('ضمن 1 كم');
    expect(formatRadiusLabel(7)).toBe('ضمن 7 كم');
    expect(formatRadiusLabel(15)).toBe('ضمن 15 كم');
    expect(formatRadiusLabel(39)).toBe('ضمن 39 كم');
  });

  it('labels 40 km and beyond as a wide range', () => {
    expect(formatRadiusLabel(40)).toBe('نطاق واسع');
    expect(formatRadiusLabel(100)).toBe('نطاق واسع');
  });
});
