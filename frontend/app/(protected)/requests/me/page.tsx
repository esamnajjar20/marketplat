import type { Metadata } from 'next';
import dynamic from 'next/dynamic';
import { RequestListSkeleton } from '@/components/requests/RequestListSkeleton';
import { buildMetadata } from '@/lib/seo';

export const metadata: Metadata = buildMetadata({ title: 'طلباتي', noIndex: true });

const MyRequestsPage = dynamic(
  () => import('@/components/requests/MyRequestsPageClient'),
  { loading: () => (
      <div className="mx-auto max-w-5xl p-4" dir="rtl">
        <RequestListSkeleton />
      </div>
    ) },
);

export default function Page() {
  return <MyRequestsPage />;
}
