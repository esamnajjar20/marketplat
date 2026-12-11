'use client';

import { cn } from '@/lib/utils';
import type { AdCondition } from '@marketplat/contracts';
import { LIST_CARD_GRID_CLASS } from '@/components/shared/list/ListPageShell';
import { BrowseCityHint } from '@/components/shared/BrowseCityHint';
import { OfflineQueryFallback } from '@/components/shared/feedback/OfflineQueryFallback';
import { ListDataStatus } from '@/components/shared/feedback/ListDataStatus';
import { useInfiniteQuery } from '@tanstack/react-query';

import IntentPrefetchLink from '@/components/navigation/IntentPrefetchLink';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useUnifiedFilters } from '@/hooks/useUnifiedFilters';
import { Search } from 'lucide-react';
import { UnifiedResultCard } from '@/components/search/UnifiedResultCard';
import { AdCardSkeleton } from '@/components/shared/skeletons/AdCardSkeleton';
import { EmptySearchSuggestions } from '@/components/search/EmptySearchSuggestions';
import { QueryRetryCard } from '@/components/shared/feedback/QueryRetryCard';
import { EmptySearchAlternatives } from '@/components/search/EmptySearchAlternatives';
import { EmptyState } from '@/components/shared/feedback/EmptyState';
import { Button } from '@/components/shared/ui/Button';
import { SaveSearchButton } from '@/components/ads/SaveSearchButton';
import { searchApi } from '@/api/search.api';
import { useProgressiveSearchRadius } from '@/hooks/queries/useProgressiveSearchRadius';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import { LocationSourceBadge } from '@/components/home/LocationSourceBadge';
import { formatRadiusLabel } from '@/lib/progressiveRadius';
import { ROUTES } from '@/lib/constants';
import { ALLOWED_SEARCH_SORTS, ALLOWED_SEARCH_TYPES } from '@/lib/searchQueryParams';
import { normalizePriceRange } from '@/lib/browseSearchParams';
import { track } from '@/lib/analytics';
import type { SearchSort, SearchType } from '@/types/search.types';
import { SearchViewToggle, type SearchViewMode } from '@/components/search/SearchViewToggle';
import { InfiniteScrollTrigger } from '@/components/shared/list/InfiniteScrollTrigger';
import { queryKeys } from '@/lib/queryKeys';
import { throwIfQueryCancelled } from '@/lib/queryCancellation';
import { Skeleton } from '@/components/shared/ui/Skeleton';
import { arabicCount, AR_RESULT } from '@/lib/arabicPlural';

/**
 * Unified results grid — reads q/city/type/categoryId/sort/page
 * straight from the URL (same "URL is the source of truth" convention
 * SearchResults.tsx already uses for the ads-only search page), so
 * SearchTabs/city filter/sort control all just push a new URL rather
 * than lifting shared state up through props.
 */
