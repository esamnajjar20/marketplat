import { createHash } from 'node:crypto';
import { cacheRedis as redis } from '../../../config/redis';
import { logger } from '../../../shared/observability/logger';
import { buildPaginationMeta } from '../../../shared/http/pagination';
import { searchRepository } from './search.repository';
import { SearchQuery, SearchSuggestionsQuery } from './search.validation';
import { RawSearchRow, SearchResult, UnifiedSearchResponse } from './search.types';
import { analyzeSearchQuery } from '../../../shared/search/searchQueryIntelligence';
import { runSearchShadow } from '../../../shared/go-worker/searchShadow';
import { fetchGoSearch, isGoSearchEnabled } from '../../../shared/go-worker/goSearch';
import { CACHE_POLICY } from '../../../shared/cache/cachePolicy';
import { guardedCache, withCacheTimeout } from '../../../shared/resilience/cacheGuard';
import { cacheMetrics } from '../../../shared/cache/cacheMetrics';

/** المسافات غير المنطقية (مثل ~20015 = π×6371 من clamp لـ acos) تُعامل كـ null. */
function sanitizeDistanceKm(value: number | null | undefined): number | null {
  if (value == null) return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 500) return null;
  return n;
}

const SUGGESTIONS_CACHE_POLICY = CACHE_POLICY.server.searchSuggestions;
const SEARCH_RESULTS_CACHE_POLICY = CACHE_POLICY.server.searchResults;
const SUGGESTIONS_TTL = SUGGESTIONS_CACHE_POLICY.redisTtlSec;
const SUGGESTIONS_LIMIT = SUGGESTIONS_CACHE_POLICY.limit;
const _suggestL1 = new Map<string, { at: number; value: string[] }>();
const SUGGEST_L1_MS = SUGGESTIONS_CACHE_POLICY.l1TtlMs;
const SEARCH_RESULTS_L1_MS = SEARCH_RESULTS_CACHE_POLICY.l1TtlMs;
const SEARCH_RESULTS_TTL_SECONDS = SEARCH_RESULTS_CACHE_POLICY.redisTtlSec;
const SEARCH_RESULTS_MAX_L1_ENTRIES = SEARCH_RESULTS_CACHE_POLICY.l1MaxEntries;
type SearchCacheEntry = { at: number; value: UnifiedSearchResponse };
const _searchResultsL1 = new Map<string, SearchCacheEntry>();
const _searchResultsInFlight = new Map<string, Promise<UnifiedSearchResponse>>();

const searchResultsCacheKey = (query: SearchQuery): string =>
  `search:results:v1:${createHash('sha256').update(JSON.stringify(query)).digest('hex')}`;

function isSearchResultsCacheable(query: SearchQuery): boolean {
  const text = query.q?.trim();
  // Do not cache high-cardinality long-tail searches or exact coordinate
  // queries. Public browse and short text searches are bounded and already
  // have a short HTTP cache policy; this server cache only absorbs bursts.
  return (
    query.lat === undefined &&
    (!text || text.length <= CACHE_POLICY.publicLive.server.maxCacheableSearchTextLength)
  );
}

function isUnifiedSearchResponse(value: unknown): value is UnifiedSearchResponse {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<UnifiedSearchResponse>;
  return (
    Array.isArray(candidate.results) &&
    Boolean(candidate.pagination && typeof candidate.pagination === 'object')
  );
}

function writeSearchResultsL1(key: string, value: UnifiedSearchResponse): void {
  _searchResultsL1.delete(key);
  _searchResultsL1.set(key, { at: Date.now(), value });
  while (_searchResultsL1.size > SEARCH_RESULTS_MAX_L1_ENTRIES) {
    const oldest = _searchResultsL1.keys().next().value;
    if (!oldest) break;
    _searchResultsL1.delete(oldest);
  }
}


const suggestionsCacheKey = (q: string): string =>
  // Lowercased so "iPhone" and "iphone" share a cache entry — the
  // underlying ILIKE match is already case-insensitive, the cache key
  // should be too, or it silently fragments into near-duplicate entries.
  `search:suggestions:${q.trim().toLowerCase()}`;

