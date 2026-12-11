/**
 * Root providers — wraps the entire application.
 *
 * FIX PERF-01: AuthHydrationProvider no longer blocks children.
 *              Public pages render immediately; only protected/admin
 *              layouts show a skeleton while auth resolves.
 */
'use client';

import { useEffect, useState } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
// VISUAL-BATCH3-RTL: Radix primitives default their internal direction to
// 'ltr' without a DirectionProvider — SelectTrigger renders dir="ltr" on a
// dir="rtl" page, which pins value text left and the chevron right on every
// Radix select in the app (search sort/city, settings city, ...). The app is
// Arabic-only (html dir="rtl"), so fix the direction once at the root.
import { DirectionProvider } from '@radix-ui/react-direction';
import { getQueryClient }      from '@/lib/queryClient';
import { AuthHydrationProvider } from './AuthHydrationProvider';
import { AuthenticatedNotificationLayer } from '@/components/notifications/AuthenticatedNotificationLayer';
// Static (not lazy) on purpose: a toast fired before a lazily loaded host mounts
// is dropped, and sonner is already in the shared bundle via `toast()` callers.
import { Toaster as GlobalToaster } from '@/components/shared/feedback/Toaster';

// BUNDLE-OPT-01: Dynamically import sonner's toast only when needed (storage errors).
// The notification runtime is separately lazy-loaded only for a verified signed-in user.
async function showStorageErrorToast(message: string, description: string, duration: number) {
  const { toast } = await import('sonner');
  toast.error(message, { description, duration, id: `storage-error:${message}` });
}
// COLD-START-01: one deduped toast while the API retries a 502/503/504 (server waking up).
async function showServerWakingToast() {
  const { toast } = await import('sonner');
  toast.loading('السيرفر يستيقظ، لحظات…', { id: 'server-waking', duration: 8000 });
}
import { ThemeProvider }       from './ThemeProvider';
import dynamic from 'next/dynamic';

// PERF: PWA bootstrap (lib/pwa ~25 KB + install/update prompts) is not
// needed for first paint — registerServiceWorker already ran inside a
// useEffect, so deferring the whole component to a post-hydration chunk
// only delays the effect by the chunk's download. Mount order with
// OfflineBootstrap is preserved below (both dynamic, same JSX order).
const PwaBootstrap = dynamic(
  () => import('@/components/pwa/PwaBootstrap').then((m) => m.PwaBootstrap),
  { ssr: false, loading: () => null },
);

// PERF: the analytics PAGE_VIEW tracker (lib/analytics ~7.5 KB) fires
// from a mount effect, so it survives deferral to a post-hydration chunk;
// the first page view is still tracked on mount. LCP-FIX-01: it now
// shares ONE deferred boundary with the chrome below — two boundaries
// made webpack emit shared-module split chunks, costing 2-4 extra
// post-hydration requests per route. See PostHydrationChrome.tsx.
const PostHydrationChrome = dynamic(
  () => import('@/components/shared/PostHydrationChrome').then((m) => m.PostHydrationChrome),
  { ssr: false, loading: () => null },
);

// BUNDLE-OPT-01: Lazy-load OfflineBootstrap (heavy IndexedDB/offline layer)
// This removes ~89 kB raw (~28 kB gz) from the initial shared chunk
// Only loads on client-side after initial render
const OfflineBootstrap = dynamic(
  () => import('@/components/pwa/OfflineBootstrap').then((m) => m.OfflineBootstrap),
  { ssr: false, loading: () => null },
);

// SLOW-NET phase3: Capacitor APIs stay out of the default web chunk
const CapacitorBootstrap = dynamic(
  () =>
    import('@/components/pwa/CapacitorBootstrap').then((m) => m.CapacitorBootstrap),
  { ssr: false },
);

// RQ-DEVTOOLS-DYNAMIC-01: ReactQueryDevtools used to be a top-level
// static import, guarded by `process.env.NODE_ENV === 'development'`
// at the JSX level. That guard runs at build time (the env var is
// replaced by the literal 'production'/'development' string), so the
// JSX block was correctly dead-code-eliminated in production — but
// the static IMPORT above it was not. @tanstack/react-query-devtools
// has side effects webpack can't safely tree-shake away, so ~150KB
// gzipped was shipped in every production bundle for a component that
// never rendered. On Gaza's mobile networks that's a real cost.
//
// A ternary keyed off the same NODE_ENV is what actually lets the
// bundler drop it: in production the expression evaluates to
// `false ? dynamic(...) : null` = `null`, the dynamic call is
// unreachable, and webpack omits the resulting chunk entirely.
const ReactQueryDevtools =
  process.env.NODE_ENV === 'development'
    ? dynamic(
        () => import('@tanstack/react-query-devtools').then((m) => m.ReactQueryDevtools),
        { ssr: false },
      )
    : null;
