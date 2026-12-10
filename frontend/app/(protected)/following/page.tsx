import type { Metadata } from 'next';
import dynamic from 'next/dynamic';
import { Skeleton } from '@/components/shared/ui/Skeleton';
import { LoadingState } from '@/components/shared/feedback/LoadingState';
import { buildMetadata } from '@/lib/seo';

export const metadata: Metadata = buildMetadata({ title: 'متابعاتي', noIndex: true });

const MyFollowingList = dynamic(
  () =>
    import('@/components/follows/FollowTargetList').then(
      (module) => module.MyFollowingList,
    ),
  { loading: () => (
      <>
        <LoadingState label="جارٍ تحميل المتابعات" hideLabel className="sr-only" />
        <div className="space-y-3" aria-hidden="true">
          {Array.from({ length: 4 }, (_, i) => (
            <div key={i} className="flex items-center gap-3 rounded-2xl border border-border/70 bg-card p-3 sm:p-4">
              <Skeleton className="h-12 w-12 rounded-full" />
              <div className="flex-1 space-y-2">
                <Skeleton className="h-4 w-32" />
                <Skeleton className="h-3 w-20" />
              </div>
            </div>
          ))}
        </div>
      </>
    ) },
);

export default function FollowingPage() {
  return (
    <div className="mx-auto max-w-2xl space-y-5 px-4 py-6">
      <header>
        <h1 className="text-2xl font-extrabold text-foreground">متابعاتي</h1>
        <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
          الحسابات والمتاجر والفئات التي تتابعها.
        </p>
      </header>
      <MyFollowingList />
    </div>
  );
}
