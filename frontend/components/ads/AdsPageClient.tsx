'use client';

import dynamic from 'next/dynamic';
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
          <div className="min-w-0 w-full">
            <SearchSortBarWrapper />
          </div>
          <AdCategoryChips />
          <div className="lg:hidden">
            <SearchFiltersSheet />
          </div>
        </div>
      }
      sidebar={<SearchFilters />}
    >
      <SearchResults initialPage={initialPage} initialPageUpdatedAt={initialPageUpdatedAt} searchParams={searchParams} />
    </ListPageShell>
  );
}
