/**
 * Message queries use a cursor (`before`) for historical pages. A newly sent
 * or SSE-delivered message belongs only to the newest window; writing it into
 * an older page causes duplicates and breaks the history boundary.
 */
export function isNewestConversationMessagesQueryKey(queryKey: readonly unknown[]): boolean {
  const params = queryKey[4];
  if (!params || typeof params !== 'object') return true;
  const before = (params as { before?: unknown }).before;
  return before === undefined || before === null || before === '';
}
