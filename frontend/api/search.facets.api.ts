/**
 * Facets API client.
 * Merge into frontend/api/search.api.ts as searchApi.facets
 */

import type { SearchQuery } from '@/types/search.types';

export interface FacetBucket {
  value: string;
  label: string;
  count: number;
}

export interface SearchFacetsResponse {
  cities: FacetBucket[];
  categories: FacetBucket[];
  conditions: FacetBucket[];
  priceRanges: FacetBucket[];
  total: number;
}

/** Params accepted by GET /search/facets (subset of SearchQuery). */
export type SearchFacetsParams = Pick<
  SearchQuery,
  | 'q'
  | 'city'
  | 'type'
  | 'categoryId'
  | 'minPrice'
  | 'maxPrice'
  | 'condition'
  | 'lat'
  | 'lng'
  | 'radius'
>;



/** Suggested merge into search.api.ts:
 *
 *  facets: searchFacetsApi.facets,
 */
