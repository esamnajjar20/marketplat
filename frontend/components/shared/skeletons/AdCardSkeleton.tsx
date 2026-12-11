import { Skeleton } from '@/components/shared/ui/Skeleton';
import { CARD_SKELETON_SHELL, CARD_SKELETON_MEDIA, CARD_SKELETON_BODY, CARD_SKELETON_BODY_COMPACT } from '@/components/shared/cards/cardTokens';

/**
 * هيكل بطاقة إعلان — يطابق AdCard الفعلية المسطّحة (صورة مربعة ثم ثلاثة أسطر:
 * السعر، العنوان، المدينة · الوقت) لتجنب قفزة التخطيط.
 * `density="compact"` للشرائط الأفقية في الرئيسية.
 */
export function AdCardSkeleton({ density = 'default' }: { density?: 'default' | 'compact' }) {
  const compact = density === 'compact';
  return (
    <div aria-hidden="true" className={CARD_SKELETON_SHELL}>
      <div className="relative">
        <Skeleton className={CARD_SKELETON_MEDIA} />
        <Skeleton className="absolute end-2 top-2 h-9 w-9 rounded-full" />
      </div>
      <div className={compact ? CARD_SKELETON_BODY_COMPACT : CARD_SKELETON_BODY}>
        <Skeleton className="h-5 w-2/5" />
        <Skeleton className="h-3.5 w-4/5" />
        <Skeleton className="h-3.5 w-3/5" />
        <Skeleton className="h-3 w-1/2" />
      </div>
    </div>
  );
}
