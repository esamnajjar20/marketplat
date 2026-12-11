'use client';

import { useEffect, useMemo, useState } from 'react';
import IntentPrefetchLink from '@/components/navigation/IntentPrefetchLink';
import { Sparkles, ArrowRight } from 'lucide-react';
import { AdCard } from '@/components/ads/AdCard';
import { ProductCard } from '@/components/stores/ProductCard';
import { ServiceListingCard } from '@/components/services/ServiceListingCard';
import { AdCardSkeleton } from '@/components/shared/skeletons/AdCardSkeleton';
import { EmptyState } from '@/components/shared/feedback/EmptyState';
import { Button } from '@/components/shared/ui/Button';
import { useMixedRecommendations } from '@/hooks/queries/useRecommendations';
import { useAds } from '@/hooks/queries/useAds';
import { useProducts } from '@/hooks/queries/useProducts';
import { useServiceListings } from '@/hooks/queries/useServiceListings';
import { buildForYouFeed } from '@/lib/forYouFeed';
import { useAuthStore, selectIsAuthenticated, selectIsHydrated } from '@/store/auth.store';
import { useBrowseCity } from '@/hooks/useBrowseCity';
import { ROUTES } from '@/lib/constants';
import { PageHeader } from '@/components/shared/layout/PageHeader';

const PAGE_LIMIT = 36;
const PER_TYPE = 16;

/**
 * Full-page "اقتراحات لك" — same logic as the home rail, higher limits, 2-col grid.
 */

export type SuggestionsMode = 'suggestions' | 'trending' | 'for-you';

