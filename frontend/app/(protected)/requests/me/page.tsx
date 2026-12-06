import dynamic from 'next/dynamic';
import { RequestListSkeleton } from '@/components/requests/RequestListSkeleton';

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
