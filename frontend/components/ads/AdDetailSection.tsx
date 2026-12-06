'use client';

import dynamic from 'next/dynamic';
/**
 * AdDetail.tsx accepts an `isFavorited` prop (defaulting
 * to false) and useIsFavorited() was fully implemented and covered by
 * its own 5-case test suite, but this — the only real caller of
 * AdDetail — never called the hook or passed the prop through. Every
 * ad detail page always rendered the heart as "not saved" on first
 * load, even for ads the user had already favorited.
 *
 * UX-FIX (frontend audit P2-03): previously seeded the shared
 * favorites.ids() Set via useFavorites({ limit: 100 }) — the backend's
 * max page size — fetching the user's entire favorites list just to
 * check one ad, and silently wrong for any ad favorited past page 1 of
 * >100 favorites. Now uses useFavoriteCheck(id), backed by the real
 * GET /favorites/:adId/check endpoint, which seeds the same Set with
 * just this one ad's id if favorited — useIsFavorited() below still
 * reads that Set exactly as before, so toggling stays in sync the same
 * way it always did.
 */
import { useEffect, useState } from 'react';
import IntentPrefetchLink from '@/components/navigation/IntentPrefetchLink';
import { AdDetail }       from '@/components/ads/AdDetail';
import { AdBreadcrumb }   from '@/components/ads/AdBreadcrumb';
import { LazySection } from '@/components/shared/LazySection';
import { AdDetailsSkeleton } from '@/components/shared/skeletons/AdDetailsSkeleton';
import { EmptyState }     from '@/components/shared/feedback/EmptyState';
import { OfflineQueryFallback } from '@/components/shared/feedback/OfflineQueryFallback';
import { OfflineStaleDataNotice } from '@/components/shared/feedback/OfflineStaleDataNotice';
import { useAd }          from '@/hooks/queries/useAds';
import { useFavoriteCheck, useIsFavorited } from '@/hooks/queries/useFavorites';
import { selectUser, useAuthStore } from '@/store/auth.store';
import { parseApiError }  from '@/lib/errorParser';
import { ROUTES }         from '@/lib/constants';
import { track }          from '@/lib/analytics';
import { cn } from '@/lib/utils';
import { PublicAccountBlockedState } from '@/components/shared/feedback/PublicAccountBlockedState';
import { SearchX, AlertTriangle } from 'lucide-react';
import { Skeleton } from '@/components/shared/ui/Skeleton';
import { AdCardSkeleton } from '@/components/shared/skeletons/AdCardSkeleton';

const RelatedAds = dynamic(
  () => import('@/components/ads/RelatedAds').then((module) => module.RelatedAds),
  // mirrors the section's own skeleton: horizontal on phones, grid on larger screens
  { loading: () => (
      <div className="mt-8">
        <Skeleton className="mb-4 h-7 w-40" aria-hidden="true" />
        <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3 xl:grid-cols-4" aria-hidden="true">
          <AdCardSkeleton />
          <AdCardSkeleton />
          <div className="hidden lg:block"><AdCardSkeleton /></div>
          <div className="hidden xl:block"><AdCardSkeleton /></div>
        </div>
      </div>
    ) },
);