import { AuthenticatedPresence } from '@/components/shared/AuthenticatedPresence';
// LCP-FIX-01: the analytics consent banner is back in the static tree.
// It was part of the DeferredChrome chunk (PERF deferral), but it is a
// large fixed-position text block, so when it mounted 3-4s in (after the
// post-hydration chunk arrived) it became the LCP element on signed-out
// pages and regressed LCP from ~1.1s to 3.6-4.6s. It keeps its internal
// mounted gate (HYDRATION-418 safety is unchanged — the first client
// render still matches the server, which renders nothing), so it paints
// right after hydration exactly like it did before the deferral, and the
// rest of DeferredChrome stays deferred. Cost: ~4 KB of source back in
// the shared entry chunk; benefit: the pre-#191 LCP timing returns.
import { AnalyticsConsentBanner } from '@/components/shared/AnalyticsConsentBanner';
import { ProfileCompletionGate } from '@/components/auth/ProfileCompletionGate';
import { installGlobalErrorHandlers } from '@/lib/globalErrorHandlers';
// PERF-BUNDLE-PROVIDERS-01: offlineQueryCache (~23 KB مصدر) يُحمَّل داخل useEffect فقط.

interface AppProvidersProps {
  children: React.ReactNode;
  // FIX CSP-02: forwarded from the root layout (which reads the
  // application nonce from middleware's x-nonce request header) to ThemeProvider,
  // so next-themes can nonce its pre-hydration inline theme script. See
  // app/layout.tsx's FIX CSP-02 comment for the full explanation.
  nonce?: string;
}

