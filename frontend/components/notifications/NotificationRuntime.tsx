'use client';

import { NotificationToasts } from '@/components/notifications/NotificationToasts';

/**
 * The authenticated SSE consumer + critical-notification toasts.
 * The Toaster host itself is mounted globally (GlobalToaster in AppProviders)
 * so toasts also render for anonymous visitors (login/register errors, auth
 * gates). A second Toaster here would render every toast twice.
 */
export function NotificationRuntime() {
  return <NotificationToasts />;
}
