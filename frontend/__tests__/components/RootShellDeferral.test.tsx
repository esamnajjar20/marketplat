/**
 * __tests__/components/RootShellDeferral.test.tsx
 *
 * PERF regression for the root-shell deferral PR:
 *  - DeviceErrorCapture must load the two diagnostic journals
 *    (deviceErrorMonitor / networkRequestMonitor) from a mount effect —
 *    not at module scope — so they leave the entry chunk.
 *  - DeferredChrome groups the non-first-paint chrome (banners, offline
 *    nav helpers, Ctrl+K) into one deferred chunk while keeping every
 *    piece mounted. LCP-FIX-01: the consent banner moved back to the
 *    static tree (a large fixed text block mounting 3-4s in became the
 *    LCP element), and PageViewTracker + DeferredChrome now share ONE
 *    dynamic boundary via PostHydrationChrome (fewer split-chunk
 *    requests per route).
 */
import { describe, it, expect, vi } from 'vitest';
import { renderWithProviders as render } from '@/test-support/render';
import { screen, waitFor } from '@testing-library/react';
import { DeviceErrorCapture } from '@/components/debug/DeviceErrorCapture';
import { DeferredChrome } from '@/components/shared/DeferredChrome';
import { PostHydrationChrome } from '@/components/shared/PostHydrationChrome';
import { installNetworkRequestMonitor } from '@/lib/networkRequestMonitor';

vi.mock('@/lib/deviceErrorMonitor', () => ({}));
vi.mock('@/lib/networkRequestMonitor', () => ({
  installNetworkRequestMonitor: vi.fn(),
}));

vi.mock('@/components/shared/NetworkStatusBanner', () => ({
  NetworkStatusBanner: () => <div data-testid="network-status-banner" />,
}));
vi.mock('@/components/offline/OfflineStatusNotices', () => ({
  OfflineStatusNotices: () => <div data-testid="offline-status-notices" />,
}));
vi.mock('@/components/pwa/OfflineNavigationFallback', () => ({
  OfflineNavigationFallback: () => <div data-testid="offline-nav-fallback" />,
}));
vi.mock('@/components/pwa/VisitedPageShellTracker', () => ({
  VisitedPageShellTracker: () => <div data-testid="visited-shell-tracker" />,
}));
vi.mock('@/components/shared/GlobalSearchShortcut', () => ({
  GlobalSearchShortcut: () => <div data-testid="global-search-shortcut" />,
}));
vi.mock('@/components/shared/PageViewTracker', () => ({
  PageViewTracker: () => <div data-testid="page-view-tracker" />,
}));

describe('DeviceErrorCapture (deferred journals)', () => {
  it('installs the request monitor after mount, not at import time', async () => {
    // The static-import version would have run installNetworkRequestMonitor
    // during module evaluation — before any render. Mocked modules don't
    // self-install, so this assertion only passes on the deferred path.
    expect(installNetworkRequestMonitor).not.toHaveBeenCalled();
    render(<DeviceErrorCapture />);
    await waitFor(() => {
      expect(installNetworkRequestMonitor).toHaveBeenCalledTimes(1);
    });
  });
});

describe('DeferredChrome', () => {
  it('mounts every deferred chrome piece', async () => {
    render(<DeferredChrome />);
    expect(await screen.findByTestId('offline-nav-fallback')).toBeInTheDocument();
    expect(screen.getByTestId('visited-shell-tracker')).toBeInTheDocument();
    expect(screen.getByTestId('global-search-shortcut')).toBeInTheDocument();
    expect(screen.getByTestId('network-status-banner')).toBeInTheDocument();
    expect(screen.getByTestId('offline-status-notices')).toBeInTheDocument();
  });

  it('LCP-FIX-01: the consent banner is no longer part of the deferred chunk', async () => {
    render(<DeferredChrome />);
    await screen.findByTestId('offline-nav-fallback');
    expect(screen.queryByTestId('analytics-consent-banner')).not.toBeInTheDocument();
  });
});

describe('PostHydrationChrome (one deferred boundary)', () => {
  it('mounts the page-view tracker and the full deferred chrome from one chunk', async () => {
    render(<PostHydrationChrome />);
    expect(await screen.findByTestId('page-view-tracker')).toBeInTheDocument();
    expect(screen.getByTestId('offline-nav-fallback')).toBeInTheDocument();
    expect(screen.getByTestId('visited-shell-tracker')).toBeInTheDocument();
    expect(screen.getByTestId('global-search-shortcut')).toBeInTheDocument();
    expect(screen.getByTestId('network-status-banner')).toBeInTheDocument();
    expect(screen.getByTestId('offline-status-notices')).toBeInTheDocument();
  });
});
