import { Skeleton } from '@/components/shared/ui/Skeleton';

/**
 * ConversationListSkeleton — single source for the inbox list loading state.
 * Used by ConversationList's query-loading branch, the messages layout's
 * dynamic() chunk fallback and its Suspense fallback, so the sidebar never
 * flashes a spinner between chunk load and data load.
 */
export function ConversationListSkeleton() {
  return (
    <div className="flex flex-col" role="status" aria-label="جارٍ التحميل">
      {Array.from({ length: 8 }).map((_, i) => (
        <div key={i} className="flex items-center gap-3 px-3 py-3">
          <Skeleton className="h-[49px] w-[49px] shrink-0 rounded-full" />
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex justify-between gap-6">
              <Skeleton className="h-3.5 w-1/3" />
              <Skeleton className="h-3 w-10" />
            </div>
            <Skeleton className="h-3 w-2/3" />
          </div>
        </div>
      ))}
    </div>
  );
}
