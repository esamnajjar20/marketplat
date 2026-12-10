'use client';

import { QueryRetryCard } from '@/components/shared/feedback/QueryRetryCard';

import { useInfiniteQuery } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { ProductCard } from './ProductCard';
import { ProductCardSkeleton } from '@/components/shared/skeletons/ProductCardSkeleton';
import { EmptyState } from '@/components/shared/feedback/EmptyState';
import { OfflineQueryFallback } from '@/components/shared/feedback/OfflineQueryFallback';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import { ListDataStatus } from '@/components/shared/feedback/ListDataStatus';
import { PullToRefresh } from '@/components/shared/ui/PullToRefresh';
import { productsApi } from '@/api/products.api';
import { cn } from '@/lib/utils';
import { ListViewToggle } from '@/components/shared/list/ListViewToggle';
import { LIST_CARD_GRID_CLASS } from '@/components/shared/list/ListPageShell';
import { InfiniteScrollTrigger } from '@/components/shared/list/InfiniteScrollTrigger';
import { BrowseCityHint } from '@/components/shared/BrowseCityHint';
import { useNetworkPolicy } from '@/hooks/useNetworkPolicy';
import { getStablePageSize } from '@/lib/networkPolicy';
import type { ProductAvailability, ProductSortField, ProductWithStore } from '@/types/product.types';
import { queryKeys } from '@/lib/queryKeys';
import { offlineMeta } from '@/lib/apiPagination';
import { getOfflineList, saveOfflineList, OFFLINE_LIST_KEYS, OFFLINE_LIST_LIMITS } from '@/lib/offlineListCache';
import { getOfflineBrowseSnapshot, saveOfflineBrowseSnapshot } from '@/lib/offlineBrowseSnapshots';
import type { BrowsePage } from '@/types/browse.types';
import { CACHE_TTL } from '@/lib/constants';
import { canonicalBrowseSearchParams, getBrowseNumber, getBrowseParam, parseBrowseSearchParams, serializeBrowseSearchParams, SSR_BROWSE_PAGE_SIZE, type BrowseSearchParams } from '@/lib/browseSearchParams';
import { useEffect, useMemo } from 'react';
import { useSearchParams } from 'next/navigation';
import { Skeleton } from '@/components/shared/ui/Skeleton';
import { arabicCount, AR_PRODUCT } from '@/lib/arabicPlural';

/**
 * GET /products directory grid — mirrors StoresGrid's layout/behavior
 * exactly (same loading/error/empty states and infinite pagination).
 * The Server Page supplies the initial URL filters as serializable props.
 * useProducts() with no storeId returns
 * ProductWithStore rows across every store (see products.api.ts's
 * getAll — same unwrapPaginated shape StoresGrid already consumes via
 * useStores), so no new API or hook was needed for this page.
 *
 * Each card shows its parent store's name/logo above the product
 * (see the store-attribution row below) so a product never reads as
 * ownerless in this cross-store view — StoreProducts.tsx doesn't need
 * this same treatment since it's already scoped to one store's page.
 */
interface ProductsGridProps {
  initialPage?: BrowsePage<ProductWithStore> | null;
  initialPageUpdatedAt?: number;
  searchParams?: BrowseSearchParams;
}

