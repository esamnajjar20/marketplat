'use client';

/**
 * LCP-FIX-01 / chunk consolidation: one post-hydration dynamic chunk for
 * the root-level "after first paint" work — the analytics page-view
 * tracker and the deferred chrome (offline nav fallback, shell tracker,
 * Ctrl+K, network/offline banners). They were two separate dynamic()
 * boundaries; webpack then also emitted shared-module split chunks
 * between them, so each route paid 2-4 extra post-hydration requests.
 * One boundary = one chunk (plus at most one shared split), same mount
 * order as before (tracker first, then chrome).
 *
 * Deliberately NOT in this chunk:
 * - PwaBootstrap / OfflineBootstrap: OfflineBootstrap's ~89 KB raw must
 *   not delay SW registration, and its mount order right after
 *   PwaBootstrap is load-bearing (registerServiceWorker before warming).
 * - CapacitorBootstrap: no-op on the web, but its conditional native
 *   shell path keeps its own boundary.
 * - AnalyticsConsentBanner: back in the static tree (LCP-FIX-01) — a
 *   large fixed text block mounting 3-4s in became the LCP element.
 */
import { PageViewTracker } from './PageViewTracker';
import { DeferredChrome } from './DeferredChrome';

export function PostHydrationChrome() {
  return (
    <>
      <PageViewTracker />
      <DeferredChrome />
    </>
  );
}