export function SuggestionsPageClient({ mode = 'suggestions' }: { mode?: SuggestionsMode }) {
  const isAuth = useAuthStore(selectIsAuthenticated);
  const isHydrated = useAuthStore(selectIsHydrated);
  const { city, isReady } = useBrowseCity();

  const ready = isHydrated && isReady;
  const cityParam = city ? { city } : {};

  const wantsPersonalized = mode !== 'trending';
  const usePersonalized = isAuth && wantsPersonalized;

  // The mixed endpoint returns all three recommendation rails in one call.
  // This replaces three parallel recommendation requests for guests and
  // keeps the existing personalized scope for signed-in visitors.
  const mixedQ = useMixedRecommendations(
    { limit: PER_TYPE, ...cityParam },
    { enabled: ready, scope: usePersonalized ? 'user' : 'guest' },
  );

  const recAds = mixedQ.data?.ads ?? undefined;
  const recProducts = mixedQ.data?.products ?? undefined;
  const recServices = mixedQ.data?.services ?? undefined;

  const recommendationSettled = mixedQ.isSuccess || mixedQ.isError;
  const fetchFallbackInParallel = mode === 'for-you';
  const fallbackParams = {
    limit: PER_TYPE,
    sortBy: 'createdAt' as const,
    sortOrder: 'desc' as const,
    ...(city ? { city } : {}),
  };
  // On the dedicated feed, overlap the public recent lists with ranking.
  // Other routes retain the demand-only fallback to avoid extra requests.
  const fallbackAdsEnabled = ready && (fetchFallbackInParallel || recommendationSettled) && (recAds?.length ?? 0) < PER_TYPE;
  const fallbackProductsEnabled = ready && (fetchFallbackInParallel || recommendationSettled) && (recProducts?.length ?? 0) < PER_TYPE;
  const fallbackServicesEnabled = ready && (fetchFallbackInParallel || recommendationSettled) && (recServices?.length ?? 0) < PER_TYPE;

  const fallbackAds = useAds(fallbackParams, {
    enabled: fallbackAdsEnabled,
    disableOfflineCache: true,
  });
  const fallbackProducts = useProducts(fallbackParams, { enabled: fallbackProductsEnabled });
  const fallbackServices = useServiceListings(fallbackParams, { enabled: fallbackServicesEnabled });

  const recAdsFeed = Array.isArray(recAds) ? recAds : undefined;
  const recProductsFeed = Array.isArray(recProducts) ? recProducts : undefined;
  const recServicesFeed = Array.isArray(recServices) ? recServices : undefined;
  const fallbackAdItems = fallbackAds.data?.items;
  const fallbackProductItems = fallbackProducts.data?.items;
  const fallbackServiceItems = fallbackServices.data?.items;

  const items = useMemo(
    () =>
      buildForYouFeed(
        {
          ad: { ranked: recAdsFeed, fallback: fallbackAdItems },
          product: { ranked: recProductsFeed, fallback: fallbackProductItems },
          service: { ranked: recServicesFeed, fallback: fallbackServiceItems },
        },
        { limit: PAGE_LIMIT },
      ),
    [
      recAdsFeed,
      recProductsFeed,
      recServicesFeed,
      fallbackAdItems,
      fallbackProductItems,
      fallbackServiceItems,
    ],
  );

  const hasRecommendationContent = items.length > 0;
  const loading =
    ((!ready || mixedQ.isLoading) && !hasRecommendationContent) ||
    (fallbackAdsEnabled && fallbackAds.isLoading) ||
    (fallbackProductsEnabled && fallbackProducts.isLoading) ||
    (fallbackServicesEnabled && fallbackServices.isLoading);

  const [grace, setGrace] = useState(false);
  useEffect(() => {
    if (items.length === 0) return;
    const t = setTimeout(() => setGrace(true), 800);
    return () => clearTimeout(t);
  }, [items.length]);

  const showLoading = loading && items.length === 0 && !grace;

  // SUGGEST-ERR-01: when the recommendations request AND every per-type
  // fallback failed, the old copy ("لا اقتراحات حالياً") described an
  // empty market — misleading. A real failure gets an error-toned state
  // with an explicit retry of every source.
  const allSourcesFailed =
    mixedQ.isError &&
    fallbackAds.isError &&
    fallbackProducts.isError &&
    fallbackServices.isError;
  const retryAll = () => {
    void mixedQ.refetch();
    void fallbackAds.refetch();
    void fallbackProducts.refetch();
    void fallbackServices.refetch();
  };

  return (
    <div className="container mx-auto max-w-7xl space-y-5 px-3 py-5 sm:px-4 sm:py-8">
      <PageHeader
        icon={<Sparkles className="h-6 w-6" />}
        eyebrow={mode === 'trending' ? 'رائج' : usePersonalized ? 'مخصّص لك' : 'رائج'}
        title={mode === 'trending' ? 'الرائج' : 'مخصّص لك'}
        description={mode === 'trending' ? 'المحتوى الأكثر رواجًا واكتشافًا الآن' : usePersonalized ? 'محتوى مختار حسب نشاطك واهتماماتك' : 'سجّل دخولك للحصول على اقتراحات مخصّصة لك'}
        actions={
          <IntentPrefetchLink href={ROUTES.home} className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-border bg-card px-3 text-sm font-medium text-primary shadow-xs hover:border-primary/30 hover:bg-primary-soft/40" prefetch={false}>
            الرئيسية
            <ArrowRight className="h-4 w-4 rtl:rotate-180" aria-hidden />
          </IntentPrefetchLink>
        }
      />

      {/* FOR-YOU-GUEST-01: signed-out visitors get the same public
          trending feed with a small "سجّل دخولك..." hint in the header
          description — easy to miss on the page whose whole promise is
          personalization. A dismissible-free, low-weight banner states
          the value and links to login. Only for-you: /suggestions and
          /trending do not promise personalization. */}
      {mode === 'for-you' && isHydrated && !isAuth && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-primary/25 bg-primary-soft/50 px-4 py-3">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-bold">سجّل دخولك لتخصيص هذه الصفحة لك</p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              ما تراه الآن هو الرائج العام؛ بعد تسجيل الدخول نرتّب المحتوى حسب نشاطك واهتماماتك.
            </p>
          </div>
          <Button asChild size="sm" className="shrink-0">
            <IntentPrefetchLink href={ROUTES.login} prefetch={false}>تسجيل الدخول</IntentPrefetchLink>
          </Button>
        </div>
      )}

      {showLoading ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <AdCardSkeleton key={i} density="compact" />
          ))}
        </div>
      ) : allSourcesFailed ? (
        <EmptyState
          tone="warning"
          icon={<Sparkles className="h-8 w-8" />}
          title="تعذّر تحميل الاقتراحات"
          description="تحقق من اتصالك بالإنترنت ثم أعد المحاولة."
          action={
            <Button variant="outline" onClick={retryAll}>
              إعادة المحاولة
            </Button>
          }
        />
      ) : items.length === 0 ? (
        <EmptyState
          icon={<Sparkles className="h-8 w-8" />}
          title="لا اقتراحات حالياً"
          description="ستظهر هنا اقتراحات عند توفر محتوى في السوق."
          action={
            <IntentPrefetchLink href={mode === 'trending' ? ROUTES.ads : ROUTES.login} className="text-sm font-medium text-primary hover:underline" prefetch={false}>
              {mode === 'trending' ? 'تصفّح الإعلانات' : 'تسجيل الدخول'}
            </IntentPrefetchLink>
          }
        />
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {items.map((item) => (
            <div key={`${item.kind}-${item.data.id}`} className="h-full">
              {item.kind === 'ad' ? (
                <AdCard ad={item.data} context="featured" density="compact" showKind />
              ) : item.kind === 'product' ? (
                <ProductCard product={item.data} context="featured" density="compact" showKind mixedList />
              ) : (
                <ServiceListingCard listing={item.data} context="featured" density="compact" showKind />
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
