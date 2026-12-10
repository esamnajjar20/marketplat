export function getActivityEmptyState({ loading, error, group, query }: {
  loading: boolean;
  error: string | null;
  group: string;
  query: string;
}) {
  if (loading) return 'loading';
  if (error) return 'error';
  return group !== 'ALL' || query.trim() ? 'filtered' : 'empty';
}
