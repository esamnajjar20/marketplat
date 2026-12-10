export function serviceProviderHoursState({ restoring, signedIn, loading, profile, error }: {
  restoring: boolean;
  signedIn: boolean;
  loading: boolean;
  profile: boolean | undefined;
  error: boolean;
}) {
  if (restoring) return 'loading';
  if (!signedIn) return 'sign-in';
  if (loading) return 'loading';
  if (error) return 'error';
  if (profile === undefined) return 'loading';
  return profile ? 'editor' : 'no-profile';
}
