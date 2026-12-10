'use client';

import dynamic from 'next/dynamic';
import { RequireProfileGate } from '@/components/shared/gates/RequireProfileGate';
import { useMyServiceProvider } from '@/hooks/queries/useServiceProviders';
import { ROUTES } from '@/lib/constants';
import { LoadingState } from '@/components/shared/feedback/LoadingState';

const ServiceListingForm = dynamic(
  () =>
    import('@/components/services/ServiceListingForm').then(
      (module) => module.ServiceListingForm,
    ),
  { loading: () => <LoadingState label="جارٍ تحميل نموذج الخدمة" /> },
);

/**
 * Gates service-listing creation behind having a ServiceProvider
 * profile — mirrors CreateAdGate/CreateProductGate. Previously
 * /my-services/new mounted ServiceListingForm directly with no
 * client-side check.
 */
export function CreateServiceListingGate() {
  const query = useMyServiceProvider();

  return (
    <RequireProfileGate
      query={query}
      setupHref={ROUTES.settings.serviceProvider}
      from={ROUTES.myServiceCreate}
      title="فعّل ملف مقدم الخدمة أولاً"
      description="تحتاج إلى تفعيل ملف مقدم خدمة قبل أن تتمكن من نشر خدماتك"
      ctaLabel="تفعيل ملف مقدم خدمة"
    >
      <ServiceListingForm mode="create" />
    </RequireProfileGate>
  );
}
