import { describe, expect, it } from 'vitest';
import { getBrowseEnum, getBrowseNonNegativeNumber } from '@/lib/browseSearchParams';

describe('getBrowseEnum', () => {
  const allowed = ['createdAt', 'price', 'views'] as const;
  it('returns an allowed value', () => {
    expect(getBrowseEnum({ sortBy: 'price' }, 'sortBy', allowed)).toBe('price');
  });
  it('drops unknown or missing values so callers fall back to their default', () => {
    expect(getBrowseEnum({ sortBy: 'bogus' }, 'sortBy', allowed)).toBeUndefined();
    expect(getBrowseEnum({}, 'sortBy', allowed)).toBeUndefined();
  });
  it('uses the first value of a repeated key', () => {
    expect(getBrowseEnum({ sortBy: ['views', 'x'] }, 'sortBy', allowed)).toBe('views');
  });
});

describe('getBrowseNonNegativeNumber', () => {
  it('accepts zero and positive numbers', () => {
    expect(getBrowseNonNegativeNumber({ minPrice: '0' }, 'minPrice')).toBe(0);
    expect(getBrowseNonNegativeNumber({ minPrice: '25.5' }, 'minPrice')).toBe(25.5);
  });
  it('drops negative and non-numeric values', () => {
    expect(getBrowseNonNegativeNumber({ minPrice: '-5' }, 'minPrice')).toBeUndefined();
    expect(getBrowseNonNegativeNumber({ minPrice: 'abc' }, 'minPrice')).toBeUndefined();
  });
});
