import { conditions, sorts, types, type SearchFilters } from '@/features/discovery/search-options';

/** وسم فلتر نشط قابل للإزالة فوق النتائج (نمط OLX: الفلاتر المطبّقة تبقى مرئية). */
export type ActiveFilterTag = {
  key: 'type' | 'sort' | 'city' | 'price' | 'condition' | 'category';
  label: string;
};

const labelOf = (options: readonly { label: string; value: string }[], value: string) =>
  options.find((entry) => entry.value === value)?.label;

/**
 * الفلاتر المطبّقة فعلًا (submittedFilters) كقائمة وسوم مقروءة.
 * الترتيب ثابت: النوع، الترتيب، المدينة، السعر، الحالة، التصنيف.
 */
export function activeFilterTags(filters: SearchFilters, categoryName?: string): ActiveFilterTag[] {
  const tags: ActiveFilterTag[] = [];
  if (filters.type !== 'all') {
    tags.push({ key: 'type', label: labelOf(types, filters.type) ?? filters.type });
  }
  if (filters.sort !== 'relevance') {
    tags.push({ key: 'sort', label: `ترتيب: ${labelOf(sorts, filters.sort) ?? filters.sort}` });
  }
  const city = filters.city.trim();
  if (city) tags.push({ key: 'city', label: `المدينة: ${city}` });
  const min = filters.minPrice.trim();
  const max = filters.maxPrice.trim();
  if (min && max) tags.push({ key: 'price', label: `السعر: ${min} - ${max}` });
  else if (min) tags.push({ key: 'price', label: `السعر من ${min}` });
  else if (max) tags.push({ key: 'price', label: `السعر حتى ${max}` });
  if (filters.condition) {
    tags.push({ key: 'condition', label: labelOf(conditions, filters.condition) ?? filters.condition });
  }
  if (filters.categoryId) {
    tags.push({ key: 'category', label: categoryName ? `التصنيف: ${categoryName}` : 'تصنيف محدد' });
  }
  return tags;
}

export function withoutFilter(filters: SearchFilters, key: ActiveFilterTag['key']): SearchFilters {
  switch (key) {
    case 'type': return { ...filters, type: 'all', categoryId: '', condition: '' };
    case 'sort': return { ...filters, sort: 'relevance' };
    case 'city': return { ...filters, city: '' };
    case 'price': return { ...filters, minPrice: '', maxPrice: '' };
    case 'condition': return { ...filters, condition: '' };
    case 'category': return { ...filters, categoryId: '' };
  }
}

export function hasSearchCriterion(filters: SearchFilters): boolean {
  return Boolean(filters.query.trim() || filters.type !== 'all' || filters.city.trim() ||
    filters.minPrice.trim() || filters.maxPrice.trim());
}

/** إكمال محلي من العبارات السابقة، لا من نتائج البحث أو بيانات الرواج. */
export function suggestRecentSearches(query: string, entries: readonly { filters: SearchFilters }[]): string[] {
  const normalize = (text: string) => text.trim().toLowerCase().normalize('NFC');
  const prefix = normalize(query);
  if (prefix.length < 2) return [];
  const matches = new Map<string, string>();
  for (const { filters } of entries) {
    const value = filters.query.trim();
    const key = normalize(value);
    if (key !== prefix && key.startsWith(prefix) && !matches.has(key)) matches.set(key, value);
    if (matches.size === 4) break;
  }
  return [...matches.values()];
}
