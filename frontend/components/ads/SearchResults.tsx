'use client';

import { QueryRetryCard } from '@/components/shared/feedback/QueryRetryCard';

import { OfflineQueryFallback } from '@/components/shared/feedback/OfflineQueryFallback';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import { ListDataStatus } from '@/components/shared/feedback/ListDataStatus';
import { useInfiniteQuery } from '@tanstack/react-query';

import IntentPrefetchLink from '@/components/navigation/IntentPrefetchLink';
import { usePathname, useSearchParams } from 'next/navigation';
import dynamic from 'next/dynamic';
import { AdCard }         from '@/components/ads/AdCard';
import { AdListItem }     from '@/components/ads/AdListItem';
import { AdCardSkeleton } from '@/components/shared/skeletons/AdCardSkeleton';
import { AdListItemSkeleton } from '@/components/shared/skeletons/AdListItemSkeleton';
import { EmptyState }     from '@/components/shared/feedback/EmptyState';
import { Button }        from '@/components/shared/ui/Button';
import { adsApi } from '@/api/ads.api';
import { CACHE_TTL, ROUTES } from '@/lib/constants';
import { canonicalBrowseSearchParams, getBrowseEnum, getBrowseNumber, normalizePriceRange, getBrowseParam, parseBrowseSearchParams, type BrowseSearchParams } from '@/lib/browseSearchParams';
import { useCategoryBySlug } from '@/hooks/queries/useCategories';
import type { AdSortField } from '@/types/ad.types';
import type { AdCondition } from '@marketplat/contracts';
import { LayoutGrid, LayoutList, Search } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { cn } from '@/lib/utils';
import { useUnifiedFilters } from '@/hooks/useUnifiedFilters';
import { LIST_CARD_GRID_CLASS } from '@/components/shared/list/ListPageShell';
import { InfiniteScrollTrigger } from '@/components/shared/list/InfiniteScrollTrigger';
import { useNetworkPolicy } from '@/hooks/useNetworkPolicy';
import { getAdaptivePageSize } from '@/lib/networkPolicy';
import { queryKeys } from '@/lib/queryKeys';
import { offlineMeta } from '@/lib/apiPagination';
import { getOfflineList, saveOfflineList, OFFLINE_LIST_KEYS, OFFLINE_LIST_LIMITS } from '@/lib/offlineListCache';
import { getOfflineBrowseSnapshot, saveOfflineBrowseSnapshot } from '@/lib/offlineBrowseSnapshots';
import type { AdListItem as AdListItemData } from '@/types/ad.types';
import type { BrowsePage } from '@/types/browse.types';
import { SSR_BROWSE_PAGE_SIZE } from '@/lib/browseSearchParams';
import { Skeleton } from '@/components/shared/ui/Skeleton';
import { arabicCount, AR_AD } from '@/lib/arabicPlural';

const EmptySearchSuggestions = dynamic(
  () => import('@/components/search/EmptySearchSuggestions').then((module) => module.EmptySearchSuggestions),
  { ssr: false, loading: () => null },
);

interface Props {
  /** First page fetched by the route's Server Component. */
  initialPage?: BrowsePage<AdListItemData> | null;
  initialPageUpdatedAt?: number;
  searchParams?: BrowseSearchParams;
  /**
   * FIX BUG-01: when SearchResults is rendered from the category page
   * (app/(public)/categories/[slug]/page.tsx), the category was never
   * actually applied as a filter — this component only ever read
   * `categoryId` from the URL's query string, which the category route
   * never sets (the slug lives in the *path*, not a `?categoryId=`
   * param). The grid silently fell back to the full, unfiltered browse
   * query — visually identical to /search, so nothing looked "broken"
   * at a glance even though the category filter did nothing.
   *
   * Passing the slug down explicitly and resolving it to an id here
   * (via the already-prefetched useCategoryBySlug) means the category
   * page's own filter no longer depends on a query param nobody sets.
   */
  categorySlug?: string;
}