export function AdDetailSection({ id }: { id: string }) {
  const { data: ad, isLoading, isFetching, isError, error, refetch } = useAd(id);
  const currentUser = useAuthStore(selectUser);
  const [authMounted, setAuthMounted] = useState(false);
  useEffect(() => setAuthMounted(true), []);
  // Keep owner-only bottom spacing hydration-safe, just like AdDetail.
  const isOwnAd = Boolean(authMounted && ad && currentUser?.id === ad.user.id);
  // Warms the shared favorites.ids() Set with just this ad's status —
  // no-ops (query disabled) when the user isn't authenticated, same as
  // useFavorites' `enabled` check.
  useFavoriteCheck(id);
  const isFavorited = useIsFavorited(id);

  // Gap #7 (product analytics): fires once per successful ad load —
  // dependent on ad.id (not just `ad`) so it doesn't re-fire on every
  // refetch/refresh of the same ad's data (e.g. a favorites toggle
  // invalidating this query), only when the visitor actually lands on
  // a (possibly different) ad.
  useEffect(() => {
    if (ad?.id) track('AD_VIEW', { adId: ad.id, categoryId: ad.category?.id });
  }, [ad?.id, ad?.category?.id]);

  // A confirmed moderation response overrides any previously cached detail.
  // Network errors may retain stale content, but a 403 block must not.
  if (isError && parseApiError(error).code === 'PUBLIC_ACCOUNT_BLOCKED') {
    return <PublicAccountBlockedState />;
  }

  // UX-FIX: route-level loading.tsx already shows AdDetailsSkeleton
  // during the initial server navigation, but any client-side refetch
  // of useAd() (e.g. this query going stale/invalidated while the user
  // is still on the page) fell back to a plain centered LoadingSpinner
  // that wiped the whole layout — a jarring mismatch with the richer
  // skeleton the user already saw once. Same skeleton both times.
  // role="status"/aria-live/aria-busy added here (AdDetailsSkeleton's
  // own internals stay aria-hidden, matching loading.tsx's usage) so
  // screen-reader users still get a "loading" announcement, same as
  // the LoadingSpinner this replaces.
  if (isLoading && !ad) {
    return (
      <OfflineQueryFallback
        title="الإعلان غير متاح دون اتصال"
        loading={isLoading}
        fallback={
          <div role="status" aria-live="polite" aria-busy="true">
            <span className="sr-only">جارٍ تحميل الإعلان…</span>
            <AdDetailsSkeleton />
          </div>
        }
      />
    );
  }

  // this used to be `if (!ad) return null;`, which fired
  // on *any* fetch failure — network blip, 500, or a genuinely deleted
  // ad — and rendered a completely blank page with no message and no
  // way to recover. Splitting on statusCode lets a real 404 (ad doesn't
  // exist / was removed) show a distinct "not found" message with a
  // way back to browsing, while every other failure (network, 5xx)
  // gets the same recoverable retry pattern already used in
  // SearchResults/ServiceListingsGrid, since retrying might actually work.
  // Keep the last successful detail visible when only its background refresh failed.
  // A refetch error must not mask valid cached content.
  if (!ad) {
    const parsedError = isError ? parseApiError(error) : null;
    if (parsedError?.code === 'PUBLIC_ACCOUNT_BLOCKED') return <PublicAccountBlockedState />;
    const status = parsedError?.statusCode ?? 404;

    if (status === 404) {
      return (
        <EmptyState
          icon={<SearchX className="h-10 w-10" />}
          title="الإعلان غير موجود"
          description="ربما تم حذف هذا الإعلان أو أن الرابط غير صحيح"
          action={
            <IntentPrefetchLink
              href={ROUTES.search}
              prefetch={false}
              className="text-sm text-primary hover:underline"
            >
              تصفح الإعلانات
            </IntentPrefetchLink>
          }
        />
      );
    }

    return (
      <OfflineQueryFallback
        title="الإعلان غير متاح دون اتصال"
        fallback={
          <EmptyState
            icon={<AlertTriangle className="h-10 w-10" />}
            title="حدث خطأ أثناء تحميل الإعلان"
            description="تعذّر تحميل تفاصيل هذا الإعلان، حاول مرة أخرى"
            action={
              <button
                type="button"
                disabled={isFetching}
                aria-busy={isFetching}
                onClick={() => { if (!isFetching) void refetch(); }}
                className="text-sm text-primary hover:underline disabled:cursor-not-allowed disabled:opacity-60"
              >
                {isFetching ? 'جارٍ إعادة المحاولة…' : 'إعادة المحاولة'}
              </button>
            }
          />
        }
      />
    );
  }

  return (
    <div className={cn('space-y-6', !isOwnAd && 'pb-sticky-contact')}>
      {isError && <OfflineStaleDataNotice onRetry={() => { if (!isFetching) void refetch(); }} isFetching={isFetching} />}
      <AdBreadcrumb ad={ad} />
      <AdDetail ad={ad} isFavorited={isFavorited} />
      <LazySection minHeight={240} rootMargin="64px 0px" whenIdle>
        <RelatedAds adId={id} />
      </LazySection>
    </div>
  );
}
