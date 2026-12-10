export function countProductListFilters(categoryId: string, filters: {
  city: string;
  minPrice?: number;
  maxPrice?: number;
  hasPromotion: boolean;
  sort: string;
}) {
  return [Boolean(categoryId), Boolean(filters.city), filters.minPrice !== undefined,
    filters.maxPrice !== undefined, filters.hasPromotion, filters.sort !== 'newest'].filter(Boolean).length;
}
