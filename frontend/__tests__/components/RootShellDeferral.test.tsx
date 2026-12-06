/**
 * __tests__/components/RootShellDeferral.test.tsx
 *
 * PERF regression for the root-shell deferral PR:
 *  - DeviceErrorCapture must load the two diagnostic journals
 *    (deviceErrorMonitor / networkRequestMonitor) from a mount effect —
 *    not at module scope — so they leave the entry chunk.
 *  - DeferredChrome groups the non-first-paint chrome (banners, offline
 *    nav helpers, Ctrl+K, consent banner) into one deferred chunk while
 *    keeping every piece mounted.
 */
import { describe, it, expect, vi } from 'vitest';
import { renderWithProviders as render } from '@/test-support/render';
import { screen, waitFor } from '@testing-library/react';
import { DeviceErrorCapture } from '@/components/debug/DeviceErrorCapture';
import { DeferredChrome } from '@/components/shared/DeferredChrome';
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
vi.mock('@/components/shared/AnalyticsConsentBanner', () => ({
  AnalyticsConsentBanner: () => <div data-testid="analytics-consent-banner" />,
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
    expect(screen.getByTestId('analytics-consent-banner')).toBeInTheDocument();
    expect(screen.getByTestId('network-status-banner')).toBeInTheDocument();
    expect(screen.getByTestId('offline-status-notices')).toBeInTheDocument();
  });
});
