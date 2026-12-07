import dynamic from 'next/dynamic';
import { Suspense } from 'react';
import IntentPrefetchLink from '@/components/navigation/IntentPrefetchLink';
import { ArrowRight } from 'lucide-react';
import { ROUTES } from '@/lib/constants';
import type { Metadata } from 'next';
import { buildMetadata } from '@/lib/seo';
import { Skeleton } from '@/components/shared/ui/Skeleton';

export const metadata: Metadata = buildMetadata({ title: 'نشر طلب', noIndex: true });

/** Shared form-shaped loading state for the chunk fallback and the Suspense fallback. */
function RequestFormSkeleton() {
  return (
    <div className="mx-auto w-full max-w-3xl space-y-4 p-4" role="status" aria-label="جارٍ تحميل النموذج">
      <Skeleton className="h-10 w-full rounded-xl" />
      <Skeleton className="h-24 w-full rounded-xl" />
      <div className="grid grid-cols-2 gap-3">
        <Skeleton className="h-10 rounded-xl" />
        <Skeleton className="h-10 rounded-xl" />
      </div>
      <Skeleton className="h-11 w-36 rounded-xl" />
    </div>
  );
}

const CreateRequestForm = dynamic(
  () =>
    import('@/components/requests/CreateRequestForm').then(
      (module) => module.CreateRequestForm,
    ),
  { loading: () => <RequestFormSkeleton /> },
);

/**
 * Next.js 15 requires any client
 * component that calls `useSearchParams()` to be wrapped in a <Suspense>
 * boundary — otherwise Next's static-prerender pass for the route throws
 * ("useSearchParams() should be wrapped in a suspense boundary"), which
 * the nearest error boundary catches and shows as "حدث خطأ أثناء تحميل
 * هذه الصفحة". That prerender pass runs when the SW warms this route
 * (it was recently added to PERSONAL_SHELL_ROUTES_ESSENTIAL), which is
 * exactly when the bug started showing up.
 *
 * CreateRequestForm reads `?draftId=` via useSearchParams, so it must
 * sit inside Suspense. The boundary is placed at the route level (not
 * inside the component) so its fallback renders in the page shell and
 * the rest of the layout stays interactive while it resolves.
 *
 * UX: Stepper من 4 خطوات داخل CreateRequestForm.
 */
export default function NewRequestPage() {
  return (
    <div className="mx-auto max-w-5xl space-y-4 px-3 pb-12 sm:px-4" dir="rtl">
      <div>
        <IntentPrefetchLink
          href={ROUTES.requests}
          className="inline-flex min-h-11 items-center gap-1 sm:min-h-10 rounded-lg px-2 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2" prefetch={false}
        >
          <ArrowRight className="h-4 w-4" aria-hidden />
          سوق الطلبات
        </IntentPrefetchLink>
        <h1 className="mt-2 text-xl font-bold tracking-tight text-foreground">نشر طلب / احتياج</h1>
        <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
          أربع خطوات بسيطة: اختر النوع، اكتب التفاصيل، حدّد الميزانية، ثم راجع وانشر.
        </p>
      </div>
      <Suspense fallback={<RequestFormSkeleton />}>
        <CreateRequestForm />
      </Suspense>
    </div>
  );
}
