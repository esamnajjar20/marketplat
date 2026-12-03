import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import React from 'react';
import { AuthenticatedNotificationLayer } from '@/components/notifications/AuthenticatedNotificationLayer';

const { authState } = vi.hoisted(() => ({
  authState: {
    isAuthenticated: false,
    isHydrated: false,
    isAuthResolving: true,
  },
}));

vi.mock('next/dynamic', () => ({
  default: () => function MockNotificationRuntime() {
    return React.createElement('div', { 'data-testid': 'notification-runtime' });
  },
}));

vi.mock('@/store/auth.store', () => ({
  useAuthStore: (selector: (state: typeof authState) => unknown) => selector(authState),
  selectIsAuthenticated: (state: typeof authState) => state.isAuthenticated,
  selectIsAuthResolving: (state: typeof authState) => state.isAuthResolving,
  selectIsHydrated: (state: typeof authState) => state.isHydrated,
}));

describe('AuthenticatedNotificationLayer', () => {
  beforeEach(() => {
    Object.assign(authState, {
      isAuthenticated: false,
      isHydrated: false,
      isAuthResolving: true,
    });
  });

  it('does not open the notification transport before auth hydration and verification', () => {
    const { rerender } = render(<AuthenticatedNotificationLayer />);
    expect(screen.queryByTestId('notification-runtime')).not.toBeInTheDocument();

    Object.assign(authState, { isHydrated: true, isAuthResolving: false, isAuthenticated: false });
    rerender(<AuthenticatedNotificationLayer />);
    expect(screen.queryByTestId('notification-runtime')).not.toBeInTheDocument();

    Object.assign(authState, { isAuthenticated: true });
    rerender(<AuthenticatedNotificationLayer />);
    expect(screen.getAllByTestId('notification-runtime')).toHaveLength(1);
  });

  it('keeps the transport closed while auth is still resolving', () => {
    Object.assign(authState, { isHydrated: true, isAuthenticated: true, isAuthResolving: true });
    render(<AuthenticatedNotificationLayer />);
    expect(screen.queryByTestId('notification-runtime')).not.toBeInTheDocument();
  });
});
