'use client';

import { useTheme } from 'next-themes';
import { Toaster } from 'sonner';
import { NotificationToasts } from '@/components/notifications/NotificationToasts';

/** The notification transport and toast host share one authenticated lifetime. */
export function NotificationRuntime() {
  const { resolvedTheme } = useTheme();

  return (
    <>
      <Toaster
        position="top-center"
        dir="rtl"
        richColors
        expand
        duration={4600}
        closeButton
        swipeDirections={['left', 'right']}
        theme={resolvedTheme === 'dark' ? 'dark' : 'light'}
        offset="max(1rem, env(safe-area-inset-top))"
        toastOptions={{
          classNames: {
            toast: 'market-toast group font-sans',
            title: 'market-toast-title',
            description: 'market-toast-description',
            icon: 'market-toast-icon',
            success: 'market-toast-success',
            error: 'market-toast-error',
            warning: 'market-toast-warning',
            info: 'market-toast-info',
            actionButton: 'market-toast-action',
            cancelButton: 'market-toast-cancel',
            closeButton: 'market-toast-close',
          },
        }}
      />
      <NotificationToasts />
    </>
  );
}
