/**
 * __tests__/components/AdminScriptConsole.deferral.test.tsx
 *
 * PERF regression: AdminScriptConsole mounts site-wide for admin accounts.
 * Its developer-tools setting fetch (/admin/developer-tools/setting) used to
 * fire during first paint on EVERY page; it is now scheduled for idle time
 * (requestIdleCallback, with a setTimeout fallback). Focus/visibility
 * refreshes stay eager and are coalesced by the shared loader's TTL.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderWithProviders as render } from '@/test-support/render';
import { act, cleanup } from '@testing-library/react';
import { AdminScriptConsole } from '@/components/debug/AdminScriptConsole';
import { loadAdminDeveloperToolsSetting } from '@/lib/adminDeveloperToolsSetting';
import { useAuthStore } from '@/store/auth.store';

vi.mock('@/lib/adminDeveloperToolsSetting', () => ({
  loadAdminDeveloperToolsSetting: vi.fn(() =>
    Promise.resolve({ value: { enabled: false }, stale: false }),
  ),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/dashboard',
  useSearchParams: () => new URLSearchParams(),
}));

function setAdminSession() {
  useAuthStore.setState({
    isHydrated: true,
    isAuthResolving: false,
    isAuthenticated: true,
    user: { id: 'admin-1', role: 'ADMIN' } as never,
  });
}

describe('AdminScriptConsole setting deferral', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    setAdminSession();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    useAuthStore.setState({
      isHydrated: false,
      isAuthResolving: false,
      isAuthenticated: false,
      user: null,
    });
  });

  it('does NOT fetch the setting during first paint', () => {
    render(<AdminScriptConsole />);
    expect(loadAdminDeveloperToolsSetting).not.toHaveBeenCalled();
  });

  it('fetches the setting once idle time arrives (setTimeout fallback)', () => {
    // jsdom has no requestIdleCallback, so the component takes its
    // setTimeout(1500) fallback branch here.
    render(<AdminScriptConsole />);
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(loadAdminDeveloperToolsSetting).toHaveBeenCalledTimes(1);
  });
});
