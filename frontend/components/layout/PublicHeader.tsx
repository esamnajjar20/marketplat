'use client';

/**
 * PublicHeader — top navigation for all public-facing pages.
 *
 * Contains: Logo, main nav links, search icon, auth buttons (or user menu).
 * Responsive: collapses to a hamburger menu below the desktop breakpoint (including narrow tablet/split-screen widths).
 */

import { useEffect, useState } from 'react';

import IntentPrefetchLink from '@/components/navigation/IntentPrefetchLink';
import { usePathname } from 'next/navigation';
import { cn } from '@/lib/utils';
import { Logo }           from './Logo';
import { ThemeToggle }    from './ThemeToggle';
// PERF-BUNDLE-HEADER-01: MobileNav/UserMenu/NotificationBell/MessagesLink كسولة — انظر LazyHeaderParts.
import {
  LazyMobileNav as MobileNav,
  LazyUserMenu as UserMenu,
  LazyNotificationBell as NotificationBell,
  LazyMessagesLink as MessagesLink,
} from './LazyHeaderParts';
import { LazyCreateSheet } from './LazySheets';
import { Plus } from 'lucide-react';
import { Button }         from '@/components/shared/ui/Button';
import { ROUTES }         from '@/lib/constants';
import { useAuthStore, selectHydratedIsAuthenticated, selectIsAuthResolving } from '@/store/auth.store';
import { hasCookie, SESSION_HINT_MIRROR_COOKIE } from '@/lib/authSessionHint';

interface Props {
  /**
   * UX-FIX: reported that login/register/etc. show a full search bar
   * they have no use for — a visitor mid-auth-flow isn't browsing
   * listings. Defaults true (every existing call site keeps its
   * current behavior); (auth)/layout.tsx is the only caller passing
   * false. Kept as an explicit prop rather than a pathname check
   * inside this component (the existing onSearchPage pattern below)
   * since PublicHeader shouldn't need to know about (auth)'s specific
   * routes — the call site that knows it's the auth layout says so.
   */
  showSearch?: boolean;
  /**
   * When true, show the MobileNav hamburger in the header.
   * Default false for guests: the public BottomNav owns their "القائمة"
   * entry. Auth layout has no BottomNav, so it opts in explicitly. Signed-in
   * users retain the header trigger because BottomNav replaces "القائمة"
   * with the direct "حسابي" destination for them.
   */
  showMenuTrigger?: boolean;
}

