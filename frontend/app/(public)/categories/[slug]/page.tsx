import type { Metadata }    from 'next';
import { DesktopOnly } from '@/components/shared/layout/DesktopOnly';
import dynamic from 'next/dynamic';
import { notFound } from 'next/navigation';
import { Suspense, cache } from 'react';
import { HydrationBoundary, dehydrate } from '@tanstack/react-query';
import { getQueryClient }   from '@/lib/queryClient';
import { fetchPublicBrowsePage, prefetchCategories } from '@/lib/prefetch';
import { buildCategoryMetadata } from '@/lib/seo';
import { LoadingState } from '@/components/shared/feedback/LoadingState';
import { fetchServerApi, ServerApiHttpError } from '@/lib/server/serverApiFetch';
import { queryKeys } from '@/lib/queryKeys';
import { SSR_BROWSE_PAGE_SIZE, getBrowseEnum, getBrowseNumber, getBrowseParam, normalizePriceRange } from '@/lib/browseSearchParams';
import type { AdListItem } from '@/types/ad.types';
import type { Category } from '@/types/category.types';
import type { BrowsePage } from '@/types/browse.types';
import type { BrowseSearchParams } from '@/lib/browseSearchParams';
import { Skeleton } from '@/components/shared/ui/Skeleton';

interface Props { params: Promise<{ slug: string }>; searchParams?: Promise<BrowseSearchParams> }

const CategoryHero = dynamic(
  () => import('@/components/home/CategoryHero').then((module) => module.CategoryHero),
  // matches the hero's own loading state + final header height (~h-16)
  { loading: () => <Skeleton className="h-16 rounded-lg" aria-hidden="true" /> },
);
const SearchFilters = dynamic(
  () => import('@/components/ads/SearchFilters').then((module) => module.SearchFilters),
  { loading: () => <div className="min-h-20" aria-hidden="true" /> },
);
const SearchFiltersSheet = dynamic(
  () =>
    import('@/components/ads/SearchFiltersSheet').then(
      (module) => module.SearchFiltersSheet,
    ),
  { loading: () => <div className="min-h-10" aria-hidden="true" /> },
);
const SearchSortBarWrapper = dynamic(
  () =>
    import('@/components/ads/SearchSortBarWrapper').then(
      (module) => module.SearchSortBarWrapper,
    ),
  { loading: () => <div className="min-h-10" aria-hidden="true" /> },
);
const SearchResults = dynamic(
  () => import('@/components/ads/SearchResults').then((module) => module.SearchResults),
  {
    loading: () => <LoadingState label="جارٍ تحميل إعلانات الفئة" />,
  },
);

// Metadata and the route body share one category lookup within the request.
// Server fetch helper (API_WORKER binding). The axios SSR call failed on the
// deployed Worker, so the title was always the generic "الفئات" fallback.
const getCachedCategory = cache(async (slug: string) => {
  const r = await fetchServerApi<Category>(`/categories/slug/${encodeURIComponent(slug)}`, { mode: 'no-store', timeoutMs: 5_000 });
  return { data: { data: r.data } };
});

// UX-FIX (audit P2-04): previously called buildCategoryMetadata({ slug,
// name: slug }) — the raw URL slug stood in for the display name, so
// <title>/meta description showed e.g. "electronics-devices — App"
// while the page's own <h1> (CategoryHero, via useCategoryBySlug)
// correctly showed the Arabic name. Same try/catch-with-fallback shape
// already used by ads/[id]/page.tsx and profile/[id]/page.tsx — a
// failed/unknown slug still renders a sane generic title instead of
// throwing out of generateMetadata.
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  try {
    const res = await getCachedCategory(slug);
    const category = res.data.data;
    if (!category) return { title: 'القسم غير موجود' };
    return buildCategoryMetadata({ slug, name: category.nameAr });
  } catch (error) {
    if (error instanceof ServerApiHttpError && error.statusCode === 404) return { title: 'القسم غير موجود' };
    return { title: 'الفئات' };
  }
}