export function SearchResults({ pageSize = 10, resubmitCount = 0 }: { pageSize?: number; resubmitCount?: number }) {
  const filters = useUnifiedFilters({ basePath: ROUTES.search, profile: 'globalSearch', mode: 'push' });
  const sp = filters.params;
  const isOnline = useOnlineStatus();

  const q          = sp.get('q') ?? undefined;
  const city       = sp.get('city') ?? undefined;
  const rawType    = sp.get('type');
  const type       = (ALLOWED_SEARCH_TYPES as readonly string[]).includes(rawType ?? '') ? (rawType as SearchType) : 'all';
  const categoryId = sp.get('categoryId') ?? undefined;
  const minPriceRaw = sp.get('minPrice');
  const maxPriceRaw = sp.get('maxPrice');
  const parseUrlNumber = (value: string | null): number | undefined => {
    if (value === null || value.trim() === '') return undefined;
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) ? parsed : undefined;
  };
  const { minPrice, maxPrice } = normalizePriceRange(parseUrlNumber(minPriceRaw), parseUrlNumber(maxPriceRaw));
  const condition = type === 'ads' ? (['NEW', 'USED', 'REFURBISHED'] as const satisfies readonly AdCondition[]).find((c) => c === sp.get('condition')) : undefined;
  const rawSort    = sp.get('sort');
  const sort       = (ALLOWED_SEARCH_SORTS as readonly string[]).includes(rawSort ?? '') ? (rawSort as SearchSort) : 'relevance';
  // TRACK-NEARBY-SEARCH: lat/lng/radius live in the URL like every
  // other filter on this page (SearchNearbyToggle writes them through
  // the native History API, the same "URL is the source of truth" convention
  // SearchFilters/SearchTabsWrapper already use) — unlike
  // NearbyServiceProviders.tsx's local useState, this page's filters/
  // sort/pagination are already URL-driven, so geo belongs there too
  // rather than introducing a second, inconsistent state mechanism.
  // SW-FIX-SEARCH-LATLNG-NAN: a hand-edited ?lat=abc&lng=def used to flow
  // Number('abc')=NaN through useSearch (sent as NaN on the wire),
  // effectiveSort='distance' (invalid with no real coords), and the map's
  // userLocation marker. Clamp both to finite numbers here — invalid
  // values are treated as "no location", matching how SearchNearbyToggle
  // already validates via isUsableNearbyCoord before writing them.
  const latParam    = sp.get('lat');
  const lngParam    = sp.get('lng');
  const latValue    = parseUrlNumber(latParam);
  const lngValue    = parseUrlNumber(lngParam);
  const hasCoordinates = latValue !== undefined && lngValue !== undefined;
  const lat         = hasCoordinates ? latValue : undefined;
  const lng         = hasCoordinates ? lngValue : undefined;
  const radiusParam = sp.get('radius');
  const radius      = parseUrlNumber(radiusParam);

  // توسيع تدريجي عندما يتوفر GPS ولم يُحدَّد radius يدويًا وليس هناك مدينة
  const progressive = useProgressiveSearchRadius({
    enabled: lat !== undefined && lng !== undefined,
    lat,
    lng,
    explicitRadius: radius,
    type,
    q,
    city,
    categoryId,
    sort: lat !== undefined ? 'distance' : sort,
    limit: 12,
  });

  const effectiveRadius =
    radius !== undefined && !Number.isNaN(radius)
      ? radius
      : progressive.radiusKm ?? undefined;

  const effectiveSort: SearchSort =
    lat !== undefined && lng !== undefined && (sort === 'relevance' || sort === 'distance')
      ? 'distance'
      : sort;

  // UX-FIX (audit P2-02): mirrors exactly what SearchFilters.tsx's own
  // reset button clears (city/categoryId/sort/geo — q is deliberately
  // preserved by that button, so it's not "active" in this sense).
  // SW-FIX-SEARCH-ACTIVE-FILTERS: also checked lng — a URL hand-edited
  // to have only lng (no lat) still wrote a location sort that the
  // previous expression missed.
  const hasActiveFilters = Boolean(city || categoryId || minPrice !== undefined || maxPrice !== undefined || condition || (sort && sort !== 'relevance') || lat !== undefined || lng !== undefined);

  // Keep page size stable for SSR hydration and pagination consistency.
  // Network-aware request scheduling remains active elsewhere in the feed.

  const infiniteQuery = useInfiniteQuery({
    queryKey: queryKeys.search.infinite({ q, city, type, categoryId, minPrice, maxPrice, condition, sort: effectiveSort, lat, lng, radius: effectiveRadius, pageSize }),
    initialPageParam: 1,
    queryFn: async ({ pageParam, signal }) => {
      const params = {
        q, city, type, categoryId, minPrice, maxPrice, condition, sort: effectiveSort,
        page: pageParam,
        limit: pageSize,
        lat, lng, radius: effectiveRadius,
      };
      try {
        const r = await searchApi.search(params, { signal });
        return { ...r.data.data, fromOfflineIndex: false };
      } catch (err) {
        throwIfQueryCancelled(err, signal);
        if (pageParam === 1) {
          // PERF: offline index loaded on demand (already warmed on idle by useSearch).
          const offline = await import('@/lib/offlineSearchIndex')
            .then((m) => m.searchOffline(params))
            .catch(() => null);
          if (offline?.hasBundle) return { items: offline.items, meta: offline.meta, fromOfflineIndex: true };
        }
        throw err;
      }
    },
    getNextPageParam: (lastPage) => lastPage?.meta?.hasNextPage ? (lastPage.meta.page ?? 1) + 1 : undefined,
  });
  const { data, isLoading: searchLoading, isFetching, isError, isPlaceholderData, refetch, fetchNextPage, hasNextPage, isFetchingNextPage, isFetchNextPageError } = infiniteQuery;
  const lastResubmit = useRef(resubmitCount);
  useEffect(() => {
    if (lastResubmit.current === resubmitCount) return;
    lastResubmit.current = resubmitCount;
    void refetch({ cancelRefetch: false });
  }, [refetch, resubmitCount]);
  const isLoading = searchLoading || (Boolean(lat !== undefined && lng !== undefined) && !progressive.resolved);
  // VISUAL-BATCH2-06: a hung search request left skeletons up for the whole
  // network budget (60s+) with no in-page feedback. After 15s, add an inline
  // slow-connection state with retry under the skeletons.
  const [slowLoad, setSlowLoad] = useState(false);
  useEffect(() => {
    if (!isLoading) {
      setSlowLoad(false);
      return;
    }
    const t = setTimeout(() => setSlowLoad(true), 15_000);
    return () => clearTimeout(t);
  }, [isLoading]);


  const items = useMemo(() => data?.pages.flatMap((pageData) => pageData?.items ?? []) ?? [], [data?.pages]);

  const [viewMode, setViewMode] = useState<SearchViewMode>('list');

  const fromOfflineIndex = data?.pages[0]?.fromOfflineIndex === true;
  const total = data?.pages[0]?.meta?.total ?? items.length;
  // Gap #7 (product analytics): fires once per resolved query — depends
  // on the actual query params (not `data`) so it doesn't re-fire on
  // background refetches of the same search, only when the visitor
  // issues a (possibly) different one. Only tracks non-empty queries —
  // landing on /search with no `q` yet isn't a search event.
  useEffect(() => {
    if (q) track('SEARCH', { q, city, type, categoryId, resultCount: total });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, city, type, categoryId]);

  if (isLoading) {
    // FIX AUDIT-2: was a single centered LoadingSpinner that replaced
    // the whole results area, discarding the grid shape on every
    // filter/page/search change — the older ads-only SearchResults.tsx
    // already reuses AdCardSkeleton for exactly this; UnifiedResultCard
    // shares that same outer shape (rounded-xl border bg-card), so the
    // same skeleton fits here without introducing a new one.
    return (
      <OfflineQueryFallback
        title="لا توجد نسخة محفوظة من نتائج البحث"
        loading={isLoading}
        description="لا تتوفر بيانات نتائج البحث المخزنة على هذا الجهاز. اتصل بالإنترنت لتحميلها ثم حاول مرة أخرى."
        fallback={
      <div className="space-y-4">
        <Skeleton className="h-5 w-32 rounded" />
        <div className={cn(LIST_CARD_GRID_CLASS)}>
          {Array.from({ length: 9 }).map((_, i) => <AdCardSkeleton key={i} />)}
        </div>
        {slowLoad ? (
          <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-warning/30 bg-warning/10 px-4 py-3 text-sm">
            <span>الاتصال أبطأ من المعتاد، ما زلنا نحاول تحميل النتائج…</span>
            <button
              type="button"
              className="shrink-0 rounded-md border px-3 py-1.5 text-sm font-semibold"
              onClick={() => void refetch({ cancelRefetch: false })}
            >
              إعادة المحاولة
            </button>
          </div>
        ) : null}
      </div>
        }
      />
    );
  }

  if (isError) {
    // FIX SEARCH-OFFLINE-01: useSearch already falls back to a local
    // substring index (lib/offlineSearchIndex.ts's searchOffline) built
    // from CORE_CACHE when the network request fails — q/city/type
    // filters DO match offline as long as a core bundle was ever warmed
    // (see offlineCoreBundle.ts). isError here therefore does NOT mean
    // "this specific search has filters" — searchOffline returns a
    // normal (possibly empty) result whenever hasBundle is true,
    // regardless of filters, and that path never reaches this branch at
    // all. isError only fires when either (a) it's a genuine online
    // server error, or (b) hasBundle is false — no core bundle has ever
    // been cached (e.g. app opened for the first time while offline, or
    // storage was cleared) — in which case there's nothing local to
    // fall back to no matter what the user searches for. The generic
    // "حدث خطأ أثناء تحميل النتائج" + a "إعادة المحاولة" button that
    // cannot succeed offline didn't distinguish this case at all.
    if (!isOnline) {
      return (
        <QueryRetryCard
          tone="offline"
          title="البحث يحتاج اتصال بالإنترنت"
          description="لا توجد بيانات محفوظة على الجهاز للبحث بدون نت بعد. افتح التطبيق وأنت متصل مرة واحدة على الأقل ليتوفر بحث أساسي لاحقًا بدون اتصال."
          onRetry={() => void refetch()}
          footer={
            <div className="space-y-3">
              <div>
                <p className="text-sm font-extrabold text-foreground">المتاح بدون اتصال</p>
                <p className="text-xs text-muted-foreground">تصفّح ما حفظته على هذا الجهاز.</p>
              </div>
              <IntentPrefetchLink
                href={ROUTES.favorites}
                className="flex items-center justify-between rounded-2xl border border-[var(--color-border)] bg-card px-3 py-3 dark:border-border dark:bg-card" prefetch={false}
              >
                <span className="flex items-center gap-2">
                  <span className="flex h-10 w-10 items-center justify-center rounded-full bg-[var(--color-primary-soft)] text-primary" aria-hidden>
                    ♥
                  </span>
                  <span>
                    <span className="block text-sm font-bold text-foreground">محفوظاتي</span>
                    <span className="text-xs text-muted-foreground">متاح دون إنترنت</span>
                  </span>
                </span>
                <span className="rounded-full border border-[var(--color-border)] px-3 py-1.5 text-xs font-bold text-[var(--color-primary-strong)]">فتح</span>
              </IntentPrefetchLink>
              <IntentPrefetchLink
                href={ROUTES.offline.hub}
                className="flex items-center justify-between rounded-2xl border border-[var(--color-border)] bg-card px-3 py-3 dark:border-border dark:bg-card" prefetch={false}
              >
                <span className="flex items-center gap-2">
                  <span className="flex h-10 w-10 items-center justify-center rounded-full bg-[var(--color-primary-soft)] text-primary" aria-hidden>
                    📴
                  </span>
                  <span>
                    <span className="block text-sm font-bold text-foreground">مركز الأوفلاين</span>
                    <span className="text-xs text-muted-foreground">الجاهزية والمزامنة والمساحة</span>
                  </span>
                </span>
                <span className="rounded-full border border-[var(--color-border)] px-3 py-1.5 text-xs font-bold text-[var(--color-primary-strong)]">فتح</span>
              </IntentPrefetchLink>
            </div>
          }
        />
      );
    }

        return (
      <QueryRetryCard
        tone="error"
        title="حدث خطأ أثناء تحميل النتائج"
        description="تحقق من الاتصال ثم حاول مرة أخرى."
        onRetry={() => void refetch()}
      />
    );
  }

  return (
    <div className="space-y-4">
      <BrowseCityHint />
      <ListDataStatus isFetching={isFetching} hasData={items.length > 0 || Boolean(data)} isPlaceholderData={isPlaceholderData} />
      {lat !== undefined && lng !== undefined && effectiveRadius != null && (
        <div className="flex flex-wrap items-center gap-2">
          <LocationSourceBadge source="gps" radiusKm={effectiveRadius} />
          <span className="text-xs text-muted-foreground">
            أقرب النتائج أولًا — {formatRadiusLabel(Number(effectiveRadius))}
          </span>
        </div>
      )}

      {/* Toolbar — same "count on the left, save-search on the right"
          pattern as ads/SearchResults.tsx (categories/[slug] page), so
          the action is available on the main /search page too and not
          just when arriving via a category. SaveSearchButton reads the
          URL's own filter params independently, so it doesn't need any
          props threaded through from here. */}
      {/* Toolbar — save-search only makes sense once the visitor has
          narrowed to one matchable entity kind, OR picks one inside
          the button itself. type='all' mixes ads/products/stores/
          services in one grid with no single filter shape to store
          server-side, so SaveSearchButton now asks which kind to save
          as when `type` is omitted (see its own TYPE-PICK-STEP doc)
          rather than hiding entirely on "الكل". 'stores' still has no
          entry point at all — stores.service.ts's createStore does not
          enqueue SAVED_SEARCH_MATCH_SCAN (unlike ads/products/services),
          so there is no matcher a stores-typed SavedSearch can fire against. */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-border/60 bg-card/70 px-3 py-2.5 sm:px-4">
        <p className="text-sm-tight font-extrabold text-foreground" role="status" aria-live="polite" aria-atomic="true">
          <span>{total > 0 ? arabicCount(total, AR_RESULT) : fromOfflineIndex ? 'لا توجد نتائج محلية' : 'لا توجد نتائج'}</span>
          {q && (
            <span className="mt-0.5 block text-xs font-normal text-muted-foreground">
              بحثاً عن «{q}»
            </span>
          )}
        </p>
        <div className="flex items-center gap-2">
          <SearchViewToggle value={viewMode} onChange={setViewMode} />
          {type !== 'stores' && (
            <SaveSearchButton type={type === 'all' ? undefined : type} queryParamKey="q" />
          )}
        </div>
      </div>

      {fromOfflineIndex && (
        <p role="status" className="text-sm text-muted-foreground">نتائج من البيانات المحفوظة على هذا الجهاز فقط.</p>
      )}
      {items.length === 0 ? (
        <>
        {/* Empty state + category escape hatches */}
        <EmptyState
          icon={<Search className="h-10 w-10" />}
          title={fromOfflineIndex ? 'لا توجد نتائج في البيانات المحفوظة' : q ? `لم نجد نتائج لـ «${q}»` : 'لا توجد نتائج'}
          description={
            q
              ? 'جرّب كلمة أقصر، أو امسح الفلاتر، أو اختر تصنيفاً من الاقتراحات بالأسفل.'
              : 'لا توجد نتائج مطابقة لهذه الفلاتر. وسّع النطاق أو اختر نوعاً آخر.'
          }
          action={
            <div className="flex flex-col items-center gap-2 sm:flex-row">
              {(hasActiveFilters || q) && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => filters.clear(hasActiveFilters && q ? ['q'] : [], 'push')}
                >
                  {hasActiveFilters ? 'مسح الفلاتر' : 'عرض كل النتائج'}
                </Button>
              )}
              <Button variant="default" size="sm" asChild>
                <IntentPrefetchLink href={ROUTES.adCreate} prefetch={false}>انشر إعلاناً بدلاً من ذلك</IntentPrefetchLink>
              </Button>
            </div>
          }
        />
        <EmptySearchSuggestions />
        <EmptySearchAlternatives />
        </>
      ) : (
        <div className={cn(viewMode === 'list' ? 'grid grid-cols-1 gap-3 sm:gap-4' : LIST_CARD_GRID_CLASS)}>
          {items.map((result) => (
            <UnifiedResultCard key={`${result.type}-${result.id}`} result={result} layout={viewMode === 'list' ? 'list' : 'grid'} />
          ))}
        </div>
      )}

      {items.length > 0 && !isPlaceholderData && (
        <InfiniteScrollTrigger
          hasNextPage={Boolean(hasNextPage)}
          isFetchingNextPage={isFetchingNextPage}
          isError={isFetchNextPageError}
          onLoadMore={() => void fetchNextPage()}
        />
      )}
    </div>
  );
}