// Normalizes one raw UNION row (see search.repository.ts's RawSearchRow)
// into the entity-agnostic shape the frontend actually consumes. This
// is the single place that "type doesn't matter after this" becomes
// true — everything upstream still has to know which entity it's
// touching, everything downstream of here doesn't.
const normalizeRow = (row: RawSearchRow): SearchResult => ({
  id: row.id,
  type: row.type,
  title: row.title,
  description: row.description,
  image: row.image,
  city: row.city,
  rating: row.rating,
  views: row.views,
  price: row.price,
  seller: {
    id: row.seller_id,
    name: row.seller_name,
    verified: row.seller_verified,
    // see SearchResultSeller.type's own comment in
    // search.types.ts — carries through the entity kind computed per
    // branch in search.repository.ts's SELECT list.
    type: row.seller_type,
  },
  url: searchRepository.buildUrl(row.type, row.url_id),
  createdAt: row.created_at.toISOString(),
  distanceKm: sanitizeDistanceKm(row.distance_km),
  latitude: row.latitude != null ? Number(row.latitude) : null,
  longitude: row.longitude != null ? Number(row.longitude) : null,
});

async function buildSearchResponse(
  query: SearchQuery,
  cacheKey: string | null
): Promise<UnifiedSearchResponse> {
  if (cacheKey) cacheMetrics.record('search:results', 'miss');
  else cacheMetrics.record('search:results', 'bypass');
  // analyze once, pass preferredTypes
  // into the repository so the boost is applied in the SQL ORDER BY
  // CASE — before OFFSET/LIMIT. The previous version re-sorted the
  // already-paginated page in JS, which meant a preferred-type match
  // on page 2 could never outrank a non-preferred match on page 1:
  // the entire feature only reordered items within whatever page the
  // user happened to be looking at.
  //
  // Only computed when there's an actual query string (a pure browse
  // with no q has no intent to detect) and only for relevance sort
  // (explicit newest/rating/views/distance must not be overridden).
  const sort = query.sort ?? 'relevance';
  const preferredTypes =
    sort === 'relevance' && query.q?.trim() ? analyzeSearchQuery(query.q).preferredTypes : [];

  const databaseStartedAt = Date.now();
  // Item 14 PR B: Go-first cutover. Go ranks the page (same handler the
  // shadow validated), Express hydrates full rows by ID through the same
  // UNION branches — normalizeRow and the response shape stay
  // byte-identical. ANY Go failure falls back to the Express repository
  // instantly. Rollback: flip the env flag off.
  let rows: RawSearchRow[];
  let total: number;
  if (isGoSearchEnabled()) {
    try {
      const goPage = await fetchGoSearch(query);
      const idsByType = { ads: [] as string[], products: [] as string[], stores: [] as string[], services: [] as string[] };
      for (const row of goPage.rows) {
        const bucket =
          row.type === 'ad'
            ? idsByType.ads
            : row.type === 'product'
              ? idsByType.products
              : row.type === 'store'
                ? idsByType.stores
                : idsByType.services;
        bucket.push(row.id);
      }
      const hydrated = await searchRepository.fetchRowsByIds(idsByType);
      const byKey = new Map(hydrated.map(row => [`${row.type}:${row.id}`, row]));
      rows = goPage.rows.flatMap(goRow => {
        const row = byKey.get(`${goRow.type}:${goRow.id}`);
        return row ? [row] : [];
      });
      total = goPage.total;
    } catch (err) {
      logger.warn('[search] Go engine unavailable, serving Express engine', { err });
      ({ rows, total } = await searchRepository.search(query, preferredTypes));
    }
  } else {
    ({ rows, total } = await searchRepository.search(query, preferredTypes));
  }
  cacheMetrics.observeDuration(
    'search:results',
    cacheKey ? 'miss' : 'bypass',
    (Date.now() - databaseStartedAt) / 1000
  );
  const page = query.page ?? 1;
  const limit = query.limit ?? 20;

  const results = rows.map(normalizeRow);

  const response: UnifiedSearchResponse = {
    results,
    pagination: buildPaginationMeta(total, page, limit),
  };

  // Item 14 PR A shadow: AFTER the response is built, compare the served
  // page against the Go search handler. Only runs on a cache build (a
  // HIT never re-enters this function), fire-and-forget — see
  // searchShadow.ts.
  void runSearchShadow({
    query,
    served: response,
    expressDurationMs: Date.now() - databaseStartedAt,
  });

  if (cacheKey) {
    writeSearchResultsL1(cacheKey, response);
    // Never make the result depend on Redis availability or wait for cache
    // writes on the request path. Five-second shared TTL complements, rather
    // than replaces, the existing short public HTTP cache.
    void withCacheTimeout(() => redis.setex(cacheKey, SEARCH_RESULTS_TTL_SECONDS, JSON.stringify(response)))
      .then(() => cacheMetrics.record('search:results', 'refresh_ok'))
      .catch(() => {
        cacheMetrics.record('search:results', 'refresh_fail');
        logger.warn('Search results cache write failed; serving database result');
      });
  }

  return response;
}

