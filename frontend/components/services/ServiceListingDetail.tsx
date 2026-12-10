'use client';

import { useStickyCtaVisible } from '@/hooks/useStickyCtaVisible';
import { useIsSelf } from '@/hooks/useIsSelf';
import { useMemo, useState, useEffect, type ReactNode } from 'react';
import { Clock, Eye } from 'lucide-react';
import { ServiceListingGallery } from '@/components/services/ServiceListingGallery';
import { FavoriteButton } from '@/components/shared/FavoriteButton';
// PERF-BUNDLE-DETAIL-01: الأزرار الثانوية كسولة (LazyDetailActions).
import {
  LazyShareAdButton as ShareAdButton,
  LazyReportServiceButton as ReportServiceButton,
  LazySaveOfflineButton as SaveOfflineButton,
} from '@/components/shared/LazyDetailActions';
import { ProviderContactCard } from '@/components/services/ProviderContactCard';
import { MessageUserButtonGate } from '@/components/profile/MessageUserButtonGate';
import { DetailSafetyTips } from '@/components/shared/DetailSafetyTips';
import { ServiceTypeAttributesDisplay } from '@/components/services/ServiceTypeAttributesDisplay';
import { ServiceListingMatches } from '@/components/services/ServiceListingMatches';
import { LazySection } from '@/components/shared/LazySection';
import { ROUTES, APP_URL } from '@/lib/constants';
import { formatRelativeTime, formatServicePrice } from '@/lib/formatters';
import { cn } from '@/lib/utils';
import {
  DETAIL_PANEL_PADDED,
  DETAIL_PRICE_PANEL,
  DETAIL_SECTION_TITLE,
  TAG_AVAILABLE,
  TAG_WARNING,
  TAG_OUT,
  TAG_MUTED,
  STICKY_BAR,
} from '@/components/shared/detail/detailTokens';
import type { ServiceListingWithProvider, ServiceLocationType } from '@/types/service.types';
import { DOMAIN_STATUS_LABELS } from '@marketplat/contracts/labels';

interface Props {
  listing: ServiceListingWithProvider;
  /** Primary CTA only (e.g. طلب خدمة) — messaging lives on ProviderContactCard */
  action?: ReactNode;
}

const LOCATION_LABELS: Record<ServiceLocationType, string> = DOMAIN_STATUS_LABELS.serviceLocation;

