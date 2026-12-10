import type { Metadata } from 'next';
import { Suspense } from 'react';
import { CreateServiceListingGate } from '@/components/services/CreateServiceListingGate';
import { LoadingState } from '@/components/shared/feedback/LoadingState';
import { buildMetadata } from '@/lib/seo';

export const metadata: Metadata = buildMetadata({ title: 'خدمة جديدة', noIndex: true });

export default function NewServiceListingPage() {
  return (
    // DESKTOP-AUDIT-05: see ads/create/page.tsx's matching comment.
    <div className="container mx-auto px-4 py-6 max-w-5xl">
      <header className="mb-6 space-y-2">
        <h1 className="text-2xl font-extrabold text-foreground">نشر خدمة جديدة</h1>
        <p className="max-w-prose text-sm leading-relaxed text-muted-foreground">
          صف الخدمة التي تقدمها وأضف تفاصيلها قبل النشر.
        </p>
      </header>
      {/* FIX NEXT15-SEARCHPARAMS-SUSPENSE — see products/new/page.tsx
          for the full rationale (ServiceListingForm reads ?draftId=). */}
      <Suspense
        fallback={
          <LoadingState label="جارٍ تحميل نموذج الخدمة" />
        }
      >
        <CreateServiceListingGate />
      </Suspense>
    </div>
  );
}
