import { expect, it } from 'vitest';
import { savedSearchCategoryLabel } from '../saved-search-category-label';

it('uses the category name and never exposes an unresolved ID', () => {
  expect(savedSearchCategoryLabel('abc', { abc: 'هواتف' })).toBe('هواتف');
  expect(savedSearchCategoryLabel('abc', {})).toBe('محدد');
  expect(savedSearchCategoryLabel('constructor', {})).toBe('محدد');
});
