import dynamic from 'next/dynamic';
import { Suspense } from 'react';
import IntentPrefetchLink from '@/components/navigation/IntentPrefetchLink';
import { ArrowRight } from 'lucide-react';
import { LoadingSpinner } from '@/components/shared/feedback/LoadingSpinner';
import { ROUTES } from '@/lib/constants';
import type { Metadata } from 'next';
import { buildMetadata } from '@/lib/seo';

export const metadata: Metadata = buildMetadata({ title: 'نشر طلب', noIndex: true });

const CreateRequestForm = dynamic(
  () =>
    import('@/components/requests/CreateRequestForm').then(
      (module) => module.CreateRequestForm,
    ),
  { loading: () => <LoadingSpinner /> },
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
          className="inline-flex min-h-10 items-center gap-1 rounded-lg px-2 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2" prefetch={false}
        >
          <ArrowRight className="h-4 w-4" aria-hidden />
          سوق الطلبات
        </IntentPrefetchLink>
        <h1 className="mt-2 text-xl font-bold tracking-tight text-foreground">نشر طلب / احتياج</h1>
        <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
          أربع خطوات بسيطة: اختر النوع، اكتب التفاصيل، حدّد الميزانية، ثم راجع وانشر.
        </p>
      </div>
      <Suspense
        fallback={
          <div className="flex justify-center py-12">
            <LoadingSpinner />
          </div>
        }
      >
        <CreateRequestForm />
      </Suspense>
    </div>
  );
}
