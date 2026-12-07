'use client';

import { QueryRetryCard } from '@/components/shared/feedback/QueryRetryCard';

import { cn } from '@/lib/utils';
import { ListViewToggle } from '@/components/shared/list/ListViewToggle';
import { LIST_STORE_GRID_CLASS } from '@/components/shared/list/ListPageShell';

import { useInfiniteQuery } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { StoreCard } from './StoreCard';
import { StoreCardSkeleton } from '@/components/shared/skeletons/StoreCardSkeleton';
import { EmptyState } from '@/components/shared/feedback/EmptyState';
import { OfflineQueryFallback } from '@/components/shared/feedback/OfflineQueryFallback';
import { ListDataStatus } from '@/components/shared/feedback/ListDataStatus';
import { storesApi } from '@/api/stores.api';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import { InfiniteScrollTrigger } from '@/components/shared/list/InfiniteScrollTrigger';
import type { StoreSortField, StoreDirectoryItem } from '@/types/store.types';
import { useNetworkPolicy } from '@/hooks/useNetworkPolicy';
import { getStablePageSize } from '@/lib/networkPolicy';
import { queryKeys } from '@/lib/queryKeys';
import type { BrowsePage } from '@/types/browse.types';
import { CACHE_TTL } from '@/lib/constants';
import { useMemo } from 'react';
import { useSearchParams } from 'next/navigation';
import { canonicalBrowseSearchParams, getBrowseParam, parseBrowseSearchParams, serializeBrowseSearchParams, SSR_BROWSE_PAGE_SIZE, type BrowseSearchParams } from '@/lib/browseSearchParams';
import { Skeleton } from '@/components/shared/ui/Skeleton';
import { arabicCount, AR_STORE } from '@/lib/arabicPlural';

/** GET /stores directory grid. Route filters arrive from the Server Page as props. */
interface StoresGridProps {
  initialPage?: BrowsePage<StoreDirectoryItem> | null;
  initialPageUpdatedAt?: number;
  searchParams?: BrowseSearchParams;
}

