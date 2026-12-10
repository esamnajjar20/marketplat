'use client';

import { useEffect } from 'react';
import IntentPrefetchLink from '@/components/navigation/IntentPrefetchLink';
import { AlertTriangle } from 'lucide-react';
import { OfflineErrorNotice } from '@/components/shared/feedback/OfflineErrorNotice';
import { Button } from '@/components/shared/ui/Button';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import { ROUTES } from '@/lib/constants';
import { reportClientError, isOfflineChunkLoadError} from '@/lib/errorReporter';

/**
 * this was the only route-level error.tsx in the
 * app that didn't call reportClientError (didn't even destructure `error`)
 * — every sibling boundary (ads/[id]/error.tsx, root error.tsx,
 * (admin)/error.tsx, (protected)/error.tsx) does. Any real render crash
 * on the product page was caught and fully swallowed: nothing in the
 * console, nothing sent anywhere. Brought in line with ads/[id]/error.tsx.
 */
export default function ProductDetailError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const isOnline = useOnlineStatus();

useEffect(() => {
    if (!isOfflineChunkLoadError(error)) {
      reportClientError(error, { boundary: 'ProductDetailError', digest: error.digest });
    }
  }, [error]);

  // OFFLINE-ERROR-01: shared offline UI — see OfflineErrorNotice.
  if (!isOnline) {
    return <OfflineErrorNotice className="container mx-auto max-w-lg px-4 py-16" />;
  }

  return (
    <div className="container mx-auto flex max-w-lg flex-col items-center gap-4 px-4 py-16 text-center">
      <AlertTriangle className="h-10 w-10 text-muted-foreground" />
      <h1 className="text-lg font-semibold">حدث خطأ أثناء عرض المنتج</h1>
      {/* SEC-06: Keep internal error details in telemetry/logs, never in the UI. */}
      <p className="max-w-sm text-sm text-muted-foreground">
        يرجى المحاولة مرة أخرى. إذا استمرت المشكلة، تواصل مع الدعم الفني.
      </p>
      {error.digest && (
        <code className="rounded bg-muted px-2 py-1 text-xs text-muted-foreground">
          رمز الخطأ: {error.digest}
        </code>
      )}
      <div className="flex gap-2">
        <Button type="button" variant="outline" onClick={reset}>
          إعادة المحاولة
        </Button>
        <Button asChild>
          <IntentPrefetchLink href={ROUTES.home} prefetch={false}>الرئيسية</IntentPrefetchLink>
        </Button>
      </div>
    </div>
  );
}
