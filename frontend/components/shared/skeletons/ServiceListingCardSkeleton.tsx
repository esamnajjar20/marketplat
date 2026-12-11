import { Skeleton } from '@/components/shared/ui/Skeleton';
import { CARD_SKELETON_SHELL, CARD_SKELETON_MEDIA, CARD_SKELETON_BODY, CARD_SKELETON_BODY_COMPACT } from '@/components/shared/cards/cardTokens';

/**
 * هيكل بطاقة خدمة — يطابق ServiceListingCard (شبكة MarketCard المسطّحة):
 * صورة مربعة ثم سعر وعنوان وسطر ميتا.
 */
export function ServiceListingCardSkeleton({
  density = 'default',
}: {
  density?: 'default' | 'compact';
}) {
  const compact = density === 'compact';
  return (
    <div aria-hidden="true" className={CARD_SKELETON_SHELL}>
      <div className="relative">
        <Skeleton className={CARD_SKELETON_MEDIA} />
        <Skeleton className="absolute end-2 top-2 h-9 w-9 rounded-full" />
      </div>
      <div className={compact ? CARD_SKELETON_BODY_COMPACT : CARD_SKELETON_BODY}>
        <Skeleton className="h-5 w-1/2" />
        <Skeleton className="h-3.5 w-4/5" />
        <Skeleton className="h-3.5 w-3/5" />
        <Skeleton className="h-3 w-1/2" />
      </div>
    </div>
  );
}
