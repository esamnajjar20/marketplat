/**
 * __tests__/components/AppProvidersQueryClient.test.tsx
 *
 * LCP-SSR-01: AppProviders must expose the SHARED getQueryClient()
 * (per-request on the server, singleton in the browser), not a private
 * makeQueryClient() instance. A private client leaves the cache empty
 * during SSR, so every HydrationBoundary prefetch ships its payload in
 * the RSC stream while the server HTML still renders skeletons — cards
 * and their images stay undiscoverable until hydration (measured: 1.3s
 * of the / LCP was pure resource-load delay on 7fac41d).
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, useQueryClient } from '@tanstack/react-query';
import { AppProviders } from '@/providers/AppProviders';
import { getQueryClient } from '@/lib/queryClient';

const sharedClient = new QueryClient();

vi.mock('@/lib/queryClient', () => ({
  getQueryClient: vi.fn(() => sharedClient),
}));

vi.mock('@/providers/AuthHydrationProvider', () => ({
  AuthHydrationProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock('@/components/notifications/AuthenticatedNotificationLayer', () => ({
  AuthenticatedNotificationLayer: () => null,
}));
vi.mock('@/components/shared/feedback/Toaster', () => ({ Toaster: () => null }));
vi.mock('@/providers/ThemeProvider', () => ({
  ThemeProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock('next/dynamic', () => ({
  default: () => () => null,
}));

function ClientProbe() {
  const client = useQueryClient();
  return <div data-testid="probe">{client === sharedClient ? 'shared' : 'private'}</div>;
}

describe('LCP-SSR-01: AppProviders uses the shared QueryClient', () => {
  it('provides getQueryClient() to the tree', () => {
    render(
      <AppProviders>
        <ClientProbe />
      </AppProviders>,
    );
    expect(screen.getByTestId('probe').textContent).toBe('shared');
    expect(getQueryClient).toHaveBeenCalled();
  });
});
