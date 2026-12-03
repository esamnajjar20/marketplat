'use client';

import dynamic from 'next/dynamic';
import {
  useAuthStore,
  selectIsAuthenticated,
  selectIsAuthResolving,
  selectIsHydrated,
} from '@/store/auth.store';

// Keep Sonner and the SSE consumer out of anonymous/public bundles. This
// runtime is downloaded only after the persisted session has been verified.
const NotificationRuntime = dynamic(
  () => import('@/components/notifications/NotificationRuntime').then((module) => module.NotificationRuntime),
  { ssr: false, loading: () => null },
);

/** Mounts exactly once at the application root, including public routes. */
export function AuthenticatedNotificationLayer() {
  const isAuthenticated = useAuthStore(selectIsAuthenticated);
  const isHydrated = useAuthStore(selectIsHydrated);
  const isAuthResolving = useAuthStore(selectIsAuthResolving);

  if (!isHydrated || isAuthResolving || !isAuthenticated) return null;
  return <NotificationRuntime />;
}
