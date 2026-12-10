import { normalizePriceRange } from '@/lib/browseSearchParams';
import type { SearchQuery, SearchSort, SearchType } from '@/types/search.types';

/**
 * Server-side parsing of /search's URL params into a SearchQuery.
 *
 * type/sort are checked against the same allow-lists the backend enforces
 * (apps/api search.types.ts SEARCH_TYPES / SEARCH_SORT_OPTIONS) instead of
 * being cast through, so a hand-edited URL falls back to the defaults
 * rather than sending a value the API would reject with a 400.
 */
export const ALLOWED_SEARCH_TYPES = ['all', 'ads', 'products', 'stores', 'services'] as const satisfies readonly SearchType[];
export const ALLOWED_SEARCH_SORTS = ['relevance', 'rating', 'newest', 'views', 'price_asc', 'price_desc', 'distance'] as const satisfies readonly SearchSort[];

function allowListed<T extends string>(value: string | undefined, allowed: readonly T[], fallback: T): T {
  return value !== undefined && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function finiteNumber(value: string | undefined): number | undefined {
  if (!value || value.trim() === '') return undefined;
  const parsed = Number(value.trim());
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function makeSearchQuery(raw: Record<string, string | string[] | undefined>): SearchQuery {
  const type = allowListed(first(raw.type), ALLOWED_SEARCH_TYPES, 'all');
  const q = first(raw.q);
  const city = first(raw.city);
  const categoryId = first(raw.categoryId);
  const condition = type === 'ads'
    ? (['NEW', 'USED', 'REFURBISHED'] as const).find((c) => c === first(raw.condition))
    : undefined;
  const sort = allowListed(first(raw.sort), ALLOWED_SEARCH_SORTS, 'relevance');
  const rawLat = finiteNumber(first(raw.lat));
  const rawLng = finiteNumber(first(raw.lng));
  // The backend requires coordinates as a pair. Ignore a malformed half-pair
  // rather than sending a request that can only fail validation.
  const hasCoordinates = rawLat !== undefined && rawLng !== undefined;
  const radiusValue = finiteNumber(first(raw.radius));

  const { minPrice, maxPrice } = normalizePriceRange(finiteNumber(first(raw.minPrice)), finiteNumber(first(raw.maxPrice)));

  return {
    q,
    city,
    type,
    categoryId,
    minPrice,
    maxPrice,
    condition,
    sort: hasCoordinates && (sort === 'relevance' || sort === 'distance') ? 'distance' : sort,
    ...(hasCoordinates ? { lat: rawLat, lng: rawLng } : {}),
    radius: radiusValue,
  };
}
