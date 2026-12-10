import { describe, expect, it } from 'vitest';
import { serviceFilterCount } from '../service-screen-filter-count';

const defaults = { serviceTypeId: '', categoryId: '', city: '', serviceLocation: '', sort: 'newest', attributeFilters: {} };

describe('service list active filters', () => {
  it('does not count unset prices', () => expect(serviceFilterCount(defaults)).toBe(0));
  it('counts zero bounds and false attributes as active', () => {
    expect(serviceFilterCount({ ...defaults, minPrice: 0, maxPrice: 0, attributeFilters: { remote: false } })).toBe(3);
  });
});
