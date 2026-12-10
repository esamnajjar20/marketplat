'use client';

import { MapPin, Calendar, Heart } from 'lucide-react';
import IntentPrefetchLink from '@/components/navigation/IntentPrefetchLink';
import { Button } from '@/components/shared/ui/Button';
import { badgeVariants } from '@/components/shared/ui/Badge';
import { cn } from '@/lib/utils';
import { ROUTES, CONDITION_LABELS, STATUS_LABELS } from '@/lib/constants';
import { AD_STATUS_VARIANT } from '@/lib/adStatus';
import { formatRelativeTime, formatPrice } from '@/lib/formatters';
import { SaveOfflineButton } from '@/components/shared/SaveOfflineButton';
import { ShareAdButton } from '@/components/ads/ShareAdButton';
import { useAuthStore, selectIsAuthenticated } from '@/store/auth.store';
import { useCategories } from '@/hooks/queries/useCategories';
import { track } from '@/lib/analytics';
import type { Ad } from '@/types/ad.types';
import { DETAIL_PANEL_PADDED } from '@/components/shared/detail/detailTokens';

interface AdDetailMetadataProps {
  ad: Ad;
  favorited: boolean;
  onFavorite: () => void;
  toggleFavoritePending: boolean;
  now: number | null;
  isOwnAd: boolean;
  onStartConversation: () => void;
  startConversationPending: boolean;
}

export function AdDetailMetadata({
  ad,
  favorited,
  onFavorite,
  toggleFavoritePending,
  now,
  isOwnAd,
  onStartConversation,
  startConversationPending,
}: AdDetailMetadataProps) {
  const isAuth = useAuthStore(selectIsAuthenticated);
  const { data: categories } = useCategories();
  const categorySlug = categories?.find((c) => c.id === ad.categoryId)?.slug;
  const categoryUrl = categorySlug ? ROUTES.category(categorySlug) : `/search?categoryId=${ad.categoryId}`;

  const handleCategoryClick = () => {
    track('CATEGORY_BROWSE', { adId: ad.id, categoryId: ad.categoryId });
  };

  const handleStatusClick = () => {
    track('AD_VIEW', { adId: ad.id, status: ad.status });
  };

  const handleConditionClick = () => {
    track('AD_VIEW', { adId: ad.id, condition: ad.condition });
  };

  const conditionLabel = ad.condition ? CONDITION_LABELS[ad.condition] : ad.condition;

  return (
    <div className={cn(DETAIL_PANEL_PADDED, 'space-y-4')}>
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
        <div className="space-y-2">
          {/* DETAILS-DESIGN-01: on lg the title moves to the sidebar top so
              the first desktop screen shows it above the fold; the copy here
              serves mobile only. */}
          <h1 className="text-xl font-bold leading-snug sm:text-2xl lg:hidden">{ad.title}</h1>
          {/* The price panel lives in the desktop-only sidebar, so below lg the
              price was not shown anywhere on the page. */}
          <p className="text-2xl font-bold tabular-nums text-primary lg:hidden" data-testid="ad-mobile-price">
            {formatPrice(ad.price)}
            {ad.isNegotiable ? <span className="ms-2 text-xs font-normal text-muted-foreground">قابل للتفاوض</span> : null}
          </p>
          <div className="flex flex-wrap items-center gap-y-1.5 gap-x-3 text-sm text-muted-foreground">
            <span className="flex items-center gap-1.5"><MapPin className="h-4 w-4" />{ad.city}</span>
            <span className="text-border">|</span>
            <span className="flex items-center gap-1.5"><Calendar className="h-4 w-4" />{now === null ? '—' : formatRelativeTime(ad.createdAt, now)}</span>
            <span className="text-border">|</span>
            <span className="flex items-center gap-1.5">👁 {ad.views} مشاهدة</span>
            <span className="text-border">|</span>
            <span dir="ltr" className="flex items-center gap-1.5 font-mono text-xs">#{ad.id.slice(-8)}</span>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 sm:shrink-0">
          <Button
            variant={favorited ? 'default' : 'outline'}
            size="sm"
            onClick={onFavorite}
            loading={toggleFavoritePending}
            aria-label={favorited ? 'إزالة من المفضلة' : 'إضافة إلى المفضلة'}
            aria-pressed={favorited}
            className="gap-1.5"
          >
            <Heart className={cn('h-4 w-4', favorited && 'fill-current')} aria-hidden="true" />
            {favorited ? 'محفوظ' : 'حفظ الإعلان'}
          </Button>
          <SaveOfflineButton
            type="ad"
            id={ad.id}
            title={ad.title}
            subtitle={ad.price != null ? String(ad.price) : null}
            city={ad.city ?? null}
            thumbnail={ad.images?.[0] ?? null}
            imageUrls={ad.images ?? []}
          />
          {/* DETAILS-DESIGN-03: labeled button like the rest of the row. */}
          <ShareAdButton
            title={ad.title}
            variant="button"
            qrPayload={{
              kind: 'ad',
              title: ad.title,
              price: ad.price ?? null,
              city: ad.city ?? null,
              extra: ad.condition ?? '',
              desc: ad.description?.slice(0, 300) ?? '',
            }}
          />
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        <IntentPrefetchLink
          href={`/search?status=${encodeURIComponent(ad.status)}`}
          aria-label={`عرض الإعلانات بحالة ${STATUS_LABELS[ad.status]}`}
          className={cn(badgeVariants({ variant: AD_STATUS_VARIANT[ad.status] }), 'min-h-11 items-center cursor-pointer hover:opacity-80')}
          onClick={handleStatusClick} prefetch={false}
        >
          {STATUS_LABELS[ad.status]}
        </IntentPrefetchLink>
        {conditionLabel && ad.condition ? (
          <IntentPrefetchLink
            href={`/search?condition=${encodeURIComponent(ad.condition)}`}
            aria-label={`عرض الإعلانات حسب الحالة ${conditionLabel}`}
            className={cn(badgeVariants({ variant: 'secondary' }), 'min-h-11 items-center cursor-pointer hover:opacity-80')}
            onClick={handleConditionClick} prefetch={false}
          >
            {conditionLabel}
          </IntentPrefetchLink>
        ) : null}
        <IntentPrefetchLink
          href={categoryUrl}
          aria-label={`عرض إعلانات التصنيف ${ad.category?.nameAr ?? ad.category?.name ?? 'غير مصنف'}`}
          className={cn(badgeVariants({ variant: 'outline' }), 'min-h-11 items-center cursor-pointer hover:opacity-80')}
          onClick={handleCategoryClick} prefetch={false}
        >
          {ad.category?.nameAr ?? ad.category?.name ?? 'غير مصنف'}
        </IntentPrefetchLink>
      </div>

      {!isOwnAd && isAuth && (
        <Button
          variant="default"
          size="lg"
          className="w-full gap-2 rounded-xl"
          loading={startConversationPending}
          loadingText="جارٍ…"
          onClick={onStartConversation}
        >
          <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /></svg>
          مراسلة البائع
        </Button>
      )}
    </div>
  );
}
