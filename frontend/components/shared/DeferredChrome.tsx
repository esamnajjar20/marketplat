'use client';

import { Suspense } from 'react';
import { NetworkStatusBanner } from './NetworkStatusBanner';
import { OfflineStatusNotices } from '@/components/offline/OfflineStatusNotices';
import { OfflineNavigationFallback } from '@/components/pwa/OfflineNavigationFallback';
import { VisitedPageShellTracker } from '@/components/pwa/VisitedPageShellTracker';
import { GlobalSearchShortcut } from './GlobalSearchShortcut';
import { AnalyticsConsentBanner } from './AnalyticsConsentBanner';

/**
 * Deferred root chrome (PERF): status banners, offline navigation helpers,
 * the Ctrl/Cmd+K shortcut and the analytics consent banner. None of these
 * are needed to paint the first frame, and several (offline banners,
 * shell tracking) only matter in situations that arise after mount.
 * Grouping them in one dynamic chunk keeps their relative mount order
 * identical to the previous static tree while removing ~21 KB of source
 * (plus their lib imports) from the shared entry chunk.
 *
 * Trade-off: on a device that is ALREADY offline when the page loads, the
 * offline banner appears a moment later (once this chunk arrives) instead
 * of immediately after hydration.
 */
export function DeferredChrome() {
  return (
    <>
      {/* Converts failed App Router Flight navigation into a hard document
          navigation so the Service Worker can serve a visited HTML shell. */}
      <OfflineNavigationFallback />
      <Suspense fallback={null}>
        <VisitedPageShellTracker />
      </Suspense>
      {/* DESKTOP-AUDIT-03: Ctrl/Cmd+K quick-search. */}
      <GlobalSearchShortcut />
      {/* Gap #7 (product analytics): consent gate for the trackers. */}
      <AnalyticsConsentBanner />
      <NetworkStatusBanner />
      <OfflineStatusNotices />
    </>
  );
}