export function ServiceListingDetail({ listing, action }: Props) {
  const stickyCta = useStickyCtaVisible();
  const [now, setNow] = useState<number | null>(null);

  useEffect(() => {
    setNow(Date.now());
  }, []);

  const validImages = useMemo(
    () => (Array.isArray(listing.images) ? listing.images : []).filter(
      (image) => typeof image === 'string' && image.trim().length > 0,
    ),
    [listing.images],
  );
  const shareUrl = `${APP_URL}${ROUTES.serviceDetail(listing.id)}`;

  const providerUserId = listing.provider.sellerProfile?.userId;
  const isOwnListing = useIsSelf(providerUserId);

  return (
    <>
      <div className="flex flex-col gap-6 md:flex-row md:gap-8">
        {/* ── Main column ── */}
        <div className="min-w-0 flex-1 space-y-6 lg:w-2/3">
          <ServiceListingGallery images={validImages} title={listing.title} />

          {/* Title + price */}
          <header className="space-y-2">
            <div className="flex flex-wrap items-start justify-between gap-2">
              {/* DETAILS-DESIGN-01: on lg the title moves to the sidebar
                  top; this copy serves mobile only. */}
              <h1 className="text-xl font-bold leading-snug tracking-tight sm:text-2xl lg:hidden">
                {listing.title}
              </h1>
              {/* DETAILS-DESIGN-03: labeled action buttons, same pattern as
                  the ad and product detail pages. */}
              <div className="flex flex-wrap items-center gap-2">
                <FavoriteButton entityType="SERVICE_LISTING" entityId={listing.id} warm showLabel />
                {/* SAVE-ENTITY-SERVICE-01: saves the API response + every
                    image so the service page opens offline. */}
                <SaveOfflineButton
                  type="service"
                  id={listing.id}
                  title={listing.title}
                  subtitle={listing.price != null ? String(listing.price) : null}
                  city={null}
                  thumbnail={listing.images?.[0] ?? null}
                  imageUrls={listing.images ?? []}
                />
                {/* SHARE-QR-WIRE-SERVICE: extra carries the service
                    location type (منزلي / عند مقدم الخدمة / عن بُعد). */}
                <ShareAdButton
                  title={listing.title}
                  url={shareUrl}
                  variant="button"
                  qrPayload={{
                    kind: 'service',
                    title: listing.title,
                    price: listing.price ?? null,
                    city: '',
                    extra: LOCATION_LABELS[listing.serviceLocation] ?? '',
                    desc: listing.description ?? '',
                  }}
                />
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {/* Mobile price; on lg the sidebar price panel shows it
                  (DETAILS-DESIGN-02). */}
              <p className="text-lg font-semibold text-primary lg:hidden">
                {formatServicePrice(listing.pricingType, listing.price)}
              </p>
              {listing.provider.availabilityStatus === 'AVAILABLE' ? (
                <span className={TAG_AVAILABLE}>متاح الآن</span>
              ) : listing.provider.availabilityStatus === 'BUSY' ? (
                <span className={TAG_WARNING}>مشغول حاليًا</span>
              ) : listing.provider.availabilityStatus === 'UNAVAILABLE' ? (
                <span className={TAG_OUT}>غير متاح حاليًا</span>
              ) : (
                <span className={TAG_MUTED}>حالة التوفر غير محددة</span>
              )}
              {listing.provider.sellerProfile?.verified && (
                <span className={TAG_AVAILABLE}>
                  <svg className="h-3 w-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M5 12l5 5 9-10"/></svg>
                  مقدم موثّق
                </span>
              )}
              {LOCATION_LABELS[listing.serviceLocation] && (
                <span className={TAG_MUTED}>{LOCATION_LABELS[listing.serviceLocation]}</span>
              )}
            </div>
            <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
              {listing.durationEstimate && (
                <span className="inline-flex items-center gap-1">
                  <Clock className="h-3.5 w-3.5" aria-hidden />
                  {listing.durationEstimate}
                </span>
              )}
              <span className="inline-flex items-center gap-1">
                <Eye className="h-3.5 w-3.5" aria-hidden />
                {listing.views} مشاهدة
              </span>
              <span>{now === null ? '—' : formatRelativeTime(listing.createdAt, now)}</span>
            </div>
          </header>

          <ServiceTypeAttributesDisplay listing={listing} />
          <LazySection minHeight={220} rootMargin="160px 0px" whenIdle>
            <ServiceListingMatches listingId={listing.id} />
          </LazySection>

          {/* Description */}
          {listing.description && (
            <div className={DETAIL_PANEL_PADDED}>
              <h2 className={cn(DETAIL_SECTION_TITLE, 'mb-2')}>التفاصيل</h2>
              <p className="whitespace-pre-wrap text-sm leading-relaxed text-foreground/90">
                {listing.description}
              </p>
            </div>
          )}

          <DetailSafetyTips variant="service" />

          {/* CTA + Provider — mobile (desktop has sidebar) */}
          <div className="space-y-3 md:hidden">
            {/* The primary action lives in the sticky bar below on mobile; a second
                inline copy rendered the same button twice on screen. */}
            <div>
              <h2 className={cn(DETAIL_SECTION_TITLE, 'mb-2')}>مقدم الخدمة</h2>
              <ProviderContactCard listing={listing} />
            </div>
          </div>

          <div className="flex justify-end">
            <ReportServiceButton serviceListingId={listing.id} />
          </div>
        </div>

        {/* ── Desktop sidebar ── */}
        <aside className="hidden w-full shrink-0 space-y-4 lg:block lg:w-1/3">
          <div className="space-y-4">
            {/* DETAILS-DESIGN-01/02: desktop title + price panel, matching
                the ad and product sidebars. */}
            <h1 className="text-xl font-bold leading-snug tracking-tight">
              {listing.title}
            </h1>
            <div className={DETAIL_PRICE_PANEL}>
              <div className="text-sm text-muted-foreground">السعر</div>
              <div className="text-3xl font-bold tabular-nums text-primary">
                {formatServicePrice(listing.pricingType, listing.price)}
              </div>
            </div>
            {action && (
              <div className={DETAIL_PANEL_PADDED}>
                {action}
              </div>
            )}
            <ProviderContactCard listing={listing} />
          </div>
        </aside>
      </div>


      {/* Mobile sticky CTA — primary action only (no pinned price) */}
      {(action || (providerUserId && !isOwnListing)) && (
        <div className={cn(STICKY_BAR, 'md:hidden', stickyCta.transitionClass, stickyCta.hiddenClass)}>
          {action ? (
            <div className="w-full flex-1">{action}</div>
          ) : providerUserId && !isOwnListing ? (
            <MessageUserButtonGate
              targetUserId={providerUserId}
              size="lg"
              variant="default"
              label="راسل مقدم الخدمة"
              context={{ type: 'service', id: listing.id }}
              className="w-full flex-1 gap-1.5 rounded-xl font-bold"
            />
          ) : null}
        </div>
      )}

    </>
  );
}