export const searchService = {
  search: async (query: SearchQuery): Promise<UnifiedSearchResponse> => {
    const cacheable = isSearchResultsCacheable(query);
    const cacheKey = cacheable ? searchResultsCacheKey(query) : null;
    if (cacheKey) {
      const local = _searchResultsL1.get(cacheKey);
      if (local) {
        if (Date.now() - local.at < SEARCH_RESULTS_L1_MS) {
          cacheMetrics.record('search:results', 'hit');
          _searchResultsL1.delete(cacheKey);
          _searchResultsL1.set(cacheKey, local);
          return local.value;
        }
        _searchResultsL1.delete(cacheKey);
      }

      try {
        const cached = await guardedCache(() => redis.get(cacheKey));
        if (cached) {
          const parsed: unknown = JSON.parse(cached);
          if (isUnifiedSearchResponse(parsed)) {
            cacheMetrics.record('search:results', 'hit');
            writeSearchResultsL1(cacheKey, parsed);
            return parsed;
          }
        }
      } catch {
        // Search is always available from PostgreSQL; cache failure is a miss.
      }

      // A parallel request may have populated L1 while this request was
      // waiting on Redis. Recheck before starting another expensive union.
      const warmed = _searchResultsL1.get(cacheKey);
      if (warmed && Date.now() - warmed.at < SEARCH_RESULTS_L1_MS) {
        cacheMetrics.record('search:results', 'hit');
        _searchResultsL1.delete(cacheKey);
        _searchResultsL1.set(cacheKey, warmed);
        return warmed.value;
      }
      if (warmed) _searchResultsL1.delete(cacheKey);

      const existing = _searchResultsInFlight.get(cacheKey);
      if (existing) {
        cacheMetrics.record('search:results', 'lock_skip');
        return existing;
      }

      const pending = buildSearchResponse(query, cacheKey);
      _searchResultsInFlight.set(cacheKey, pending);
      try {
        return await pending;
      } finally {
        if (_searchResultsInFlight.get(cacheKey) === pending) {
          _searchResultsInFlight.delete(cacheKey);
        }
      }
    }

    return buildSearchResponse(query, null);
  },

  // P-04-style Redis cache (same read-through pattern as
  // categoriesService.getCategories) — autocomplete fires on every
  // keystroke, so a cache hit here matters far more than on a typical
  // list endpoint. Failures fall through to the DB rather than erroring,
  // same "cache miss is acceptable" convention as categories.service.ts.
  suggest: async (query: SearchSuggestionsQuery): Promise<string[]> => {
    const cacheKey = suggestionsCacheKey(query.q);

    // same LRU touch as userCache.ts / unread
    // NotificationsCache.ts. Without it, the eviction on `_suggestL1.size
    // > 500` below is FIFO — a hot prefix that was inserted early gets
    // evicted before a cold one inserted moments later. Under any
    // realistic autocomplete traffic the same small set of prefixes
    // (the top brands/categories typed repeatedly) is what actually
    // benefits from L1, and those are exactly what a FIFO policy
    // throws away first. Also cleans up expired entries on read here
    // rather than leaving them to occupy a slot until the size cap
    // forces a delete of a possibly-fresher entry.
    const l1 = _suggestL1.get(cacheKey);
    if (l1) {
      if (Date.now() - l1.at < SUGGEST_L1_MS) {
        _suggestL1.delete(cacheKey);
        _suggestL1.set(cacheKey, l1);
        return l1.value;
      }
      _suggestL1.delete(cacheKey);
    }

    try {
      const cached = await guardedCache(() => redis.get(cacheKey));
      if (cached) {
        const parsed = JSON.parse(cached) as string[];
        _suggestL1.set(cacheKey, { at: Date.now(), value: parsed });
        return parsed;
      }
    } catch {
      logger.warn('Search suggestions cache read failed, falling back to DB');
    }

    const suggestions = await searchRepository.suggest(query.q, SUGGESTIONS_LIMIT);
    _suggestL1.set(cacheKey, { at: Date.now(), value: suggestions });
    if (_suggestL1.size > SUGGESTIONS_CACHE_POLICY.l1MaxEntries) {
      const first = _suggestL1.keys().next().value;
      if (first) _suggestL1.delete(first);
    }

    try {
      await withCacheTimeout(() => redis.setex(cacheKey, SUGGESTIONS_TTL, JSON.stringify(suggestions)));
    } catch {
      // Fail silently — DB result is still returned
    }

    return suggestions;
  },
};

/** Test-only: clear in-process suggestions L1 so tests don't leak across cases. */
export function clearSearchSuggestL1ForTests(): void {
  _suggestL1.clear();
  _searchResultsL1.clear();
  _searchResultsInFlight.clear();
}
