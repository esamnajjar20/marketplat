'use client';

import dynamic from 'next/dynamic';
import { Suspense } from 'react';
import { ListPageShell, LIST_CARD_GRID_CLASS } from '@/components/shared/list/ListPageShell';
import { AdCardSkeleton } from '@/components/shared/skeletons/AdCardSkeleton';
import type { BrowsePage } from '@/types/browse.types';
import type { AdListItem } from '@/types/ad.types';
import type { BrowseSearchParams } from '@/lib/browseSearchParams';
import { APP_NAME } from '@/lib/constants';

const SearchFilters = dynamic(
  () => import('@/components/ads/SearchFilters').then((module) => module.SearchFilters),
  { ssr: false, loading: () => <div className="min-h-10" aria-hidden="true" /> },
);
const SearchFiltersSheet = dynamic(
  () => import('@/components/ads/SearchFiltersSheet').then((module) => module.SearchFiltersSheet),
  { ssr: false, loading: () => <div className="min-h-10" aria-hidden="true" /> },
);
const SearchSortBarWrapper = dynamic(
  () => import('@/components/ads/SearchSortBarWrapper').then((module) => module.SearchSortBarWrapper),
  // CLS-ADS-01: placeholder must reserve the REAL toolbar height
  // (SelectTrigger is min-h-[--control-height] = 44px), not 40px — the
  // 4px shortfall pushed the results grid down on hydration.
  { ssr: false, loading: () => <div className="min-h-11" aria-hidden="true" /> },
);
const AdCategoryChips = dynamic(
  () => import('@/components/ads/AdCategoryChips').then((module) => module.AdCategoryChips),
  // CLS-ADS-01: chips render at min-h-9 + pb-0.5 (~38px); reserve 40px
  // instead of 32px so the grid below doesn't shift when they load.
  { ssr: false, loading: () => <div className="min-h-10" aria-hidden="true" /> },
);
const SearchResults = dynamic(
  () => import('@/components/ads/SearchResults').then((module) => module.SearchResults),
  {
    loading: () => (
      <div className="space-y-3 py-4" role="status" aria-live="polite">
        <p className="text-sm text-muted-foreground">جارٍ تحميل الإعلانات…</p>
        <div className={LIST_CARD_GRID_CLASS}>
          {Array.from({ length: 6 }, (_, i) => (
            <AdCardSkeleton key={i} />
          ))}
        </div>
      </div>
    ),
  },
);

/**
 * صفحة الإعلانات العامة — نفس نمط صفحة المنتجات (تصميم المرجع):
 * عنوان بدون أيقونة، شريط بحث/ترتيب، شرائح تصنيفات، ثم الشبكة.
 */
interface AdsPageClientProps {
  initialPage?: BrowsePage<AdListItem> | null;
  initialPageUpdatedAt?: number;
  searchParams?: BrowseSearchParams;
}

export function AdsPageClient({ initialPage, initialPageUpdatedAt, searchParams }: AdsPageClientProps = {}) {
  return (
    <ListPageShell
      title="الإعلانات"
      description={`تصفح كل الإعلانات المنشورة في ${APP_NAME}`}
      className="bg-[var(--color-page)] dark:bg-background"
      toolbar={
        <div className="flex w-full flex-col gap-3">
          {/* LCP-SSR-02: each ssr:false dynamic bails out of server
              rendering; without a LOCAL Suspense boundary the bailout
              propagates to the route segment boundary and the WHOLE /ads
              page (title, toolbar, results grid) falls back to
              client-only rendering — the live HTML shipped nothing but
              loading.tsx skeletons. Containing each bailout here lets
              the rest of the tree SSR. */}
          <div className="min-w-0 w-full">
            <Suspense fallback={<div className="min-h-11" aria-hidden="true" />}>
              <SearchSortBarWrapper />
            </Suspense>
          </div>
          <Suspense fallback={<div className="min-h-10" aria-hidden="true" />}>
            <AdCategoryChips />
          </Suspense>
          <div className="lg:hidden">
            <Suspense fallback={<div className="min-h-10" aria-hidden="true" />}>
              <SearchFiltersSheet />
            </Suspense>
          </div>
        </div>
      }
      sidebar={
        <Suspense fallback={<div className="min-h-10" aria-hidden="true" />}>
          <SearchFilters />
        </Suspense>
      }
    >
      <SearchResults initialPage={initialPage} initialPageUpdatedAt={initialPageUpdatedAt} searchParams={searchParams} />
    </ListPageShell>
  );
}
