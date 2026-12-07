/**
 * Structural types for the Go search bridge (goSearch.ts, searchShadow.ts).
 *
 * shared/ must not import from modules/ (docs/ARCHITECTURE.md, enforced by
 * lint and tests/unit/architecture.test.ts). The search module's own
 * SearchQuery and UnifiedSearchResponse already satisfy these shapes, so
 * callers in modules/discovery/search keep passing them unchanged.
 * Type-only: no runtime change.
 */

/** The search filters the Go search handler understands. */
export interface GoSearchQueryInput {
  q?: string;
  city?: string;
  type?: string;
  categoryId?: string;
  minPrice?: number;
  maxPrice?: number;
  condition?: string;
  sort?: string;
  page?: number;
  limit?: number;
  lat?: number;
  lng?: number;
  radius?: number;
}

/** The part of the served Express response the shadow comparison reads. */
export interface ServedSearchSummary {
  results: ReadonlyArray<{ type: string; id: string }>;
  pagination: { total: number };
}
