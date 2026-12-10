export function getStoreAnalyticsScreenState({ restoring, signedIn, loading, hasData, error }: {
  restoring: boolean;
  signedIn: boolean;
  loading: boolean;
  hasData: boolean;
  error: boolean;
}) {
  if (restoring) return 'loading';
  if (!signedIn) return 'sign-in';
  if (loading) return 'loading';
  if (hasData) return 'data';
  return error ? 'error' : 'loading';
}