export function SearchResults({ categorySlug, initialPage, initialPageUpdatedAt, searchParams: initialSearchParams = {} }: Props = {}) {
  const isOnline = useOnlineStatus();
  const liveSearchParams = useSearchParams();
  const liveQueryString = liveSearchParams.toString();
  const searchParams = useMemo(() => parseBrowseSearchParams(liveQueryString), [liveQueryString]);
  const seedMatchesUrl = canonicalBrowseSearchParams(initialSearchParams) === canonicalBrowseSearchParams(new URLSearchParams(liveQueryString));
  const seededInitialPage = seedMatchesUrl ? initialPage : undefined;
  // FIX ADS-PAGE-01: mirrors BUG-06 below (SearchFilters.tsx/
  // SearchSortBarWrapper.tsx already do this) — every base-URL fallback
  // in this file used to hardcode ROUTES.search whenever categorySlug
  // was absent, which was correct only because the sole other caller of
  // this component with no categorySlug was /search itself. Now that
  // app/(public)/ads/page.tsx also renders this component with no
  // categorySlug, that assumption breaks: pagination, "load more", and
  // the empty-state reset buttons would silently redirect a /ads user
  // to /search instead of staying on /ads. Reading the actual current
  // path (same convention already established here for the category
  // case) fixes both callers at once without a new prop.
  const pathname = usePathname();
  const filters = useUnifiedFilters({ basePath: pathname, profile: categorySlug ? 'adsCategoryBrowse' : 'adsBrowse', mode: 'push' });
  const [view, setView] = useState<'grid' | 'list'>('grid');
  const { data: slugCategory } = useCategoryBySlug(categorySlug ?? '');

  const q          = getBrowseParam(searchParams, 'q') ?? '';
  // An explicit ?categoryId= in the URL (e.g. a sub-filter picked from
  // SearchFilters while already on the category page) takes precedence
  // over the route's own slug so users can still narrow further.
  const categoryId = getBrowseParam(searchParams, 'categoryId') ?? slugCategory?.id ?? undefined;
  const city       = getBrowseParam(searchParams, 'city');
  const condition  = getBrowseEnum(searchParams, 'condition', ['NEW', 'USED', 'REFURBISHED'] as const satisfies readonly AdCondition[]);
  const { minPrice, maxPrice } = normalizePriceRange(getBrowseNumber(searchParams, 'minPrice'), getBrowseNumber(searchParams, 'maxPrice'));
  // L-4 (audit fix): was hardcoded as 'createdAt' | 'price', excluding
  // 'views' even though AD_SORT_OPTIONS (lib/constants.ts) already
  // offers a "الأكثر مشاهدة" (Most Viewed) option that sets
  // sortBy=views, and the backend has supported it since FIX H-1. That
  // mismatch meant selecting "Most Viewed" put a value in the URL this
  // component's own type didn't believe was possible — TypeScript
  // wasn't catching it only because of the `as` cast. Importing the
  // shared AdSortField type (same one ad.types.ts and constants.ts
  // already use) instead of re-declaring the union here means this
  // can't drift from those again.
  const sortBy     = getBrowseEnum(searchParams, 'sortBy', ['createdAt', 'price', 'views'] as const satisfies readonly AdSortField[]) ?? 'createdAt';
  const sortOrder  = getBrowseEnum(searchParams, 'sortOrder', ['asc', 'desc'] as const) ?? 'desc';

  const hasActiveFilters = Boolean(
    categoryId || city || condition || minPrice != null || maxPrice != null ||
    (sortBy && sortBy !== 'createdAt') || (sortOrder && sortOrder !== 'desc')
  );

  // NOTE: kept at >= 2 to match useSearchAds' own `enabled` guard (see
  // useAds.ts) and the pinned test contract — a query shorter than 2
  // trimmed characters falls back to the unfiltered browse query
  // instead of firing a dedicated search request.
  const isSearch = q.trim().length >= 2;
  const networkPolicy = useNetworkPolicy();
  const pageSize = initialPage ? SSR_BROWSE_PAGE_SIZE : getAdaptivePageSize(12, networkPolicy);

  // This screen uses useInfiniteQuery directly (not useAds), so its first
  // page previously bypassed the offline list snapshot entirely. Cache only
  // the unfiltered/default browse shape, in a dedicated slot separate from
  // useAds' full-page slot and homepage previews.
  const isBaseOfflineBrowse = !isSearch && !categoryId && !city && !condition
    && minPrice === undefined && maxPrice === undefined
    && sortBy === 'createdAt' && sortOrder === 'desc';
  const infiniteQuery = useInfiniteQuery({
    queryKey: queryKeys.ads.infinite(isSearch ? 'search' : 'browse', { q: isSearch ? q : undefined, categoryId, city, condition, minPrice, maxPrice, sortBy, sortOrder, pageSize }),
    initialPageParam: 1,
    initialData: seededInitialPage ? { pages: [seededInitialPage], pageParams: [1] } : undefined,
    initialDataUpdatedAt: seededInitialPage ? initialPageUpdatedAt : undefined,
    staleTime: CACHE_TTL.adsList,
    queryFn: async ({ pageParam, signal }) => {
      try {
        const page = isSearch
          ? await adsApi.searchAds({ q, page: pageParam, limit: pageSize, categoryId, city, condition, minPrice, maxPrice, sortBy, sortOrder }, { signal }).then((r) => r.data.data)
          : await adsApi.getAll({ page: pageParam, limit: pageSize, categoryId, city, condition, minPrice, maxPrice, sortBy, sortOrder }, { signal }).then((r) => r.data.data);
        if (pageParam === 1 && Array.isArray(page?.items)) {
          saveOfflineBrowseSnapshot('ads', { mode: isSearch ? 'search' : 'browse', q: isSearch ? q : undefined, categoryId: categoryId || undefined, city: city || undefined, condition: condition || undefined, minPrice: minPrice ?? undefined, maxPrice: maxPrice ?? undefined, sortBy, sortOrder }, page.items);
          if (isBaseOfflineBrowse) saveOfflineList(OFFLINE_LIST_KEYS.adsGridBrowse, page.items, OFFLINE_LIST_LIMITS.adsGridBrowse);
        }
        return page;
      } catch (error) {
        if (signal.aborted || (typeof error === 'object' && error !== null && 'code' in error && (error as { code?: unknown }).code === 'ERR_CANCELED')) throw error;
        if (pageParam === 1) {
          const snapshot = getOfflineBrowseSnapshot<AdListItemData>('ads', { mode: isSearch ? 'search' : 'browse', q: isSearch ? q : undefined, categoryId: categoryId || undefined, city: city || undefined, condition: condition || undefined, minPrice: minPrice ?? undefined, maxPrice: maxPrice ?? undefined, sortBy, sortOrder });
          if (snapshot?.items.length) return { items: snapshot.items, meta: offlineMeta(snapshot.items.length) };
          if (isBaseOfflineBrowse) {
            const cached = getOfflineList<AdListItemData>(OFFLINE_LIST_KEYS.adsGridBrowse);
            if (cached?.items.length) return { items: cached.items, meta: offlineMeta(cached.items.length) };
          }
        }
        throw error;
      }
    },
    getNextPageParam: (lastPage) => lastPage?.meta?.hasNextPage ? (lastPage.meta.page ?? 1) + 1 : undefined,
  });
  useEffect(() => {
    if (!seededInitialPage?.items.length) return;
    saveOfflineBrowseSnapshot('ads', {
      mode: isSearch ? 'search' : 'browse',
      q: isSearch ? q : undefined,
      categoryId: categoryId || undefined,
      city: city || undefined,
      condition: condition || undefined,
      minPrice: minPrice ?? undefined,
      maxPrice: maxPrice ?? undefined,
      sortBy,
      sortOrder,
    }, seededInitialPage.items);
    if (isBaseOfflineBrowse) {
      saveOfflineList(OFFLINE_LIST_KEYS.adsGridBrowse, seededInitialPage.items, OFFLINE_LIST_LIMITS.adsGridBrowse);
    }
  }, [seededInitialPage, isSearch, q, categoryId, city, condition, minPrice, maxPrice, sortBy, sortOrder, isBaseOfflineBrowse]);

  const { data, isLoading, isFetching, isError, refetch, fetchNextPage, hasNextPage, isFetchingNextPage, isFetchNextPageError } = infiniteQuery;
  // VISUAL-BATCH2-06: inline slow-connection state after 15s of first-load
  // waiting (same pattern as the unified SearchResults and /orders).
  const [slowLoad, setSlowLoad] = useState(false);
  useEffect(() => {
    if (!isLoading) {
      setSlowLoad(false);
      return;
    }
    const t = setTimeout(() => setSlowLoad(true), 15_000);
    return () => clearTimeout(t);
  }, [isLoading]);
  const items = data?.pages.flatMap((pageData) => pageData?.items ?? []) ?? [];
  const total = data?.pages[0]?.meta?.total ?? items.length;
  const loadMore = () => { void fetchNextPage(); };


  // FIX UX-04: was a single centered LoadingSpinner that replaced the
  // entire results area — jarring specifically on /search, since this
  // is the one page in the app where AdCard-shaped skeletons already
  // existed (home's FeaturedAds/RecentAds) but weren't reused here.
  // Picks AdCardSkeleton or AdListItemSkeleton to match whichever view
  // the user currently has selected, so a filter change or page
  // navigation doesn't visually snap between two different layouts.

  if (isLoading && !data) {
    return (
      <OfflineQueryFallback
        title="لا توجد نسخة محفوظة من الإعلانات"
        loading={isLoading}
        description="لا تتوفر بيانات الإعلانات المخزنة على هذا الجهاز. اتصل بالإنترنت لتحميلها ثم حاول مرة أخرى."
        fallback={
      <div className="space-y-4">
        <Skeleton className="h-5 w-32 rounded" />
        {view === 'grid' ? (
          <div className={cn(LIST_CARD_GRID_CLASS)}>
            {Array.from({ length: 9 }).map((_, i) => <AdCardSkeleton key={i} />)}
          </div>
        ) : (
          <div className="space-y-3">
            {Array.from({ length: 6 }).map((_, i) => <AdListItemSkeleton key={i} />)}
          </div>
        )}
        {/* VISUAL-BATCH2-06: same slow-connection inline state as the main
            search results — skeletons alone gave no feedback during hangs. */}
        {slowLoad ? (
          <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-warning/30 bg-warning/10 px-4 py-3 text-sm">
            <span>الاتصال أبطأ من المعتاد، ما زلنا نحاول تحميل الإعلانات…</span>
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
  if (isError && !isOnline) {
    return (
      <OfflineQueryFallback
        fallback={null}
        title="لا توجد نسخة محفوظة من الإعلانات"
        description="لا تتوفر بيانات الإعلانات المخزنة على هذا الجهاز. اتصل بالإنترنت لتحميلها ثم حاول مرة أخرى."
      />
    );
  }

  if (isError) {
    // UX-FIX P1-4: previously just a static line of red text with no way
    // to recover short of a full page reload, even on a transient network
    // blip. Mirrors the retry pattern already used in app/offline/page.tsx.
    return (
      <QueryRetryCard
        tone="error"
        title="حدث خطأ أثناء تحميل الإعلانات"
        onRetry={() => void refetch()}
      />
    );
  }

  return (
    <>
<ListDataStatus isFetching={isFetching} hasData={Boolean(data)} isPlaceholderData={false} />

    <div className="space-y-4">
      {/* Toolbar */}
      <div className="flex items-center justify-between">
        <p className="text-sm-tight font-extrabold text-foreground">
          {total > 0 ? arabicCount(total, AR_AD) : 'لا توجد نتائج'}
          {q && <> بحثاً عن «<span className="font-medium">{q}</span>»</>}
        </p>
        <div className="flex items-center gap-2">
          <div className="flex gap-1" role="group" aria-label="طريقة العرض">
            <button type="button" onClick={() => setView('grid')}
              aria-label="عرض شبكي" aria-pressed={view === 'grid'}
              className={cn('inline-flex min-h-11 min-w-11 sm:min-h-10 sm:min-w-10 items-center justify-center rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background', view === 'grid' ? 'bg-muted' : 'hover:bg-muted/50')}>
              <LayoutGrid className="h-4 w-4" aria-hidden="true" />
            </button>
            <button type="button" onClick={() => setView('list')}
              aria-label="عرض قائمة" aria-pressed={view === 'list'}
              className={cn('inline-flex min-h-11 min-w-11 sm:min-h-10 sm:min-w-10 items-center justify-center rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background', view === 'list' ? 'bg-muted' : 'hover:bg-muted/50')}>
              <LayoutList className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>

      {/* Results */}
      {items.length === 0 ? (
        <>
        <EmptyState
          icon={<Search className="h-10 w-10" />}
          title="لا توجد إعلانات"
          description={q ? `لم نجد نتائج لـ «${q}». جرّب كلمة أقصر أو غيّر المدينة أو امسح الفلاتر.` : 'لا توجد إعلانات مطابقة. جرّب توسيع البحث أو تصفّح التصنيفات.'}
          action={
            <div className="flex flex-col items-center gap-2 sm:flex-row">
              {(hasActiveFilters || q) && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    filters.clear(hasActiveFilters && q ? ['q'] : [], 'push');
                  }}
                >
                  {hasActiveFilters ? 'مسح الفلاتر' : 'عرض كل الإعلانات'}
                </Button>
              )}
              <Button variant="default" size="sm" asChild>
                <IntentPrefetchLink href={ROUTES.home} prefetch={false}>العودة للرئيسية</IntentPrefetchLink>
              </Button>
            </div>
          }
        />
        <EmptySearchSuggestions />
        </>
      ) : view === 'grid' ? (
        <div className={cn(LIST_CARD_GRID_CLASS)}>
          {items.map((ad, i) => <AdCard key={ad.id} ad={ad} context="catalog" designLayout priority={i === 0} />)}
        </div>
      ) : (
        <div className="space-y-3">
          {items.map((ad, i) => <AdListItem key={ad.id} ad={ad} priority={i === 0} />)}
        </div>
      )}

      {items.length > 0 && (
        <InfiniteScrollTrigger
          hasNextPage={Boolean(hasNextPage)}
          isFetchingNextPage={isFetchingNextPage}
          isError={isFetchNextPageError}
          onLoadMore={loadMore}
        />
      )}
    </div>
    </>
  );
}
