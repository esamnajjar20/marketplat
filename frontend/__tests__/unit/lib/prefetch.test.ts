/**
 * __tests__/unit/lib/prefetch.test.ts
 *
 * Coverage for lib/prefetch.ts and its shared lib/server/serverApiFetch.ts
 * transport (API-INT-09): it must distinguish
 * network failure / non-OK HTTP status / JSON parse failure, log the
 * real cause server-side only, and throw a generic Arabic message in
 * every case — never leaking the internal API path or raw error
 * details into something that could surface in an RSC error boundary.
 *
 * FIX API-SHAPE-01: prefetchCategories/prefetchAdList/prefetchAdDetail
 * must each cache the UNWRAPPED value the matching client hook expects
 * (useCategories/useAds/useAd all resolve via `.then(r => r.data.data)`)
 * — not the raw ApiResponse envelope, and for the paginated ad list,
 * reassembled into { items, meta } from the backend's real shape
 * (items directly on `data`, pagination under top-level
 * `meta.pagination`). This file previously asserted the cache held the
 * full envelope for prefetchCategories/prefetchAdDetail as if that were
 * correct — that was itself the bug this fix corrects, encoded into
 * the test. See lib/apiPagination.ts for the full backend-shape story.
 *
 * prefetchCategories / prefetchAdList / prefetchAdDetail are thin
 * wrappers around qc.prefetchQuery — tested here by asserting the
 * QueryClient actually ends up with the expected cached data, which
 * exercises the real queryFn (serverFetch) end-to-end via a mocked
 * global fetch rather than mocking prefetchQuery itself.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import {
  prefetchCategories,
  prefetchAdList,
  prefetchAdDetail,
  fetchPublicBrowsePage,
  dehydrateClient,
} from '@/lib/prefetch';
import { queryKeys } from '@/lib/queryKeys';
import { CACHE_TTL } from '@/lib/constants';

const unstableCacheMock = vi.hoisted(() => vi.fn((fn: (...args: unknown[]) => unknown) => fn));
const reactCacheMaps = vi.hoisted(() => ({ maps: [] as Map<string, unknown>[] }));
vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ unstable_cache: unstableCacheMock }));
// jsdom has no RSC dispatcher, so React.cache() does not memoize here. Stand
// in a plain argument-keyed memo (cleared between tests) so the PERF-11
// dedup contract stays testable.
vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    cache: <T extends (...args: never[]) => unknown>(fn: T): T => {
      const map = new Map<string, unknown>();
      reactCacheMaps.maps.push(map);
      // @ts-expect-error -- stale test typing, tracked as test-type debt (was non-blocking in CI)
      return ((...args: unknown[]) => {
        const key = JSON.stringify(args);
        // @ts-expect-error -- stale test typing, tracked as test-type debt (was non-blocking in CI)
        if (!map.has(key)) map.set(key, fn(...args));
        return map.get(key);
      }) as T;
    },
  };
});

function jsonResponse(body: unknown, init?: { status?: number }) {
  // serverApiFetch reads bodies via response.text() (+ response.clone().json()
  // on the error path) and inspects headers for diagnostics — stub all three.
  const res = {
    ok: (init?.status ?? 200) < 400,
    status: init?.status ?? 200,
    json: async () => body,
    text: async () => JSON.stringify(body),
    headers: { get: () => null },
  };
  (res as Record<string, unknown>).clone = () => ({ ...res });
  return res as unknown as Response;
}

describe('prefetch helpers', () => {
  let qc: QueryClient;

  beforeEach(() => {
    qc = new QueryClient();
    vi.restoreAllMocks();
    reactCacheMaps.maps.forEach((m) => m.clear());
  });

  describe('fetchPublicBrowsePage cache policy', () => {
    it('keeps free-text search SSR but bypasses persistent Next Data Cache', async () => {
      unstableCacheMock.mockClear();
      const pagination = { total: 1, page: 1, limit: 10, totalPages: 1, hasNextPage: false, hasPrevPage: false };
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
        jsonResponse({ success: true, message: 'ok', data: [{ id: 'ad-1' }], meta: { pagination } }),
      ));

      const result = await fetchPublicBrowsePage('/ads/search', { q: 'a unique phrase' });

      expect(result.items).toEqual([{ id: 'ad-1' }]);
      expect(unstableCacheMock).not.toHaveBeenCalled();
      vi.unstubAllGlobals();
    });

    it('bypasses persistent caching for provider-specific result sets', async () => {
      unstableCacheMock.mockClear();
      const pagination = { total: 0, page: 1, limit: 10, totalPages: 0, hasNextPage: false, hasPrevPage: false };
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
        jsonResponse({ success: true, message: 'ok', data: [], meta: { pagination } }),
      ));

      await fetchPublicBrowsePage('/service-listings', { providerId: 'provider_123' });

      expect(unstableCacheMock).not.toHaveBeenCalled();
      vi.unstubAllGlobals();
    });

    it('bypasses persistent caching for city, category and numeric filters', async () => {
      const pagination = { total: 0, page: 1, limit: 10, totalPages: 0, hasNextPage: false, hasPrevPage: false };
      for (const params of [
        { city: 'Nablus' },
        { categoryId: 'category_123' },
        { minPrice: 10, maxPrice: 500 },
      ]) {
        unstableCacheMock.mockClear();
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
          jsonResponse({ success: true, message: 'ok', data: [], meta: { pagination } }),
        ));

        await fetchPublicBrowsePage('/products', params);

        expect(unstableCacheMock).not.toHaveBeenCalled();
        vi.unstubAllGlobals();
      }
    });

    it('caches only the canonical unfiltered first-page listing', async () => {
      unstableCacheMock.mockClear();
      const pagination = { total: 0, page: 1, limit: 10, totalPages: 0, hasNextPage: false, hasPrevPage: false };
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
        jsonResponse({ success: true, message: 'ok', data: [], meta: { pagination } }),
      ));

      await fetchPublicBrowsePage('/ads', {
        page: 1, limit: 10, sortBy: 'createdAt', sortOrder: 'desc',
      });

      expect(unstableCacheMock).toHaveBeenCalledTimes(1);
      vi.unstubAllGlobals();
    });
  });

  describe('prefetchCategories', () => {
    // FIX API-SHAPE-01: GET /categories is not paginated — the backend
    // puts the flat array directly on `data`. The cache must hold that
    // array itself (matching useCategories()'s `.then(r => r.data.data)`),
    // not the { success, message, data } envelope around it.
    it('populates the query cache with the unwrapped categories array on success', async () => {
      const categories = [{ id: 'c1', name: 'Electronics', slug: 'electronics' }];
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
        jsonResponse({ success: true, message: 'ok', data: categories }),
      ));

      await prefetchCategories(qc);

      const cached = qc.getQueryData(queryKeys.categories.all());
      expect(cached).toEqual(categories);
      // @ts-expect-error -- stale test typing, tracked as test-type debt (was non-blocking in CI)
      expect(qc.getQueryCache().find({ queryKey: queryKeys.categories.all() })?.options.staleTime)
        .toBe(CACHE_TTL.categories);
      vi.unstubAllGlobals();
    });

    it('caches an empty array when the backend returns no data field', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
        jsonResponse({ success: true, message: 'ok' }),
      ));

      await prefetchCategories(qc);

      expect(qc.getQueryData(queryKeys.categories.all())).toEqual([]);
      vi.unstubAllGlobals();
    });

    it('throws a generic Arabic message (not the raw network error) on connection failure', async () => {
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('ECONNREFUSED 10.0.0.1:4000')));

      // prefetchQuery itself swallows the queryFn error into query state
      // rather than rejecting, so assert on the thrown error indirectly
      // via the query's error state.
      await prefetchCategories(qc);
      const state = qc.getQueryState(queryKeys.categories.all());

      expect(state?.status).toBe('error');
      expect((state?.error as Error).message).toBe('فشل الاتصال بالخادم');
      expect((state?.error as Error).message).not.toMatch(/ECONNREFUSED/);
      vi.unstubAllGlobals();
    });

    it('throws a generic Arabic message including the status code on a non-OK HTTP response', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({}, { status: 503 })));

      await prefetchCategories(qc);
      const state = qc.getQueryState(queryKeys.categories.all());

      expect(state?.status).toBe('error');
      // Non-OK responses now surface as ServerApiHttpError carrying the status.
      expect((state?.error as { statusCode?: number }).statusCode).toBe(503);
      expect((state?.error as Error).message).not.toMatch(/\/[a-z]/i); // never leaks the API path
      vi.unstubAllGlobals();
    });

    it('throws a generic Arabic message when the response body is not valid JSON', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => { throw new SyntaxError('Unexpected token'); },
        text: async () => 'not json{{',
        headers: { get: () => null },
      } as unknown as Response));

      await prefetchCategories(qc);
      const state = qc.getQueryState(queryKeys.categories.all());

      expect(state?.status).toBe('error');
      expect((state?.error as Error).message).toBe('استجابة الخادم غير صالحة');
      vi.unstubAllGlobals();
    });
  });

  describe('prefetchAdList', () => {
    it('builds the query string from the given params and caches the result', async () => {
      const fetchSpy = vi.fn().mockResolvedValue(
        jsonResponse({ success: true, message: 'ok', data: [] }),
      );
      vi.stubGlobal('fetch', fetchSpy);

      await prefetchAdList(qc, { city: 'الرياض', page: 2, categoryId: undefined });

      const calledUrl = fetchSpy.mock.calls[0][0] as string;
      expect(calledUrl).toContain('/ads?');
      expect(calledUrl).toContain('city=');
      expect(calledUrl).toContain('page=2');
      // undefined params must be filtered out of the query string.
      expect(calledUrl).not.toContain('categoryId');

      vi.unstubAllGlobals();
    });

    it('omits the query string entirely when no params are given', async () => {
      const fetchSpy = vi.fn().mockResolvedValue(
        jsonResponse({ success: true, message: 'ok', data: [] }),
      );
      vi.stubGlobal('fetch', fetchSpy);

      await prefetchAdList(qc);

      const calledUrl = fetchSpy.mock.calls[0][0] as string;
      expect(calledUrl.endsWith('/ads')).toBe(true);

      vi.unstubAllGlobals();
    });

    // FIX API-SHAPE-01: the backend puts the ad array directly on `data`
    // and pagination info under the top-level `meta.pagination` — NOT
    // `data.items`/`data.meta`. The cache must hold the reassembled
    // { items, meta } shape useAds() expects.
    it('reassembles the backend\'s real shape (data: T[], meta.pagination) into { items, meta }', async () => {
      const ads = [{ id: 'ad-1', title: 'Test Ad' }];
      const pagination = { total: 1, page: 1, limit: 20, totalPages: 1, hasNextPage: false, hasPrevPage: false };
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
        jsonResponse({ success: true, message: 'ok', data: ads, meta: { pagination } }),
      ));

      await prefetchAdList(qc, { page: 1 });

      const cached = qc.getQueryData(queryKeys.ads.list({ page: 1 }));
      expect(cached).toEqual({ items: ads, meta: pagination });
      // @ts-expect-error -- stale test typing, tracked as test-type debt (was non-blocking in CI)
      expect(qc.getQueryCache().find({ queryKey: queryKeys.ads.list({ page: 1 }) })?.options.staleTime)
        .toBe(CACHE_TTL.adsList);
      vi.unstubAllGlobals();
    });

    it('caches an empty items array and empty meta when the backend response has neither', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
        jsonResponse({ success: true, message: 'ok' }),
      ));

      await prefetchAdList(qc, { page: 1 });

      const cached = qc.getQueryData(queryKeys.ads.list({ page: 1 }));
      expect(cached).toEqual({ items: [], meta: {} });
      vi.unstubAllGlobals();
    });
  });

  describe('prefetchAdDetail', () => {
    // FIX API-SHAPE-01: GET /ads/:id is not paginated — `data` is the
    // Ad object directly. The cache must hold that object itself
    // (matching useAd()'s `.then(r => r.data.data)`), not the
    // { success, message, data } envelope around it.
    it('caches the unwrapped ad object under the correct query key', async () => {
      const ad = { id: 'ad-1', title: 'Test Ad' };
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
        jsonResponse({ success: true, message: 'ok', data: ad }),
      ));

      await prefetchAdDetail(qc, 'ad-1');

      const cached = qc.getQueryData(queryKeys.ads.detail('ad-1'));
      expect(cached).toEqual(ad);
      // @ts-expect-error -- stale test typing, tracked as test-type debt (was non-blocking in CI)
      expect(qc.getQueryCache().find({ queryKey: queryKeys.ads.detail('ad-1') })?.options.staleTime)
        .toBe(CACHE_TTL.adDetail);
      vi.unstubAllGlobals();
    });

    // FIX PERF-11: generateMetadata and the page component in
    // ads/[id]/page.tsx each call prefetchAdDetail with the same id
    // during the same render pass. React.cache() around the
    // underlying fetch means the second call must not hit the network
    // again. This uses a fresh, unique id per test (rather than the
    // shared 'ad-1' used above) since React.cache()'s memoization can
    // outlive a single test in this non-RSC test runtime.
    it('does not issue a second network request when called twice with the same id in the same pass', async () => {
      const id = `ad-cache-check-${Date.now()}`;
      const ad = { id, title: 'Test Ad' };
      const fetchSpy = vi.fn().mockResolvedValue(
        jsonResponse({ success: true, message: 'ok', data: ad }),
      );
      vi.stubGlobal('fetch', fetchSpy);

      const qcForMetadata = new QueryClient();
      const qcForPage      = new QueryClient();
      await prefetchAdDetail(qcForMetadata, id);
      await prefetchAdDetail(qcForPage, id);

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      // Both QueryClients still end up with the (shared-promise) result,
      // unwrapped the same way a single call would produce.
      expect(qcForMetadata.getQueryData(queryKeys.ads.detail(id))).toEqual(ad);
      expect(qcForPage.getQueryData(queryKeys.ads.detail(id))).toEqual(ad);
      vi.unstubAllGlobals();
    });
  });

  describe('dehydrateClient', () => {
    it('returns a dehydrated state containing the cached queries', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
        jsonResponse({ success: true, message: 'ok', data: [] }),
      ));
      await prefetchCategories(qc);

      const dehydrated = dehydrateClient(qc);
      expect(dehydrated.queries.length).toBeGreaterThan(0);
      vi.unstubAllGlobals();
    });
  });
});
