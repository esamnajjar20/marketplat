'use client';

import dynamic from 'next/dynamic';
import { Suspense, useEffect, useState } from 'react';

// PERF-DEFER-TOOLS-01: these are side-effect-only or hidden-until-needed tools
// (service worker registration, page-view tracking, offline notices, the Ctrl+K
// shortcut). They do not paint anything on a healthy first visit, but their
// JS used to download and execute inside the initial hydration window, which
// counted against LCP and Total Blocking Time. They now mount after the
// browser is idle, once the first screen has painted.
const load = <T extends string>(importer: () => Promise<Record<T, React.ComponentType>>, name: T) =>
  dynamic(() => importer().then((m) => m[name]), { ssr: false, loading: () => null });

const PwaBootstrap = load(() => import('@/components/pwa/PwaBootstrap'), 'PwaBootstrap');
const OfflineNavigationFallback = load(
  () => import('@/components/pwa/OfflineNavigationFallback'),
  'OfflineNavigationFallback',
);
const VisitedPageShellTracker = load(
  () => import('@/components/pwa/VisitedPageShellTracker'),
  'VisitedPageShellTracker',
);
const PageViewTracker = load(() => import('@/components/shared/PageViewTracker'), 'PageViewTracker');
const NetworkStatusBanner = load(
  () => import('@/components/shared/NetworkStatusBanner'),
  'NetworkStatusBanner',
);
const OfflineStatusNotices = load(
  () => import('@/components/offline/OfflineStatusNotices'),
  'OfflineStatusNotices',
);
const GlobalSearchShortcut = load(
  () => import('@/components/shared/GlobalSearchShortcut'),
  'GlobalSearchShortcut',
);

const IDLE_TIMEOUT_MS = 3000;

export function DeferredAppTools() {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const start = () => {
      if (!cancelled) setReady(true);
    };
    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(start, { timeout: IDLE_TIMEOUT_MS });
      return () => {
        cancelled = true;
        window.cancelIdleCallback?.(id);
      };
    }
    const id = window.setTimeout(start, 1500);
    return () => {
      cancelled = true;
      window.clearTimeout(id);
    };
  }, []);

  if (!ready) return null;

  return (
    <>
      <PwaBootstrap />
      <OfflineNavigationFallback />
      <Suspense fallback={null}>
        <VisitedPageShellTracker />
      </Suspense>
      <PageViewTracker />
      <NetworkStatusBanner />
      <OfflineStatusNotices />
      <GlobalSearchShortcut />
    </>
  );
}
