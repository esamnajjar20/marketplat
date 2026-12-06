import { Skeleton } from '@/components/shared/ui/Skeleton';
import { AdCardSkeleton } from '@/components/shared/skeletons/AdCardSkeleton';
import { ProductCardSkeleton } from '@/components/shared/skeletons/ProductCardSkeleton';
import { ServiceListingCardSkeleton } from '@/components/shared/skeletons/ServiceListingCardSkeleton';
import { StoreCardSkeleton } from '@/components/shared/skeletons/StoreCardSkeleton';

/**
 * HOME-FLICKER-01: shown by next/dynamic while a lazy home section's JS chunk
 * loads. Same shape and height as LazySection's own placeholder, so there is no
 * blank frame between "skeleton" and "section skeleton" while scrolling.
 *
 * PERF-LOAD-01: content-visibility + intrinsic size so off-screen fallbacks
 * cost almost no paint work until they approach the viewport.
 */
type HomeSectionCardKind = 'generic' | 'ad' | 'product' | 'service' | 'store';

const CARD_COMPONENTS = {
  ad: AdCardSkeleton,
  product: ProductCardSkeleton,
  service: ServiceListingCardSkeleton,
  store: StoreCardSkeleton,
} as const;

/** Matches HomeScrollRailItem widths so the rail doesn't shift on swap. */
const CARD_WIDTHS: Record<Exclude<HomeSectionCardKind, 'generic'>, string> = {
  ad: 'w-[min(64vw,220px)] min-w-[160px] sm:w-[210px] md:w-[240px]',
  store: 'w-[min(64vw,220px)] min-w-[160px] sm:w-[210px] md:w-[240px]',
  product: 'w-[min(52vw,190px)] min-w-[160px] sm:w-[190px] md:w-[210px]',
  service: 'w-[min(52vw,190px)] min-w-[160px] sm:w-[190px] md:w-[210px]',
};

export function HomeSectionFallback({ minHeight = 240, card = 'generic' }: { minHeight?: number; card?: HomeSectionCardKind }) {
  const Card = card === 'generic' ? null : CARD_COMPONENTS[card];
  return (
    <div
      className="container mx-auto max-w-7xl space-y-3 px-4 py-2 sm:py-3"
      style={{
        minHeight,
        contentVisibility: 'auto',
        containIntrinsicSize: `auto ${minHeight}px`,
      }}
      aria-hidden
    >
      <div className="flex items-center justify-between gap-3">
        <Skeleton className="h-5 w-36" />
        <Skeleton className="h-4 w-16" />
      </div>
      {Card ? (
        <div className="flex gap-3 overflow-hidden">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className={`shrink-0 ${CARD_WIDTHS[card as Exclude<HomeSectionCardKind, 'generic'>]}`}>
              <Card />
            </div>
          ))}
        </div>
      ) : (
        <div className="flex gap-3 overflow-hidden sm:grid sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="aspect-[4/3] w-40 shrink-0 rounded-xl sm:w-auto" />
          ))}
        </div>
      )}
    </div>
  );
}
