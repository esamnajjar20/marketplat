import { logger } from '../observability/logger';
import { getGoWorkerBaseUrl, getGoWorkerToken } from './goWorkerConfig';
import { compareRailIds, type ShadowCompareResult } from './recommendationsShadow';
import type { SearchQuery } from '../../modules/discovery/search/search.validation';
import type { UnifiedSearchResponse } from '../../modules/discovery/search/search.types';

/**
 * Item 14 PR A — shadow mode for unified search (GET /api/v1/search).
 *
 * When GO_WORKER_SEARCH_SHADOW=true, the search service fires this AFTER
 * the Express response is built (cache-build path only — a cache HIT
 * never re-enters buildSearchResponse, which is the intended sampling):
 * the Go search handler (POST /internal/search/query) recomputes the
 * same UNION ALL query and the ordered-ID comparison plus both sides'
 * timings are logged. The user's response is never affected — the Go
 * result is compared, not served. Cutover is item 14 PR B behind its own
 * flag, only after shadow logs are clean.
 *
 * The query TEXT is never logged (queries can carry personal intent);
 * only a hash and the structured filters appear in the log line.
 */
export function isSearchShadowEnabled(): boolean {
  return process.env.GO_WORKER_SEARCH_SHADOW?.trim() === 'true';
}

interface GoSearchResponse {
  rows?: Array<{ id?: unknown; type?: unknown }> | null;
  total?: unknown;
  durationMs?: unknown;
}

/** Composite keys avoid an id collision between entity types. */
const compositeKey = (type: string, id: string): string => `${type}:${id}`;

export async function runSearchShadow(input: {
  query: SearchQuery;
  served: UnifiedSearchResponse;
  expressDurationMs: number;
}): Promise<void> {
  if (!isSearchShadowEnabled()) return;
  const baseUrl = getGoWorkerBaseUrl();
  const token = getGoWorkerToken();
  if (!baseUrl || !token) {
    logger.warn('[search-shadow] enabled but Go worker URL/token missing');
    return;
  }
  const { query } = input;
  const started = Date.now();
  try {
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
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) {
      logger.warn('[search-shadow] Go search rejected', { status: response.status });
      return;
    }
    const body = (await response.json()) as GoSearchResponse;
    if (!Array.isArray(body.rows)) {
      logger.warn('[search-shadow] Go search returned an invalid payload');
      return;
    }
    const goKeys = body.rows
      .filter(
        (row): row is { id: string; type: string } =>
          typeof row?.id === 'string' && typeof row?.type === 'string'
      )
      .map(row => compositeKey(row.type, row.id));
    const servedKeys = input.served.results.map(row => compositeKey(row.type, row.id));
    const comparison: ShadowCompareResult = compareRailIds(servedKeys, goKeys);
    logger.info('[search-shadow] comparison', {
      ...comparison,
      servedTotal: input.served.pagination.total,
      goTotal: typeof body.total === 'number' ? body.total : null,
      queryShape: {
        hasText: Boolean(query.q?.trim()),
        textLength: query.q?.trim().length ?? 0,
        type: query.type ?? 'all',
        sort: query.sort ?? 'relevance',
        hasCity: Boolean(query.city),
        hasCategory: Boolean(query.categoryId),
        hasPriceBand: query.minPrice !== undefined || query.maxPrice !== undefined,
        hasCondition: Boolean(query.condition),
        geo: query.lat !== undefined,
        page: query.page ?? 1,
        limit: query.limit ?? 20,
      },
      shadowRoundTripMs: Date.now() - started,
      goDurationMs: typeof body.durationMs === 'number' ? body.durationMs : null,
      expressDurationMs: input.expressDurationMs,
    });
  } catch (error) {
    logger.warn('[search-shadow] Go search unreachable', { error });
  }
}
