export function sellerProfileEditorState({ restoring, signedIn, loading, loaded, error }: {
  restoring: boolean;
  signedIn: boolean;
  loading: boolean;
  loaded: boolean;
  error: boolean;
}) {
  if (restoring) return 'loading';
  if (!signedIn) return 'sign-in';
  if (loading) return 'loading';
  if (error) return 'error';
  return loaded ? 'form' : 'loading';
}
