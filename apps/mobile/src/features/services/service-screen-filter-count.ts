export function serviceFilterCount(filters: {
  serviceTypeId: string;
  categoryId: string;
  city: string;
  serviceLocation: string;
  minPrice?: number;
  maxPrice?: number;
  sort: string;
  attributeFilters: Readonly<Record<string, unknown>>;
}): number {
  return [
    Boolean(filters.serviceTypeId), Boolean(filters.categoryId), Boolean(filters.city),
    Boolean(filters.serviceLocation), filters.minPrice !== undefined, filters.maxPrice !== undefined,
    filters.sort !== 'newest',
  ].filter(Boolean).length + Object.keys(filters.attributeFilters).length;
}