export default async function CategoryPage({ params, searchParams }: Props) {
  const { slug } = await params;
  const routeSearchParams: BrowseSearchParams = searchParams ? await searchParams : {};
  const qc = getQueryClient();
  await prefetchCategories(qc);

  let category: Category | null = null;
  let categoryResolved = false;
  let categoryMissing = false;
  try {
    const response = await getCachedCategory(slug);
    category = response.data.data ?? null;
    categoryResolved = true;
    if (category) qc.setQueryData(queryKeys.categories.slug(slug), category);
  } catch (error) {
    // The API answers an unknown slug with HTTP 404 (CATEGORY_NOT_FOUND): that
    // is a confirmed miss, not a soft failure. Other errors (timeout, 5xx)
    // keep the client retry/offline paths of CategoryHero and SearchResults.
    if (error instanceof ServerApiHttpError && error.statusCode === 404) categoryMissing = true;
  }
  if (categoryMissing) notFound();

  // The API answered successfully but has no such category: render the (public)
  // group 404 (noindex) instead of an empty 200 page. Failures stay soft above.
  if (categoryResolved && !category) notFound();

  const routeCategoryId = getBrowseParam(routeSearchParams, 'categoryId') ?? category?.id;
  const query = getBrowseParam(routeSearchParams, 'q')?.trim() ?? '';
  const searchEnabled = query.length >= 2;
  const { minPrice, maxPrice } = normalizePriceRange(
    getBrowseNumber(routeSearchParams, 'minPrice'),
    getBrowseNumber(routeSearchParams, 'maxPrice'),
  );
  const browseParams = {
    page: 1,
    limit: SSR_BROWSE_PAGE_SIZE,
    q: searchEnabled ? query : undefined,
    categoryId: routeCategoryId,
    city: getBrowseParam(routeSearchParams, 'city'),
    condition: getBrowseEnum(routeSearchParams, 'condition', ['NEW', 'USED', 'REFURBISHED'] as const),
    minPrice,
    maxPrice,
    sortBy: getBrowseEnum(routeSearchParams, 'sortBy', ['createdAt', 'price', 'views'] as const) ?? 'createdAt',
    sortOrder: getBrowseEnum(routeSearchParams, 'sortOrder', ['asc', 'desc'] as const) ?? 'desc',
  };

  let initialPage: BrowsePage<AdListItem> | null = null;
  let initialPageUpdatedAt: number | undefined;
  if (category && routeCategoryId) {
    try {
      initialPage = await fetchPublicBrowsePage<AdListItem>(
        searchEnabled ? '/ads/search' : '/ads',
        browseParams,
        { timeoutMs: 2_500 },
      );
      initialPageUpdatedAt = Date.now();
    } catch {
      // Do not fail the category shell if the optional first-page fetch times out.
    }
  }

  return (
    <div className="container mx-auto w-full max-w-7xl space-y-6 px-3 py-6 sm:px-4 lg:py-8">
      <HydrationBoundary state={dehydrate(qc)}>
        <CategoryHero slug={slug} />
        {/* P0 FIX (layout audit §1): SearchFiltersSheet mirrors /search's
            FIX P1-2 — full filter panel behind a "تصفية" trigger below
            `lg`, so mobile users see results before they see filters. */}
        {/* FIX P2-08 (audit item #8): sort sits next to the filters
            trigger, independent of it, on every breakpoint. */}
        <div className="flex min-h-11 flex-wrap items-center gap-2">
          <Suspense>
            <SearchFiltersSheet categorySlug={slug} />
          </Suspense>
          <div className="min-w-0 flex-1 sm:w-48 sm:flex-none lg:ms-auto">
            <Suspense>
              <SearchSortBarWrapper />
            </Suspense>
          </div>
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-4 gap-6">
          <aside className="hidden lg:col-span-1 lg:block">
            <div className="sticky top-24">
              <DesktopOnly><Suspense><SearchFilters categorySlug={slug} /></Suspense></DesktopOnly>
            </div>
          </aside>
          <div className="lg:col-span-3">
            <Suspense fallback={<LoadingState label="جارٍ تحميل إعلانات الفئة" />}>
              <SearchResults
                categorySlug={slug}
                searchParams={routeSearchParams}
                initialPage={initialPage}
                initialPageUpdatedAt={initialPageUpdatedAt}
              />
            </Suspense>
          </div>
        </div>
      </HydrationBoundary>
    </div>
  );
}