export function ProductsGrid({ initialPage, initialPageUpdatedAt, searchParams: initialSearchParams = {} }: ProductsGridProps = {}) {
  const isOnline = useOnlineStatus();
  const liveSearchParams = useSearchParams();
  const liveQueryString = liveSearchParams.toString();
  const searchParams = useMemo(() => parseBrowseSearchParams(liveQueryString), [liveQueryString]);
  // The server seed belongs only to the URL that produced it. Filter changes
  // update useSearchParams through the native History API; never reuse the
  // previous route's first page as initialData for a different query key.
  const seedMatchesUrl = canonicalBrowseSearchParams(initialSearchParams) === canonicalBrowseSearchParams(new URLSearchParams(liveQueryString));
  const seededInitialPage = seedMatchesUrl ? initialPage : undefined;
  const search = getBrowseParam(searchParams, 'search');
  const city = getBrowseParam(searchParams, 'city');
  const categoryId = getBrowseParam(searchParams, 'categoryId');
  const sortBy = (getBrowseParam(searchParams, 'sortBy') as ProductSortField) ?? 'createdAt';
  const sortOrder = (getBrowseParam(searchParams, 'sortOrder') as 'asc' | 'desc') ?? 'desc';
  // PROMO-1 (): reads the same ?hasPromotion=true query param
  // PromotedProductsSection's "عرض الكل" CTA links to — no filter
  // toggle UI here yet (that's the fuller scope), just making
  // the URL param this page already receives actually take effect.
  const hasPromotion = getBrowseParam(searchParams, 'hasPromotion') === 'true' ? true : undefined;
  const availability = getBrowseParam(searchParams, 'availability') as ProductAvailability | undefined;
  const minPrice = getBrowseNumber(searchParams, 'minPrice');
  const maxPrice = getBrowseNumber(searchParams, 'maxPrice');
  const view = getBrowseParam(searchParams, 'view') === 'list' ? 'list' : 'grid';

  const networkPolicy = useNetworkPolicy();
  const pageSize = initialPage ? SSR_BROWSE_PAGE_SIZE : getStablePageSize(12, networkPolicy);

  // Only the unfiltered, default-sorted first page belongs in the generic
  // grid snapshot. Filtered/search results must never replace it.
  const isBaseOfflineBrowse = !search && !city && !categoryId && hasPromotion === undefined
    && availability === undefined && minPrice === undefined && maxPrice === undefined
    && sortBy === 'createdAt' && sortOrder === 'desc';
  const query = useInfiniteQuery({
    queryKey: queryKeys.products.infinite({ search, city, categoryId, sortBy, sortOrder, hasPromotion, availability, minPrice, maxPrice, pageSize }),
    initialPageParam: 1,
    initialData: seededInitialPage ? { pages: [seededInitialPage], pageParams: [1] } : undefined,
    initialDataUpdatedAt: seededInitialPage ? initialPageUpdatedAt : undefined,
    staleTime: CACHE_TTL.adsList,
    queryFn: async ({ pageParam, signal }) => {
      try {
        const page = await productsApi.getAll({
          search, city, categoryId, sortBy, sortOrder, hasPromotion, availability, minPrice, maxPrice, page: pageParam, limit: pageSize,
        }, { signal }).then((r) => r.data.data);
        if (pageParam === 1 && Array.isArray(page?.items)) {
          saveOfflineBrowseSnapshot('products', { search: search || undefined, city: city || undefined, categoryId: categoryId || undefined, sortBy, sortOrder, hasPromotion: hasPromotion ?? undefined, availability, minPrice, maxPrice }, page.items);
          if (isBaseOfflineBrowse) saveOfflineList(OFFLINE_LIST_KEYS.productsGridBrowse, page.items, OFFLINE_LIST_LIMITS.productsGridBrowse);
        }
        return page;
      } catch (error) {
        if (signal.aborted || (typeof error === 'object' && error !== null && 'code' in error && (error as { code?: unknown }).code === 'ERR_CANCELED')) throw error;
        if (pageParam === 1) {
          const snapshot = getOfflineBrowseSnapshot<ProductWithStore>('products', { search: search || undefined, city: city || undefined, categoryId: categoryId || undefined, sortBy, sortOrder, hasPromotion: hasPromotion ?? undefined, availability, minPrice, maxPrice });
          if (snapshot?.items.length) return { items: snapshot.items, meta: offlineMeta(snapshot.items.length) };
          if (isBaseOfflineBrowse) {
            const cached = getOfflineList<ProductWithStore>(OFFLINE_LIST_KEYS.productsGridBrowse);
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
    saveOfflineBrowseSnapshot('products', {
      search: search || undefined,
      city: city || undefined,
      categoryId: categoryId || undefined,
      sortBy,
      sortOrder,
      hasPromotion: hasPromotion ?? undefined,
      availability,
      minPrice,
      maxPrice,
    }, seededInitialPage.items);
    if (isBaseOfflineBrowse) {
      saveOfflineList(OFFLINE_LIST_KEYS.productsGridBrowse, seededInitialPage.items, OFFLINE_LIST_LIMITS.productsGridBrowse);
    }
  }, [seededInitialPage, search, city, categoryId, sortBy, sortOrder, hasPromotion, availability, minPrice, maxPrice, isBaseOfflineBrowse]);

  const { data, isLoading, isFetching, isError, refetch, fetchNextPage, hasNextPage, isFetchingNextPage, isFetchNextPageError } = query;
  const items = data?.pages.flatMap((pageData) => pageData?.items ?? []) ?? [];
  const firstMeta = data?.pages[0]?.meta;
  const total = firstMeta?.total ?? items.length;
  const loadMore = () => { void fetchNextPage(); };


  if (isLoading && !data) {
    return (
      <OfflineQueryFallback
        title="لا توجد نسخة محفوظة من المنتجات"
        loading={isLoading}
        description="لا تتوفر بيانات المنتجات المخزنة على هذا الجهاز. اتصل بالإنترنت لتحميلها ثم حاول مرة أخرى."
        fallback={
      <div className="space-y-4">
        <Skeleton className="h-5 w-32 rounded" />
        <div className={cn(LIST_CARD_GRID_CLASS)}>
          {Array.from({ length: 12 }).map((_, i) => <ProductCardSkeleton key={i} />)}
        </div>
      </div>
        }
      />
    );
  }

  if (isError && !isOnline) {
    return (
      <OfflineQueryFallback
        fallback={null}
        title="لا توجد نسخة محفوظة من المنتجات"
        description="لا تتوفر بيانات المنتجات المخزنة على هذا الجهاز. اتصل بالإنترنت لتحميلها ثم حاول مرة أخرى."
      />
    );
  }

  if (isError) {
    return (
      <QueryRetryCard
        tone="error"
        title="حدث خطأ أثناء تحميل المنتجات"
        onRetry={() => void refetch()}
      />
    );
  }

  return (
    <PullToRefresh onRefresh={() => refetch()}>
      <ListDataStatus isFetching={isFetching} hasData={Boolean(data)} isPlaceholderData={false} />
      <div className="space-y-4">
        {/* Directory toolbar; saved searches are managed from the search page. */}
        <div className="space-y-1.5">
          {/* The grid only filters by the URL ?city= param, so the hint must
              describe that filter: show it only when a city filter is active
              and name that city, never the profile/guest browse city. */}
          {city ? <BrowseCityHint activeCity={city} /> : null}
          <div className="flex items-center justify-between">
            <p className="min-w-0 text-sm-tight font-extrabold text-foreground">
              {total > 0 ? arabicCount(total, AR_PRODUCT) : 'لا توجد نتائج'}
              {search && <> بحثاً عن «<span className="font-medium">{search}</span>»</>}
            </p>
            <ListViewToggle value={view} searchParamsString={serializeBrowseSearchParams(searchParams)} />
          </div>
        </div>

      {items.length === 0 ? (
        <EmptyState
          icon={<Search className="h-10 w-10" />}
          title="لا توجد منتجات"
          description={search ? `لم نجد نتائج لـ "${search}"` : 'لا توجد منتجات مطابقة لهذه الفلاتر'}
        />
      ) : (
        // DESKTOP-AUDIT-06: the app never used the 2xl breakpoint
        // anywhere — the container's own 1400px cap kept things from
        // looking broken on very wide screens, but capped at
        // lg:grid-cols-4 that just meant wider empty gutters past
        // ~1600px instead of an extra column of actual content. Same
        // change applied to ServiceListingsGrid/search+ads
        // SearchResults/StoresGrid.
        <div className={cn(view === 'list' ? 'grid grid-cols-1 gap-3' : LIST_CARD_GRID_CLASS, 'min-w-0')}>
          {items.map((product, i) => (
            <div key={product.id} className="space-y-1.5">
              <ProductCard product={product} storeId={product.store.id} context="catalog" density={view === 'list' ? 'compact' : 'default'} layout={view} priority={i === 0} />
            </div>
          ))}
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
    </PullToRefresh>
  );
}
