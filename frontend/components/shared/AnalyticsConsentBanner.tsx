'use client';

import IntentPrefetchLink from '@/components/navigation/IntentPrefetchLink';
import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { isOverlayFreeRoute } from '@/lib/overlayRoutes';
import { ROUTES, APP_NAME } from '@/lib/constants';
import { getAnalyticsConsent, setAnalyticsConsent, type AnalyticsConsent } from '@/lib/analyticsConsent';

/**
 * Privacy-first analytics consent. Raw product analytics is disabled until
 * the visitor explicitly allows it. Rejecting it never blocks marketplace use.
 */
export function AnalyticsConsentBanner() {
  // HYDRATION-SAFE: render nothing on the server and nothing on the
  // first client render. Before this fix the server always rendered
  // <aside> (choice is null), but the moment useEffect read the
  // persisted consent it removed the element — a DOM mutation that
  // landed during React 19's hydration window and produced #418
  // args[]=HTML. Gating on a mounted flag keeps the first render
  // identical on both sides; the banner then appears (or stays hidden)
  // entirely client-side after hydration.
  const [mounted, setMounted] = useState(false);
  const [choice, setChoice] = useState<AnalyticsConsent | null>(null);
  const pathname = usePathname();

  useEffect(() => {
    setMounted(true);
    setChoice(getAnalyticsConsent());
  }, []);

  if (!mounted) return null;
  if (choice) return null;
  if (isOverlayFreeRoute(pathname)) return null;

  // UI-FIX-BANNER-01: the banner used a hard-coded
  // bottom-[calc(4.75rem+env(safe-area-inset-bottom))] and had no
  // awareness of the other fixed bottom elements. When the PWA
  // InstallPrompt was visible it rendered at the same offset
  // (--bottom-nav-offset + 1rem) and the two cards overlapped on
  // mobile, and on md+ both anchored bottom-right. Now the banner
  // bases its offset on --bottom-nav-offset (the convention in
  // globals.css) and, while an install prompt is in the DOM, moves
  // above it — mirroring the AdminScriptConsole DevTools button,
  // which already shifts by the same 8.5rem via the same
  // body:has([data-install-prompt]) selector.
  // CLS-FIX-BANNER-01: the move uses -translate-y (a transform), not a
  // `bottom` change. The banner mounts after hydration and the install
  // prompt mounts later still, so the `bottom` swap counted as an
  // unexpected layout shift of a visible fixed element — ~0.074 CLS on
  // every page for first-time visitors (Lighthouse 46dd067: /login,
  // /register, /categories, /ads all carried exactly that shift).
  // Transforms are excluded from layout-shift accounting, and with no
  // transition the visual jump is identical.
  // Mobile: nav-offset+0.5rem -> nav-offset+8.5rem = 8rem up.
  // md: bottom-5 (1.25rem) -> bottom-28 (7rem) = 5.75rem up.
  return (
    <aside
      role="dialog"
      aria-label="إعدادات تحليلات الاستخدام"
      data-analytics-consent
      // VISUAL-BATCH5-01: the banner sits at z-[80], above every Radix
      // dialog/sheet (z-50), so it covered the /search filter sheet and any
      // open dialog while it was up. Hide it whenever a dialog or sheet is
      // open. The banner itself is role="dialog" but carries no
      // data-state attribute, so this selector never matches itself.
      className="fixed [html[data-nav-open]_&]:hidden [body:has([role=dialog][data-state=open])_&]:hidden inset-x-3 bottom-[calc(var(--bottom-nav-offset,4.25rem)+0.5rem)] z-[80] mx-auto max-w-2xl rounded-2xl border border-border bg-card p-2.5 shadow-lg sm:p-4 md:bottom-5 sm:inset-x-auto sm:right-5 sm:left-auto"
      dir="rtl"
    >
      {/* DETAILS-DESIGN-04: compact on mobile (one short line + slimmer
          buttons) so the banner stops covering a third of the screen; the
          full copy stays on sm+. */}
      <div className="space-y-2 sm:space-y-3">
        <div>
          <h2 className="hidden text-sm font-semibold sm:block">تحسين {APP_NAME}</h2>
          <p className="text-[11px] leading-4 text-muted-foreground sm:hidden">
            نستخدم تحليلات أساسية لفهم استخدام المنصة وتحسينها.{' '}
            <IntentPrefetchLink href={ROUTES.privacy} className="underline underline-offset-2" prefetch={false}>
              سياسة الخصوصية
            </IntentPrefetchLink>
          </p>
          {/* LCP-FIX-02: the copy is split into two paragraphs on purpose.
              As a single element it was the largest text block on the home
              page (Lighthouse: 18.7k px^2 vs the h1's 18.5k), so mounting at
              hydration time made the banner itself the LCP element on /
              (~3.7s on throttled mobile). Split at the sentence boundary,
              each block is far smaller than any page's real content, so the
              banner can never win LCP. Visually it reads as one paragraph
              with a sentence break. */}
          <p className="mt-1 hidden text-xs leading-5 text-muted-foreground sm:block">
            نستخدم تحليلات أساسية مثل مشاهدات الصفحات والبحث لفهم استخدام المنصة وتحسينها.
          </p>
          <p className="hidden text-xs leading-5 text-muted-foreground sm:block">
            يمكنك السماح بها أو رفضها دون التأثير على استخدام الموقع.{' '}
            <IntentPrefetchLink href={ROUTES.privacy} className="underline underline-offset-2" prefetch={false}>
              سياسة الخصوصية
            </IntentPrefetchLink>
          </p>
        </div>
        <div className="flex gap-2 [&>button]:flex-1 sm:[&>button]:flex-none">
          <button
            type="button"
            onClick={() => { setAnalyticsConsent('granted'); setChoice('granted'); }}
            className="min-h-10 rounded-lg bg-primary px-3 text-xs font-medium text-primary-foreground sm:min-h-11 sm:rounded-xl sm:px-4 sm:text-sm"
          >
            السماح بالتحليلات
          </button>
          <button
            type="button"
            onClick={() => { setAnalyticsConsent('denied'); setChoice('denied'); }}
            className="min-h-10 rounded-lg border border-border bg-background px-3 text-xs font-medium sm:min-h-11 sm:rounded-xl sm:px-4 sm:text-sm"
          >
            لا شكرًا
          </button>
        </div>
      </div>
    </aside>
  );
}
