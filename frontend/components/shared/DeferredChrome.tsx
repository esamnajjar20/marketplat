'use client';

import { Suspense } from 'react';
import { NetworkStatusBanner } from './NetworkStatusBanner';
import { OfflineStatusNotices } from '@/components/offline/OfflineStatusNotices';
import { OfflineNavigationFallback } from '@/components/pwa/OfflineNavigationFallback';
import { VisitedPageShellTracker } from '@/components/pwa/VisitedPageShellTracker';
import { GlobalSearchShortcut } from './GlobalSearchShortcut';

/**
 * Deferred root chrome (PERF): status banners, offline navigation helpers
 * and the Ctrl/Cmd+K shortcut. None of these are needed to paint the
 * first frame, and several (offline banners, shell tracking) only matter
 * in situations that arise after mount. Grouping them in one dynamic
 * chunk keeps their relative mount order identical to the previous static
 * tree while removing ~21 KB of source (plus their lib imports) from the
 * shared entry chunk.
 *
 * LCP-FIX-01: the analytics consent banner was moved back OUT of this
 * chunk into AppProviders' static tree — it is a large fixed-position
 * text block, so mounting it 3-4s in made it the LCP element and
 * regressed LCP on signed-out pages (~1.1s -> 3.6-4.6s). See the import
 * comment in AppProviders.tsx.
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
      <NetworkStatusBanner />
      <OfflineStatusNotices />
    </>
  );
}
