import { Skeleton } from '@/components/shared/ui/Skeleton';

/**
 * ChatWindowSkeleton — single source for the conversation-pane loading state.
 * Used by ChatWindow's query-loading branch, the conversation page's Suspense
 * fallback and the route loading.tsx (via PageLoadingState variant="chat"),
 * so opening a conversation shows ONE stable skeleton instead of stacked
 * spinner -> skeleton layers.
 */
export function ChatWindowSkeleton() {
  return (
    <div className="mx-auto flex h-full min-h-0 w-full max-w-2xl flex-col" role="status" aria-label="جارٍ تحميل المحادثة">
      <div className="flex items-center gap-3 border-b border-border px-4 py-3">
        <Skeleton className="h-5 w-5" />
        <Skeleton className="h-10 w-10 rounded-full" />
        <div className="flex-1 space-y-1">
          <Skeleton className="h-4 w-28" />
          <Skeleton className="h-3 w-16" />
        </div>
      </div>
      <div className="flex flex-1 flex-col gap-3 px-4 py-4">
        <Skeleton className="h-10 w-2/5 self-start rounded-2xl rounded-ss-sm" />
        <Skeleton className="h-10 w-1/2 self-end rounded-2xl rounded-se-sm" />
        <Skeleton className="h-10 w-1/3 self-start rounded-2xl rounded-ss-sm" />
        <Skeleton className="h-16 w-3/5 self-end rounded-2xl rounded-se-sm" />
        <Skeleton className="h-10 w-2/5 self-start rounded-2xl rounded-ss-sm" />
        <Skeleton className="h-10 w-1/2 self-end rounded-2xl rounded-se-sm" />
        <Skeleton className="h-14 w-3/5 self-start rounded-2xl rounded-ss-sm" />
      </div>
      <div className="flex items-center gap-2 border-t border-border px-3 py-3">
        <Skeleton className="h-10 w-10 rounded-full" />
        <Skeleton className="h-11 flex-1 rounded-full" />
        <Skeleton className="h-10 w-10 rounded-full" />
      </div>
    </div>
  );
}