export function StoresGrid({ initialPage, initialPageUpdatedAt, searchParams: initialSearchParams = {} }: StoresGridProps = {}) {
  const isOnline = useOnlineStatus();
  const liveSearchParams = useSearchParams();
  const liveQueryString = liveSearchParams.toString();
  const searchParams = useMemo(() => parseBrowseSearchParams(liveQueryString), [liveQueryString]);
  const seedMatchesUrl = canonicalBrowseSearchParams(initialSearchParams) === canonicalBrowseSearchParams(new URLSearchParams(liveQueryString));
  const seededInitialPage = seedMatchesUrl ? initialPage : undefined;

  const search = getBrowseParam(searchParams, 'search');
  const city = getBrowseParam(searchParams, 'city');
  const type = getBrowseParam(searchParams, 'type');
  const sortBy = (getBrowseParam(searchParams, 'sortBy') as StoreSortField) ?? 'createdAt';
  const sortOrder = (getBrowseParam(searchParams, 'sortOrder') as 'asc' | 'desc') ?? 'desc';
  const view = getBrowseParam(searchParams, 'view') === 'list' ? 'list' : 'grid';

  const networkPolicy = useNetworkPolicy();
  const pageSize = initialPage ? SSR_BROWSE_PAGE_SIZE : getStablePageSize(12, networkPolicy);

  const query = useInfiniteQuery({
    queryKey: queryKeys.stores.infinite({ search, city, type, sortBy, sortOrder, pageSize }),
    initialPageParam: 1,
    initialData: seededInitialPage ? { pages: [seededInitialPage], pageParams: [1] } : undefined,
    initialDataUpdatedAt: seededInitialPage ? initialPageUpdatedAt : undefined,
    staleTime: CACHE_TTL.adsList,
    queryFn: ({ pageParam, signal }) => storesApi.getAll({ search, city, type, sortBy, sortOrder, page: pageParam, limit: pageSize }, { signal }).then((r) => r.data.data),
    getNextPageParam: (lastPage) => lastPage?.meta?.hasNextPage ? (lastPage.meta.page ?? 1) + 1 : undefined,
  });
  const { data, isLoading, isFetching, isError, refetch, fetchNextPage, hasNextPage, isFetchingNextPage, isFetchNextPageError } = query;


  const items = data?.pages.flatMap((pageData) => pageData?.items ?? []) ?? [];
  const firstMeta = data?.pages[0]?.meta;
  const total = firstMeta?.total ?? items.length;
  const loadMore = () => { void fetchNextPage(); };

  // FIX UX-04: same fix as SearchResults/ServiceListingsGrid — a
  // centered spinner replaced the whole directory on every filter
  // change instead of a skeleton shaped like the actual cards.

  if (isLoading && !data) {
    return (
      <OfflineQueryFallback
        title="لا توجد نسخة محفوظة من المتاجر"
        loading={isLoading}
        description="لا تتوفر بيانات المتاجر المخزنة على هذا الجهاز. اتصل بالإنترنت لتحميلها ثم حاول مرة أخرى."
        fallback={
      <div className="space-y-4">
        <Skeleton className="h-5 w-32 rounded" />
        {/* DESKTOP-AUDIT-05: capped at md:grid-cols-2 with no lg/xl/2xl
            step at all, unlike ProductsGrid/ServiceListingsGrid/
            SearchResults sharing this exact same content column width
            (see the lg:grid-cols-4 sidebar+content split in
            stores/page.tsx) — store cards are horizontal list-style
            (flex row, min-w-0 flex-1 text) so they reflow safely into
            more columns, they just never had the breakpoints to do so. */}
        <div className={cn(LIST_STORE_GRID_CLASS)}>
          {Array.from({ length: 6 }).map((_, i) => <StoreCardSkeleton key={i} />)}
        </div>
      </div>
        }
      />
    );
  }
  if (isError) {
    // STORES-GRID-OFFLINE-01: useStores already caches the unfiltered
    // first page for offline replay. A failure with NO cache while
    // offline is not "an error" in the user's mind — it's "I'm not
    // connected". Same distinction SearchResults.tsx already draws.
    if (!isOnline) {
      return (
        <div className="flex flex-col items-center gap-3 py-12 text-center">
          <p className="text-destructive">تحتاج اتصالاً بالإنترنت لعرض المتاجر</p>
          <p className="max-w-xs text-sm text-muted-foreground">
            لا توجد نسخة محفوظة على الجهاز بعد. افتح التطبيق مرة واحدة
            وأنت متصل ليصبح متاحاً لاحقاً بدون اتصال.
          </p>
        </div>
      );
    }
    return (
      <QueryRetryCard
        tone="error"
        title="حدث خطأ أثناء تحميل المتاجر"
        onRetry={() => void refetch()}
      />
    );
  }

  return (
    <>
      {/* SLOW-NET phase4 */}
      <ListDataStatus isFetching={isFetching} hasData={Boolean(data)} isPlaceholderData={false} />
      <div className="space-y-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
      <p className="min-w-0 text-sm text-muted-foreground">
        {total > 0 ? arabicCount(total, AR_STORE) : 'لا توجد نتائج'}
        {search && <> بحثاً عن «<span className="font-medium text-foreground">{search}</span>»</>}
      </p>
      <ListViewToggle value={view} searchParamsString={serializeBrowseSearchParams(searchParams)} />
      </div>

      {items.length === 0 ? (
        <EmptyState
          icon={<Search className="h-10 w-10" />}
          title="لا توجد متاجر"
          description={search ? `لم نجد نتائج لـ "${search}"` : 'لا توجد متاجر مطابقة لهذه الفلاتر'}
        />
      ) : (
        <div className={cn(view === 'list' ? 'grid grid-cols-1 gap-3' : LIST_STORE_GRID_CLASS, 'min-w-0')}>
          {items.map((store, i) => (
            <StoreCard key={store.id} store={store} density={view === 'list' ? 'compact' : 'default'} layout={view} priority={i === 0} />
          ))}
        </div>
      )}

      {items.length > 0 && (
        <InfiniteScrollTrigger hasNextPage={Boolean(hasNextPage)} isFetchingNextPage={isFetchingNextPage} isError={isFetchNextPageError} onLoadMore={loadMore} />
      )}
    </div>
      </>
  );
}