export function AppProviders({ children, nonce }: AppProvidersProps) {
  // LCP-SSR-01: use the SHARED per-request (server) / singleton (browser)
  // QueryClient instead of a private instance. A private client renders the
  // whole app with an EMPTY cache during SSR: every HydrationBoundary
  // prefetch (home feed, trending, requests, search, ad/product details...)
  // shipped its dehydrated payload in the RSC stream yet the server HTML
  // still rendered skeletons, so above-the-fold cards and their images were
  // undiscoverable until hydration (Lighthouse: 1.3s of the / LCP was pure
  // resource-load delay). getQueryClient() is the TanStack App Router
  // pattern this lib file already documents; React.cache keeps requests
  // isolated, and on the browser it returns the same singleton across mounts.
  const [queryClient] = useState(() => getQueryClient());

  // FIX GLOBAL-ERROR-LISTENERS-01: install window.onerror +
  // window.onunhandledrejection handlers on first mount. Those catch
  // the error classes React error boundaries cannot — throws in event
  // handlers, timer callbacks, un-caught promise chains, and errors in
  // non-React modules — and route them through the same
  // reportClientError() pipeline the error.tsx boundaries already use.
  // The installer is idempotent, so React StrictMode's double-mount in
  // dev is a no-op on the second pass.
  useEffect(() => {
    // Deferred import: build-version polling (~2.3 KB) is not first-paint work.
    void import('@/lib/buildVersionCheck').then((m) => m.checkBuildVersion());
  }, []);

  useEffect(() => {
    installGlobalErrorHandlers();
  }, []);

  // Storage quota failures must be visible: silently failing an IndexedDB/local
  // write can make users believe an offline mutation or draft was preserved.
  useEffect(() => {
    const onLocalStorageError = (event: Event) => {
      const detail = (event as CustomEvent<{ reason?: string }>).detail;
      if (detail?.reason === 'quota') {
        void showStorageErrorToast(
          'مساحة التخزين على الجهاز ممتلئة',
          'قد لا تُحفظ العملية أو المسودة محليًا. اتصل بالإنترنت لمزامنة المعلّق، وحرّر مساحة قبل إعادة المحاولة.',
          9000
        );
        return;
      }
      if (detail?.reason === 'body-too-large') {
        void showStorageErrorToast(
          'المرفقات أكبر من حد الحفظ دون اتصال',
          'لم تُحفظ هذه العملية في الطابور المحلي. اتصل بالإنترنت ثم أعد إرسالها، واحتفظ بنسخة من الملفات قبل مغادرة الصفحة.',
          10000
        );
      }
      if (detail?.reason === 'queue-full') {
        void showStorageErrorToast(
          'طابور العمليات دون اتصال ممتلئ',
          'لم تُحفظ العملية الجديدة. اتصل بالإنترنت لمزامنة العمليات المعلّقة، أو راجع مركز المزامنة واحذف العناصر الفاشلة بعد التأكد منها، ثم أعد المحاولة.',
          11000
        );
      }
    };
    window.addEventListener('marketplat:local-error', onLocalStorageError);
    return () => window.removeEventListener('marketplat:local-error', onLocalStorageError);
  }, []);

  useEffect(() => {
    const onServerWaking = () => { void showServerWakingToast(); };
    window.addEventListener('marketplat:server-waking', onServerWaking);
    return () => window.removeEventListener('marketplat:server-waking', onServerWaking);
  }, []);

  // Restore safe public query snapshots without blocking initial rendering.
  // Restore only fills missing/older entries, so it cannot overwrite fresher data.
  useEffect(() => {
    let cancelled = false;
    let unsubscribe: (() => void) | undefined;
    void import('@/lib/offlineQueryCache')
      .then(async (cache) => {
        await cache.restoreOfflineQueryCache(queryClient);
        if (cancelled) return;
        unsubscribe = cache.subscribeOfflineQueryCache(queryClient);
        void cache.persistOfflineQueryCache(queryClient);
      })
      .catch(() => { /* الكاش المحلي اختياري — فشل تحميل الـ chunk لا يمنع التطبيق */ });
    return () => { cancelled = true; unsubscribe?.(); };
  }, [queryClient]);

  return (
    // FIX UX-03: ThemeProvider existed as a standalone wrapper around
    // next-themes since early on, but was never actually mounted here
    // — the .dark CSS variables in globals.css, Tailwind's
    // darkMode: 'class' config, and the next-themes dependency itself
    // were all in place with no code path that ever added/removed the
    // .dark class. attribute="class" matches Tailwind's config;
    // defaultTheme="system" respects the OS/browser preference on
    // first visit rather than forcing light; enableSystem keeps that
    // preference live if the OS setting changes later.
    // FIX CSP-02: nonce forwarded to next-themes' pre-hydration inline
    // script (see AppProvidersProps.nonce doc comment above).
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem nonce={nonce}>
      <DirectionProvider dir="rtl">
      <QueryClientProvider client={queryClient}>
        {/* FIX PERF-01: does not block children — runs auth restore in background */}
        <AuthHydrationProvider>
          {/* One verified-session SSE consumer and toast host across public and
              protected routes; the heavier runtime remains a conditional chunk. */}
          <GlobalToaster />
          <AuthenticatedNotificationLayer />
          {children}
        </AuthHydrationProvider>
        {/* FIX NAV-DUP-01: NavigationProgress now mounts once in app/layout.tsx. */}

        <PwaBootstrap />
        {/* PLAN-runtime-separation (مرحلة 2/6): استُخرج من PwaBootstrap —
            نفس مكان التركيب، نفس السلوك، مكوّن منفصل. يُركَّب مباشرة بعد
            PwaBootstrap للحفاظ على نفس ترتيب التنفيذ التقريبي السابق
            (registerServiceWorker قبل بدء عمليات الـ warming). */}
        <OfflineBootstrap />
        {/* NEW — no-op outside the Capacitor native shell, see its own header. */}
        <CapacitorBootstrap />

        {/* Gap #7 (product analytics) + deferred chrome: one chunk —
            the tracker fires from a mount effect, so the first page view
            is still tracked when the chunk mounts after hydration. */}
        <PostHydrationChrome />

        {/* Presence needs a verified session; its API/polling chunk is
            loaded only for authenticated users, not anonymous public traffic. */}
        <AuthenticatedPresence />

        {/* FEAT-GOOGLE-COMPLETE-PROFILE: see the component's own
            header for why this is a client-side redirect rather than
            an Edge middleware rule. */}
        <ProfileCompletionGate />

        {/* LCP-FIX-01: consent banner is static again (see the import
            comment above); it mounts right after hydration like pre-#191. */}
        <AnalyticsConsentBanner />

        {/* RQ-DEVTOOLS-DYNAMIC-01: the const above is already null in
            production, so the guard lives in the declaration instead
            of being duplicated here. */}
        {ReactQueryDevtools && <ReactQueryDevtools initialIsOpen={false} />}
      </QueryClientProvider>
      </DirectionProvider>
    </ThemeProvider>
  );
}
