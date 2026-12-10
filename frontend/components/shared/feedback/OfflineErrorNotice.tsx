'use client';

import { Button } from '@/components/shared/ui/Button';
import { cn } from '@/lib/utils';

export interface OfflineErrorNoticeProps {
  /** Wrapper layout classes — each boundary keeps its own min-height/container styling. */
  className?: string;
}

/**
 * OFFLINE-ERROR-01: shared "device is offline" UI for route-level error
 * boundaries. Extracted from (protected)/error.tsx so every boundary —
 * root, (public), (protected), (admin), (auth), and the ads/products
 * detail pages — shows the same network-specific message instead of the
 * generic "حدث خطأ" copy when the throw was caused by a dropped
 * connection. On Gaza's intermittent links the most common cause of a
 * route-level throw is a failed fetch, not a bug in the page; the
 * generic copy reads as "the app is broken" and misleads the user.
 *
 * Recovery is a full reload rather than reset(): reconnecting fires the
 * browser 'online' event, but the cleanest recovery reissues both the
 * RSC payload and any in-flight query.
 */
export function OfflineErrorNotice({ className }: OfflineErrorNoticeProps) {
  return (
    <div
      className={cn('flex flex-col items-center justify-center gap-4 p-8 text-center', className)}
    >
      <span className="text-5xl" aria-hidden>
        📶
      </span>
      <h2 className="text-xl font-semibold">لا يتوفر اتصال بالإنترنت</h2>
      <p className="max-w-sm text-sm text-muted-foreground">
        تحقّق من اتصالك بالشبكة ثم حاول مجدداً. أي بيانات محفوظة محلياً ستبقى كما هي.
      </p>
      <Button onClick={() => window.location.reload()}>حاول مجدداً</Button>
    </div>
  );
}
