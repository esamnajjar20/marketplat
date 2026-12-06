import type { Metadata } from 'next';
import dynamic from 'next/dynamic';
import { RequestListSkeleton } from '@/components/requests/RequestListSkeleton';
import { buildMetadata } from '@/lib/seo';

export const metadata: Metadata = buildMetadata({ title: 'عروضي', noIndex: true });

const MyRequestOffersPage = dynamic(
  () => import('@/components/requests/MyRequestOffersPageClient'),
  { loading: () => (
      <div className="mx-auto max-w-3xl p-4" dir="rtl">
        <RequestListSkeleton />
      </div>
    ) },
);

export default function Page() {
  return <MyRequestOffersPage />;
}
