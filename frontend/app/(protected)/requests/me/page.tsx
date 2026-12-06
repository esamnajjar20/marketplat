import dynamic from 'next/dynamic';
import { Skeleton } from '@/components/shared/ui/Skeleton';

const MyRequestsPage = dynamic(
  () => import('@/components/requests/MyRequestsPageClient'),
  { loading: () => (
      <div className="mx-auto max-w-5xl space-y-3 p-4" dir="rtl" aria-hidden="true">
        {Array.from({ length: 3 }, (_, i) => (
          <Skeleton key={i} className="h-24 rounded-2xl" />
        ))}
      </div>
    ) },
);

export default function Page() {
  return <MyRequestsPage />;
}
