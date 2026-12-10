import type { Metadata } from 'next';
import { SavedPaymentsPageClient } from '@/components/payments/SavedPaymentsPageClient';
import { buildMetadata } from '@/lib/seo';
import IntentPrefetchLink from '@/components/navigation/IntentPrefetchLink';
import { ArrowRight } from 'lucide-react';

export const metadata: Metadata = buildMetadata({
  title: 'المحفوظات — دفع وبطاقات',
  path: '/saved-payments',
  noIndex: true,
});

export default function SavedPaymentsPage() {
  return (
    <div className="container mx-auto max-w-2xl space-y-6 px-4 py-8">
      <IntentPrefetchLink href="/offline?tab=payments" className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-border bg-card px-3 text-sm font-medium text-primary hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" prefetch={false}>
        <ArrowRight className="h-4 w-4" aria-hidden="true" />
        مركز العمل دون اتصال
      </IntentPrefetchLink>
      <header className="space-y-2">
        <h1 className="text-2xl font-extrabold leading-tight sm:text-3xl">جهات الدفع وبطاقات النت</h1>
        <p className="max-w-prose text-sm leading-relaxed text-muted-foreground sm:text-base">
          أضف جهات الدفع والبطاقات وعدّلها وابحث فيها. تُحفظ هذه البيانات في هذا المتصفح فقط.
        </p>
      </header>
      <SavedPaymentsPageClient />
    </div>
  );
}
