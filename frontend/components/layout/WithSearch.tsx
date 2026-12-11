'use client';

/**
 * WithSearch — hands the current `?query` string to a render function.
 *
 * MY-STORE-HUB-01: the /my-store hub's tab lives in the query, so the nav
 * groups need it to highlight the right child. useSearchParams() in a layout
 * component needs a Suspense boundary (static prerender bails out to the
 * client up to the nearest boundary) — callers MUST wrap this in <Suspense>
 * with a fallback that renders the same UI without the search.
 *
 * VISUAL-BATCH3-A5: hub tab strips switch with history.replaceState, which
 * Next.js does not observe — useSearchParams alone goes stale the moment the
 * user clicks a tab. TabsHub dispatches HUB_TAB_SWITCH_EVENT after each
 * replaceState, so we re-read window.location.search on that event (and on
 * popstate for back/forward).
 */
import { useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { HUB_TAB_SWITCH_EVENT } from '@/lib/hubTabs';

export function WithSearch({ children }: { children: (search: string) => React.ReactNode }) {
  const sp = useSearchParams();
  const routerQs = sp.toString();
  const [liveQs, setLiveQs] = useState(routerQs);

  useEffect(() => setLiveQs(routerQs), [routerQs]);

  useEffect(() => {
    const sync = () => setLiveQs(window.location.search.replace(/^\?/, ''));
    window.addEventListener(HUB_TAB_SWITCH_EVENT, sync);
    window.addEventListener('popstate', sync);
    return () => {
      window.removeEventListener(HUB_TAB_SWITCH_EVENT, sync);
      window.removeEventListener('popstate', sync);
    };
  }, []);

  return <>{children(liveQs ? `?${liveQs}` : '')}</>;
}
