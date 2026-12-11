/**
 * VISUAL-BATCH7-05: two saved searches with the same label AND the same
 * filters are the same search saved twice (double submit / retry). One
 * canonical key for both the render-time collapse (SavedSearchesList) and
 * the create-time guard (SaveSearchButton).
 */

type FilterBag = Record<string, unknown>;

function canonicalFilters(filters: FilterBag): string {
  const clean: FilterBag = {};
  for (const key of Object.keys(filters).sort()) {
    const value = filters[key];
    if (value === undefined || value === null || value === '') continue;
    clean[key] = value;
  }
  return JSON.stringify(clean);
}

export function savedSearchDedupeKey(label: string, filters: FilterBag): string {
  return `${label.trim().toLowerCase()}|${canonicalFilters(filters)}`;
}
