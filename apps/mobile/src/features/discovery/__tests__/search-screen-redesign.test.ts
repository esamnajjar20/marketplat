import { describe, expect, it } from 'vitest';
import { activeFilterTags, hasSearchCriterion, suggestRecentSearches, withoutFilter } from '@/components/search/active-filter-tags';
import type { SearchFilters } from '@/features/discovery/search-options';

const base: SearchFilters = {
  query: '', type: 'all', sort: 'relevance', city: '', categoryId: '', minPrice: '', maxPrice: '', condition: '',
};

describe('activeFilterTags', () => {
  it('لا وسوم عند الفلاتر الافتراضية', () => {
    expect(activeFilterTags(base)).toEqual([]);
  });

  it('يترجم النوع والترتيب والحالة إلى تسميات عربية', () => {
    const tags = activeFilterTags({ ...base, type: 'ads', sort: 'price_asc', condition: 'NEW' });
    expect(tags.map((t) => t.key)).toEqual(['type', 'sort', 'condition']);
    expect(tags[0].label).toBe('إعلانات');
    expect(tags[1].label).toBe('ترتيب: السعر الأقل');
    expect(tags[2].label).toBe('جديد');
  });

  it('يلخّص المدينة ونطاق السعر بكل الصيغ', () => {
    expect(activeFilterTags({ ...base, city: ' غزة ' })).toEqual([{ key: 'city', label: 'المدينة: غزة' }]);
    expect(activeFilterTags({ ...base, minPrice: '10', maxPrice: '50' })[0].label).toBe('السعر: 10 - 50');
    expect(activeFilterTags({ ...base, minPrice: '10' })[0].label).toBe('السعر من 10');
    expect(activeFilterTags({ ...base, maxPrice: '50' })[0].label).toBe('السعر حتى 50');
  });

  it('يسمّي التصنيف عند توفر الاسم ويتحفظ عند غيابه', () => {
    expect(activeFilterTags({ ...base, categoryId: 'c1' }, 'هواتف')[0].label).toBe('التصنيف: هواتف');
    expect(activeFilterTags({ ...base, categoryId: 'c1' })[0].label).toBe('تصنيف محدد');
  });

  it('يحافظ على ترتيب الوسوم الثابت', () => {
    const tags = activeFilterTags({ ...base, categoryId: 'c', city: 'رفح', type: 'products', sort: 'newest', minPrice: '1' });
    expect(tags.map((t) => t.key)).toEqual(['type', 'sort', 'city', 'price', 'category']);
  });
});

describe('withoutFilter', () => {
  it('removes the result type and its dependent filters without changing the applied query or city', () => {
    const applied: SearchFilters = { ...base, type: 'ads', condition: 'NEW', categoryId: 'c1', query: 'هاتف', city: 'غزة' };
    expect(withoutFilter(applied, 'type')).toEqual({ ...base, query: 'هاتف', city: 'غزة' });
    expect(applied.categoryId).toBe('c1');
  });

  it('clears both price bounds and keeps other applied filters', () => {
    expect(withoutFilter({ ...base, minPrice: '1', maxPrice: '8', city: 'غزة' }, 'price')).toEqual({ ...base, city: 'غزة' });
  });

  it('returns to discovery when the last criterion is removed, even if a sort still exists', () => {
    expect(hasSearchCriterion(withoutFilter({ ...base, city: 'غزة', sort: 'newest' }, 'city'))).toBe(false);
    expect(hasSearchCriterion({ ...base, type: 'products' })).toBe(true);
    expect(hasSearchCriterion({ ...base, minPrice: '0' })).toBe(true);
  });
});

describe('suggestRecentSearches', () => {
  const entry = (query: string) => ({ filters: { ...base, query } });

  it('keeps prefix matches in recency order, omits exact matches, and ignores duplicates', () => {
    expect(suggestRecentSearches(' ها ', ['هاتف', 'حاسوب', ' هاتف ', 'ها', 'هاتف مستعمل'].map(entry))).toEqual(['هاتف', 'هاتف مستعمل']);
  });

  it('does not suggest for a single letter and limits results to four', () => {
    const history = ['هاتف 1', 'هاتف 2', 'هاتف 3', 'هاتف 4', 'هاتف 5'].map(entry);
    expect(suggestRecentSearches('ه', history)).toEqual([]);
    expect(suggestRecentSearches('هاتف', history)).toHaveLength(4);
  });
});