export function PublicHeader({ showSearch = true, showMenuTrigger = false }: Props = {}) {
  // HYDRATION-SAFE: `mounted` becomes true only after the first commit,
    // so the first client render matches the server (anonymous). Zustand
    // persist rehydrates synchronously, so `isHydrated` alone is not enough.
  // HYDRATION-SAFE: hooks must run UNCONDITIONALLY (Rules of Hooks).
  // The `mounted` gate is applied to the DERIVED value below, not to the
  // hook call itself.
  const isAuthenticatedRaw = useAuthStore(selectHydratedIsAuthenticated);
  const isAuthResolving = useAuthStore(selectIsAuthResolving);
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const isAuthenticated = mounted && isAuthenticatedRaw;
  // VISUAL-BATCH1-04: when the middleware's session-hint mirror cookie says a
  // session probably exists but the store hasn't confirmed it yet (fresh tab,
  // expired access token, /auth/refresh still in flight), the header used to
  // render the signed-out CTAs for the whole restore window — jarring for a
  // user who is actually signed in. During that window show a quiet
  // placeholder instead. If the refresh fails, isAuthResolving flips false
  // and the real signed-out header returns.
  const [hasSessionHint, setHasSessionHint] = useState(false);
  useEffect(() => {
    const cookies = document.cookie;
    setHasSessionHint(
      hasCookie(cookies, SESSION_HINT_MIRROR_COOKIE) || hasCookie(cookies, 'app_access_token'),
    );
  }, []);
  const sessionPending = mounted && !isAuthenticated && hasSessionHint && isAuthResolving;
  const [createOpen, setCreateOpen] = useState(false);
  // Search is a single icon (no inline field) — it opens /search, which owns the input.
  const pathname = usePathname();
  const onSearchPage = pathname === ROUTES.search;
  // DETAILS-CHROME-01: on detail pages nothing stays pinned to the screen —
  // the header scrolls away with the page instead of sticking to the top.
  const isDetailRoute = /^\/(ads|products|services|requests|stores)\/[^/]+/.test(pathname ?? '');
  // @418-FIX: useSearchParams() here wrapped every public route in
  // a Suspense boundary; Next streamed the loading shell and then
  // hydrated against a different tree — React #418 args[]=HTML on
  // every public page. Read ?type=ads after mount so the first
  // client render matches the server exactly.
  const [isAdsBrowseActive, setIsAdsBrowseActive] = useState(false);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    setIsAdsBrowseActive(onSearchPage && (params.get("type") ?? "all") === "ads");
  }, [onSearchPage]);
  const isActive = (href: string) => pathname === href || pathname.startsWith(`${href}/`);
  const navItemClass = (active: boolean) =>
    active
      ? 'bg-primary-soft text-primary shadow-xs hover:bg-primary-soft/80 hover:text-primary'
      : 'text-muted-foreground hover:bg-muted hover:text-foreground';

  return (
    <header className={cn('site-public-header pwa-safe-top top-0 z-50 w-full border-b border-border/80 bg-background/90 shadow-xs backdrop-blur-md supports-[backdrop-filter]:bg-background/75', !isDetailRoute && 'sticky')}>
      {/* VISUAL (mobile top-bar redesign): a dedicated compact title
          row for < md, replacing the cramped single h-16 row that used
          to squeeze the logo, bell and hamburger together with no
          search bar (search only appeared in the second row below).
          Mirrors the reference layout's title bar — small centered
          brand mark, bell kept unconditionally reachable next to it —
          while staying on the same theme tokens as the rest of the
          header so it needs no separate dark-mode treatment. */}
      <div className="flex h-14 items-center gap-2 border-b border-border bg-background px-3 lg:hidden">
        {/* Keep the menu trigger on the same RTL edge as the protected header. */}
        <div className="flex shrink-0 items-center gap-1">
          <MobileNav hideTrigger={!showMenuTrigger && !isAuthenticated} />
          <IntentPrefetchLink prefetch={false} href={ROUTES.home} className="inline-flex min-h-11 shrink-0 items-center">
            <Logo size="sm" />
          </IntentPrefetchLink>
        </div>
        <div className="ms-auto flex items-center gap-1">
          <ThemeToggle />
          {isAuthenticated && <NotificationBell />}
          {showSearch && (
            <IntentPrefetchLink
              prefetch={false}
              href={ROUTES.search}
              aria-label="بحث"
              className="flex h-11 w-11 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
            >
              <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
                <circle cx="11" cy="11" r="7" />
                <path d="M20 20l-3-3" />
              </svg>
            </IntentPrefetchLink>
          )}
        </div>
      </div>

      <div className="container mx-auto hidden min-h-16 max-w-7xl items-center gap-3 px-4 py-2 lg:gap-4 lg:flex">
        <IntentPrefetchLink prefetch={false} href={ROUTES.home} className="inline-flex min-h-11 shrink-0 items-center">
          <Logo />
        </IntentPrefetchLink>

        {/* DESKTOP-RESPONSIVE-01: keep the full five-link desktop navigation
            for lg and wider viewports. At 768–1023px, the full row can
            crowd the logo, search and account actions; use the compact
            header plus its complete drawer navigation until lg instead. */}
        <nav aria-label="التنقل العام" className="site-header-desktop-nav hidden items-center gap-1 rounded-xl border border-border/50 bg-surface-1/50 p-1 lg:flex">
          {/* SPRINT-2-IA: desktop navigation now exposes the five primary
              discovery destinations consistently: search/explore, ads,
              products, services, and stores. Service providers remain
              reachable from the services surface and the shared Explore
              drawer instead of consuming a top-level slot. */}
          <Button asChild variant="ghost" size="sm" className={navItemClass(onSearchPage)}>
            <IntentPrefetchLink prefetch={false} href={ROUTES.search} clientQueryNavigation aria-current={onSearchPage ? 'page' : undefined}>استكشاف</IntentPrefetchLink>
          </Button>
          <Button asChild variant="ghost" size="sm" className={navItemClass(isAdsBrowseActive)}>
            <IntentPrefetchLink prefetch={false} href={`${ROUTES.search}?type=ads`} clientQueryNavigation aria-current={isAdsBrowseActive ? 'page' : undefined}>الإعلانات</IntentPrefetchLink>
          </Button>
          <Button asChild variant="ghost" size="sm" className={navItemClass(isActive(ROUTES.products))}>
            <IntentPrefetchLink prefetch={false} href={ROUTES.products} aria-current={isActive(ROUTES.products) ? 'page' : undefined}>المنتجات</IntentPrefetchLink>
          </Button>
          <Button asChild variant="ghost" size="sm" className={navItemClass(isActive(ROUTES.services))}>
            <IntentPrefetchLink prefetch={false} href={ROUTES.services} aria-current={isActive(ROUTES.services) ? 'page' : undefined}>الخدمات</IntentPrefetchLink>
          </Button>
          <Button asChild variant="ghost" size="sm" className={navItemClass(isActive(ROUTES.stores))}>
            <IntentPrefetchLink prefetch={false} href={ROUTES.stores} aria-current={isActive(ROUTES.stores) ? 'page' : undefined}>المتاجر</IntentPrefetchLink>
          </Button>
        </nav>

        <div className="hidden flex-1 lg:block" />

        <nav className="hidden items-center gap-1 lg:flex">
          {showSearch && (
            <IntentPrefetchLink
              prefetch={false}
              href={ROUTES.search}
              aria-label="بحث"
              className="flex h-10 w-10 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
            >
              <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
                <circle cx="11" cy="11" r="7" />
                <path d="M20 20l-3-3" />
              </svg>
            </IntentPrefetchLink>
          )}
          {/* FIX UX-03: theme is a device preference, not tied to an
              account — sits outside the isAuthenticated branch so
              guests can switch it too, not just logged-in users. */}
          <ThemeToggle />
          {isAuthenticated ? (
            <>
              {/* P1 FIX (layout audit §9): this is the site's primary
                  conversion CTA (matches ProtectedHeader's "+ نشر إعلان"),
                  but was rendered as a ghost button here — the opposite
                  of what its importance calls for, and inconsistent with
                  its own prominent treatment once the user is signed in. */}
              <Button type="button" size="sm" className="gap-1" onClick={() => setCreateOpen(true)}>
                <Plus className="h-4 w-4" aria-hidden />
                أضف
              </Button>
              <MessagesLink />
              <NotificationBell />
              <UserMenu />
            </>
          ) : sessionPending ? (
            <>
              <Button type="button" size="sm" className="gap-1" onClick={() => setCreateOpen(true)}>
                <Plus className="h-4 w-4" aria-hidden />
                أضف
              </Button>
              {/* Session restore in flight: reserve the account area's space
                  without promising either signed-in or signed-out state. */}
              <span className="inline-flex h-9 w-24 animate-pulse rounded-md bg-muted" aria-hidden />
            </>
          ) : (
            <>
              <Button type="button" size="sm" className="gap-1" onClick={() => setCreateOpen(true)}>
                <Plus className="h-4 w-4" aria-hidden />
                أضف
              </Button>
              <Button asChild variant="ghost" size="sm" className="transition-colors">
                <IntentPrefetchLink prefetch={false} href={ROUTES.login}>تسجيل الدخول</IntentPrefetchLink>
              </Button>
              <Button asChild size="sm">
                <IntentPrefetchLink prefetch={false} href={ROUTES.register}>إنشاء حساب</IntentPrefetchLink>
              </Button>
            </>
          )}
        </nav>
      </div>

      <LazyCreateSheet open={createOpen} onOpenChange={setCreateOpen} />
    </header>
  );
}
