import { getGoWorkerBaseUrl, getGoWorkerToken } from './goWorkerConfig';
import type { SearchQuery } from '../../modules/discovery/search/search.validation';

/**
 * Item 14 PR B — Go-first cutover for unified search (GET /api/v1/search).
 *
 * When GO_WORKER_SEARCH_ENABLED=true, the search service asks the Go
 * search handler (the same /internal/search/query endpoint the shadow
 * exercises) for the ranked page of result IDs plus the exact total,
 * then hydrates full rows by ID through search.repository's own UNION
 * branches — serialization stays byte-identical to the Express path.
 * ANY failure throws here and the caller falls back to the Express
 * repository instantly. Rollback: flip the env flag off.
 */
export function isGoSearchEnabled(): boolean {
  return process.env.GO_WORKER_SEARCH_ENABLED?.trim() === 'true';
}

const GO_SEARCH_TIMEOUT_MS = 3_000;

export interface GoSearchRow {
  id: string;
  type: 'ad' | 'product' | 'store' | 'service';
}

export interface GoSearchPage {
  rows: GoSearchRow[];
  total: number;
}

export async function fetchGoSearch(query: SearchQuery): Promise<GoSearchPage> {
  const baseUrl = getGoWorkerBaseUrl();
  const token = getGoWorkerToken();
  if (!baseUrl || !token) {
    throw new Error('Go worker URL/token missing');
  }
  const response = await fetch(`${baseUrl}/internal/search/query`, {
    method: 'POST',
    redirect: 'error',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      q: query.q ?? '',
      city: query.city ?? '',
      type: query.type ?? 'all',
      categoryId: query.categoryId ?? '',
      minPrice: query.minPrice ?? null,
      maxPrice: query.maxPrice ?? null,
      condition: query.condition ?? '',
      sort: query.sort ?? 'relevance',
      page: query.page ?? 1,
      limit: query.limit ?? 20,
      lat: query.lat ?? null,
      lng: query.lng ?? null,
      radius: query.radius ?? 10,
    }),
    signal: AbortSignal.timeout(GO_SEARCH_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`Go search rejected: ${response.status}`);
  }
  const body = (await response.json()) as { rows?: unknown; total?: unknown };
  if (
    !Array.isArray(body.rows) ||
    !body.rows.every(
      row =>
        row &&
        typeof row === 'object' &&
        typeof (row as { id?: unknown }).id === 'string' &&
        typeof (row as { type?: unknown }).type === 'string'
    ) ||
    typeof body.total !== 'number'
  ) {
    throw new Error('Go search returned an invalid payload');
  }
  return { rows: body.rows as GoSearchRow[], total: body.total };
}
