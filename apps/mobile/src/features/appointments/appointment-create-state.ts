export function getAppointmentCreateState({ isRestoring, signedIn, loadingProvider, providerId }: {
  isRestoring: boolean;
  signedIn: boolean;
  loadingProvider: boolean;
  providerId: string;
}) {
  if (isRestoring) return 'loading';
  if (!signedIn) return 'sign-in';
  if (loadingProvider) return 'loading';
  return providerId ? 'ready' : 'unavailable';
}
