import { describe, expect, it } from 'vitest';
import { countProductListFilters } from '../product-list-filter-count';

const defaults = { city: '', hasPromotion: false, sort: 'newest' };
describe('product filter count', () => {
  it('counts zero as an applied price bound', () => {
    expect(countProductListFilters('', { ...defaults, minPrice: 0 })).toBe(1);
    expect(countProductListFilters('', { ...defaults, maxPrice: 0 })).toBe(1);
  });
  it('ignores default sort and counts category, city, promotion and custom sort', () => {
    expect(countProductListFilters('', defaults)).toBe(0);
    expect(countProductListFilters('category', { ...defaults, city: 'غزة', hasPromotion: true, sort: 'views' })).toBe(4);
  });
});
