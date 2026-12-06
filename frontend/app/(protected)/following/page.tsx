import type { Metadata } from 'next';
import dynamic from 'next/dynamic';
import { Skeleton } from '@/components/shared/ui/Skeleton';
import { buildMetadata } from '@/lib/seo';

export const metadata: Metadata = buildMetadata({ title: 'متابعاتي', noIndex: true });

const MyFollowingList = dynamic(
  () =>
    import('@/components/follows/FollowTargetList').then(
      (module) => module.MyFollowingList,
    ),
  { loading: () => (
      <div className="mx-auto max-w-2xl space-y-3 px-4 py-6" dir="rtl" aria-hidden="true">
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="flex items-center gap-3">
            <Skeleton className="h-12 w-12 rounded-full" />
            <div className="flex-1 space-y-2">
              <Skeleton className="h-4 w-32" />
              <Skeleton className="h-3 w-20" />
            </div>
          </div>
        ))}
      </div>
    ) },
);

export default function FollowingPage() {
  return <div className="mx-auto max-w-2xl px-4 py-6"><h1 className="mb-5 text-2xl font-bold">متابعاتي</h1><MyFollowingList /></div>;
}
