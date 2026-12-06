import { Skeleton } from '@/components/shared/ui/Skeleton';

function CardTile() {
  return (
    <div className="overflow-hidden rounded-2xl border border-border bg-card">
      <Skeleton className="aspect-[4/3] w-full rounded-none rounded-t-2xl" />
      <div className="space-y-2 p-3">
        <Skeleton className="h-3.5 w-4/5" />
        <Skeleton className="h-3 w-3/5" />
      </div>
    </div>
  );
}

/**
 * StoreDetailSkeleton — single source for the store page loading state.
 * Used by StoreDetailClient's query-loading branch and by PageLoadingState
 * variant="store" (route loading.tsx), so the page never flashes a spinner
 * between the route skeleton and the data.
 */
export function StoreDetailSkeleton() {
  return (
    <div className="mx-auto max-w-3xl space-y-0 pb-8" role="status" aria-label="جارٍ تحميل المتجر">
      <Skeleton className="h-36 w-full rounded-none" />
      <div className="-mt-10 flex flex-col items-center gap-2 px-4">
        <Skeleton className="h-20 w-20 rounded-full border-4 border-white" />
        <Skeleton className="h-5 w-36" />
        <div className="flex gap-2">
          <Skeleton className="h-6 w-16 rounded-full" />
          <Skeleton className="h-6 w-16 rounded-full" />
        </div>
        <Skeleton className="h-4 w-48" />
      </div>
      <div className="mt-4 space-y-3 px-4">
        <Skeleton className="h-12 w-full rounded-2xl" />
        <Skeleton className="h-11 w-full rounded-2xl" />
        <div className="flex justify-center gap-2">
          {Array.from({ length: 5 }).map((_, i) => (
            <Skeleton key={i} className="h-8 w-14 rounded-full" />
          ))}
        </div>
        <div className="grid grid-cols-2 gap-3 pt-2">
          <CardTile />
          <CardTile />
        </div>
      </div>
    </div>
  );
}
