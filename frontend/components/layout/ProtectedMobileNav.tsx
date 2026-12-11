'use client';

/**
 * ProtectedMobileNav — slide-out drawer navigation for the authenticated
 * section on small screens.
 *
 * AUDIT-FIX (protected #1 — critical): ProtectedSidebar is
 * `hidden ... md:block`, and ProtectedHeader had no hamburger/drawer
 * trigger and no fallback at all under `md` — unlike (public), which
 * already solves the identical problem with MobileNav.tsx. Below `md`,
 * the five ProtectedSidebar links (dashboard/my ads/favorites/messages/
 * settings) were reachable only through UserMenu, and UserMenu itself
 * doesn't cover every destination either. This drawer follows the same
 * open/close wiring as MobileNav (useUIStore's isMobileNavOpen), but
 * with its own trigger scoped to ProtectedHeader, and a link set that
 * covers ProtectedSidebar's five links plus the destinations documented
 * as under-linked in the same audit pass: "خدماتي" (#2), "متجري" which
 * now also links onward to /my-store/followed (#3), and "البحثات
 * المحفوظة" (#4, already added onto ProtectedSidebar directly, included
 * here too for parity since ProtectedSidebar is exactly what's hidden
 * at this breakpoint).
 *
 * REORG-07: added a "تصفح" section (same 5 links as public MobileNav —
 * home/search/stores/services/service-providers) as the first section.
 * Previously this drawer only had account links; a signed-in user on
 * mobile had no path back to public browse without leaving the
 * protected section, same gap REORG-06 closed on desktop via
 * ProtectedHeader.
 *
 * REORG-08: "نشاطي" (/activity) added to LINKS — present in MobileNav
 * and ProtectedSidebar already, was the one place it was missing.
 *
 * REORG-04: "خدماتي" and "متجري" became disclosure groups here too,
 * same structure/children as ProtectedSidebar's DisclosureGroup, so the
 * two navs stay in sync instead of one having flat links to just the
 * group roots.
 *
 * ROLE-SEP 3.2: same state layer as ProtectedSidebar — collapses to a
 * single CTA row per group until the user has a SellerProfile /
 * ServiceProviderDetails. See ProtectedSidebar's doc comment: gated on
 * isSuccess && data only, no isError branch — loading and "not yet"
 * and a real fetch error all render identically as the CTA row.
 * Duplicated here rather than shared because the two navs already
 * don't share a component, only the group constants' shape.
 *
 * SELLER-GATE UPDATE: "نشر إعلان" already has two always-visible entry
 * points at this breakpoint — the CTA in ProtectedHeader and BottomNav's
 * raised center button — both now swap to "أنشئ حساب بائع" for
 * non-sellers, so no separate adCreate link was added here. إعلاناتي
 * WAS added below (see SELLER-GATE comment near LINKS), since unlike
 * adCreate it had no other entry point in this drawer.
 */

import { Suspense, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import IntentPrefetchLink from '@/components/navigation/IntentPrefetchLink';
import { usePathname } from 'next/navigation';
import { WithSearch } from '@/components/layout/WithSearch';
import { ChevronDown, ChevronLeft, User, ExternalLink, Store, GalleryVerticalEnd } from 'lucide-react';
import { useUIStore, selectIsMobileNavOpen } from '@/store/ui.store';
import { useLogout } from '@/hooks/mutations/useAuthMutations';
import { useAuthStore, selectIsAdminTier, selectUser } from '@/store/auth.store';
import { cn } from '@/lib/utils';
import { ROUTES } from '@/lib/constants';
import { BROWSE_LINKS, ACTIVITY_GROUP, SERVICES_GROUP, STORE_GROUP, SALES_GROUP, settingsGroupFor, requestsGroupFor, navChildIsActive, type NavDisclosureGroup } from '@/lib/navigation';
import { useIsSeller } from '@/hooks/queries/useSellers';
import { useIsProvider } from '@/hooks/queries/useServiceProviders';
import { useMyStore } from '@/hooks/queries/useStores';
import { useNavigationUsage } from '@/hooks/useNavigationUsage';

const selectCloseMobileNav = (s: ReturnType<typeof useUIStore.getState>) => s.closeMobileNav;
const selectToggleMobileNav = (s: ReturnType<typeof useUIStore.getState>) => s.toggleMobileNav;

// Primary account destinations. Secondary activity items are under
// ACTIVITY_GROUP (same grouping as ProtectedSidebar).
const LINKS = [
  { label: 'لوحة التحكم', href: ROUTES.dashboard },
  { label: 'الرسائل', href: ROUTES.messages },
] as const;

const NAV_ID = 'protected-mobile-nav-drawer';
const TOGGLE_ID = 'protected-mobile-nav-toggle';

function MyAdsDrawerLink({ active, onNavigate }: { active: boolean; onNavigate: () => void }) {
  return (
    <IntentPrefetchLink
      href={ROUTES.myAds}
      prefetch={false}
      onClick={onNavigate}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'flex h-11 items-center rounded-[10px] px-3 text-card-title font-semibold transition-colors',
        active ? 'bg-primary/10 font-extrabold text-primary' : 'text-foreground hover:bg-muted/60',
      )}
    >
      إعلاناتي
    </IntentPrefetchLink>
  );
}

function DrawerDisclosureGroup({
  group, pathname, onNavigate, search = '',
}: {
  group: typeof SERVICES_GROUP | typeof STORE_GROUP | typeof SALES_GROUP | NavDisclosureGroup; // + requests/settings via NavDisclosureGroup
  pathname: string;
  onNavigate: () => void;
  search?: string;
}) {
  const isAnyChildActive = group.children.some((c) => navChildIsActive(pathname, c, search));
  const [isOpen, setIsOpen] = useState(isAnyChildActive);

  return (
    <li>
      <button
        type="button"
        onClick={() => setIsOpen((v) => !v)}
        aria-expanded={isOpen}
        className={cn(
          'flex h-11 w-full items-center gap-2 rounded-[10px] px-3 text-card-title transition-colors',
          isAnyChildActive
            ? 'bg-primary/10 font-extrabold text-primary'
            : 'font-semibold text-foreground hover:bg-muted/60',
        )}
      >
        <span className="flex-1 text-start">{group.label}</span>
        {isOpen
          ? <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          : <ChevronLeft className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />}
      </button>
      {isOpen && (
        <ul className="mt-0.5 flex flex-col gap-0.5">
          {group.children.map((child) => {
            const isActive = navChildIsActive(pathname, child, search);
            return (
              <li key={child.href}>
                <IntentPrefetchLink
                  href={child.href}
                  // FIX RSC-PREFETCH-STORM-02: defer sidebar/drawer prefetch until intent.
                  prefetch={false}
                  onClick={onNavigate}
                  aria-current={isActive ? 'page' : undefined}
                  className={cn(
                    'flex h-11 items-center border-s-2 ms-3 pe-3 ps-3 text-sm transition-colors',
                    isActive
                      ? 'rounded-e-[10px] border-primary bg-primary/10 font-extrabold text-primary'
                      : 'border-border font-semibold text-foreground hover:bg-muted/60',
                  )}
                >
                  {child.label}
                </IntentPrefetchLink>
              </li>
            );
          })}
        </ul>
      )}
    </li>
  );
}

export function ProtectedMobileNav({ hideTrigger = false }: { hideTrigger?: boolean } = {}) {
  const isOpen = useUIStore(selectIsMobileNavOpen);
  const toggle = useUIStore(selectToggleMobileNav);
  const close = useUIStore(selectCloseMobileNav);
  const pathname = usePathname();
  const user = useAuthStore(selectUser);
  const isAdminTier = useAuthStore(selectIsAdminTier);
  const { mutate: logout, isPending: isLoggingOut } = useLogout();
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const drawerRef = useRef<HTMLElement>(null);
  // Render the portal after the first client commit. useEffect runs after
  // hydration, so an additional requestIdleCallback/setTimeout delay is not
  // needed; that delay left the drawer and its links unavailable for seconds
  // on slower devices and made keyboard navigation appear broken.
  const [portalReady, setPortalReady] = useState(false);
  useEffect(() => setPortalReady(true), []);
  const { isSeller, isLoaded: sellerLoaded, showRoleSkeleton } = useIsSeller();
  const { isProvider, showRoleSkeleton: showProviderSkeleton } = useIsProvider();
  // The drawer is rendered off-canvas even when closed. Its store link is
  // not visible until the user opens it, so do not load /stores/me on every
  // protected page just to prepare a hidden navigation label.
  const { data: myStore } = useMyStore({ enabled: isSeller && isOpen });
  const { recordNavigation, isUsed } = useNavigationUsage();
  const [showBrowse, setShowBrowse] = useState(true);

  useEffect(() => {
    if (!isOpen) return;

    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        close();
        return;
      }
      if (e.key !== 'Tab') return;

      const root = drawerRef.current;
      if (!root) return;
      const focusable = Array.from(
        root.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((element) => !element.hasAttribute('aria-hidden'));
      if (!focusable.length) return;

      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }

    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [isOpen, close]);

  // BUG FIX: opening this drawer previously left <body> free to scroll
  // — with the drawer fixed-positioned on top, scrolling (touch drag or
  // wheel) still moved the dashboard content underneath it, since
  // nothing told the page itself to stop scrolling while the drawer is
  // open. Locking overflow on <body> for the duration is the standard
  // fix (same technique any modal/sheet needs); restored on close or
  // unmount so normal scrolling always resumes.
  useEffect(() => {
    if (!isOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    // Lets floating banners (consent, install) step aside while the drawer is open.
    document.documentElement.dataset.navOpen = 'true';
    return () => {
      document.body.style.overflow = previousOverflow;
      delete document.documentElement.dataset.navOpen;
    };
  }, [isOpen]);

  // SW-FIX-DRAWER-FOCUS-MOUNT: the previous version unconditionally
  // ran the else-branch (focus the toggle) on first mount whenever the
  // drawer started closed — meaning merely landing on /dashboard with
  // no user interaction yanked keyboard focus to the hamburger button.
  // Only run the restore branch when the drawer has actually been open
  // at least once before.
  const wasOpenRef = useRef(false);
  useEffect(() => {
    if (isOpen) {
      wasOpenRef.current = true;
      closeButtonRef.current?.focus();
    } else if (wasOpenRef.current) {
      wasOpenRef.current = false;
      (document.getElementById(TOGGLE_ID) as HTMLButtonElement | null)?.focus();
    }
  }, [isOpen]);

  return (
    <>
      {/* PERF-BUNDLE-HEADER-02: hideTrigger → الزر يرسمه LazyProtectedMobileNav (خفيف) والدرج يُحمَّل عند أول فتح. */}
      {!hideTrigger && (
        <button type="button"
          id={TOGGLE_ID}
          onClick={toggle}
          className="inline-flex min-h-11 min-w-11 flex-col items-center justify-center rounded-lg p-2 hover:bg-muted lg:hidden"
          aria-label={isOpen ? 'أغلق القائمة' : 'افتح القائمة'}
          aria-expanded={isOpen}
          aria-controls={NAV_ID}
        >
          <span aria-hidden="true" className="block h-0.5 w-5 bg-foreground" />
          <span aria-hidden="true" className="mt-1 block h-0.5 w-5 bg-foreground" />
          <span aria-hidden="true" className="mt-1 block h-0.5 w-5 bg-foreground" />
        </button>
      )}

      {portalReady && createPortal(
        <>
      {isOpen && (
        <div
          className="fixed inset-0 z-[90] bg-foreground/45 backdrop-blur-[2px] transition-opacity duration-150 lg:hidden"
          onClick={close}
          aria-hidden="true"
        />
      )}

      <nav
        id={NAV_ID}
        className={cn(
          // RTL/viewport guard: logical inline-start anchors the panel
          // to the right in this RTL app; the width is capped at 100vw.
          //
          // BUG FIX: overflow-y-auto + overscroll-contain added. The
          // panel is fixed inset-y-0 (full viewport height) with no
          // scroll container of its own, while the body-scroll-lock
          // effect above sets document.body's overflow to hidden while
          // open. Once a DrawerDisclosureGroup ("متجري"/"خدماتي")
          // expands and pushes the list taller than the viewport, there
          // was nothing left that could scroll — not the body (locked)
          // and not the panel (no overflow rule) — so the extra items
          // were just clipped and unreachable. overflow-y-auto lets the
          // panel itself scroll; overscroll-contain stops that scroll
          // from chaining to the locked body once the panel hits its
          // own top/bottom.
          // FIX PWA-STANDALONE: same edge-to-edge clipping as MobileNav.tsx
          // (see its identical fix's comment) — this panel's p-6 top
          // padding isn't enough to clear the OS status bar in standalone/
          // TWA mode, since there's no browser chrome to push fixed
          // inset-y-0 content below it.
          'fixed inset-y-0 [inset-inline-start:0] [inset-inline-end:auto] z-[100] box-border w-[min(18rem,100vw)] max-w-[100vw] overflow-y-auto overscroll-contain border-e border-border bg-background p-5 pt-[max(1.25rem,env(safe-area-inset-top))] text-right text-foreground shadow-xl transition-transform duration-200 ease-out lg:hidden',
          // start-0 (inset-inline-start) in this RTL app (dir="rtl") maps
          // to right:0 — MDN: "with direction rtl, inset-inline-start
          // moves the element from the left side to the right side".
          // transform is a physical property and never mirrors with
          // dir. For a right-anchored (start-0/right:0) drawer, closing
          // must move it RIGHT (positive translate-x-full) to clear the
          // viewport — negative translate-x-full instead pushes it
          // left, onto the visible portion of the screen. Kept in sync
          // with MobileNav.tsx's identical drawer so the side menu
          // opens from the same edge across the public and protected
          // areas.
          isOpen ? 'translate-x-0' : 'translate-x-full',
        )}
        ref={drawerRef}
        dir="rtl"
        aria-label="القائمة الشخصية"
        // SW-FIX-DRAWER-INERT: was `aria-hidden={!isOpen}` on an
        // off-canvas <nav> kept in the DOM (translate-x-full) — links
        // and buttons stayed keyboard-focusable while hidden from AT,
        // which Chrome now warns about ("Blocked aria-hidden on an
        // element because its descendant retained focus") and which
        // confuses screen-reader tree navigation. React 19 supports
        // `inert` natively — it removes the whole subtree from the a11y
        // tree, blocks focus, and blocks events in one attribute, which
        // is exactly what an off-canvas drawer needs.
        inert={!isOpen}
      >
        <div className="flex items-center justify-between">
          <span className="text-base font-semibold">القائمة</span>
          <button type="button"
            ref={closeButtonRef}
            onClick={close}
            className="min-h-11 min-w-11 rounded-lg p-2 text-primary hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-label="أغلق القائمة"
          >
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none">
              <path d="M2 2l12 12M14 2L2 14" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
            </svg>
          </button>
        </div>

        <button
          type="button"
          onClick={() => setShowBrowse((value) => !value)}
          aria-expanded={showBrowse}
          className="mt-6 flex min-h-11 w-full items-center gap-2 rounded-md px-3 text-xs font-medium text-primary hover:bg-muted"
        >
          <span className="flex-1 text-start">استكشاف</span>
          {showBrowse ? <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" /> : <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />}
        </button>
        {showBrowse && (
          <ul className="flex flex-col gap-1">
            {BROWSE_LINKS.map((link) => (
              <li key={link.href}>
                <IntentPrefetchLink
                  href={link.href}
                  prefetch={false}
                  onClick={() => { recordNavigation(link.href); close(); }}
                  aria-current={pathname === link.href ? 'page' : undefined}
                  className={cn(
                    'flex h-11 items-center gap-3 rounded-[10px] px-3 text-card-title font-semibold transition-colors',
                    pathname === link.href
                      ? 'bg-primary/10 font-extrabold text-primary'
                      : 'text-foreground hover:bg-muted/60',
                  )}
                >
                  {link.icon && <link.icon className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />}
                  {link.label}
                </IntentPrefetchLink>
              </li>
            ))}
          </ul>
        )}

        <ul className="mt-3 flex flex-col gap-1 border-t pt-3">
          {LINKS.map((link) => {
            // SW-FIX-PMN-DEAD-CAST: same as ProtectedSidebar's fix — no
            // activeMatch field exists on LINKS entries.
            const isActive = pathname.startsWith(link.href);
            return (
              <li key={link.href}>
                <IntentPrefetchLink
                  href={link.href}
                  // FIX RSC-PREFETCH-STORM-02: see ProtectedSidebar.
                  prefetch={false}
                  onClick={() => { recordNavigation(link.href); close(); }}
                  aria-current={isActive ? 'page' : undefined}
                  className={cn(
                    'flex h-11 items-center rounded-[10px] px-3 text-card-title font-semibold transition-colors',
                    isActive ? 'bg-primary/10 font-extrabold text-primary' : 'text-foreground hover:bg-muted/60',
                  )}
                >
                  {link.label}
                </IntentPrefetchLink>
              </li>
            );
          })}

          {/* NAV-ORDER: same priority as ProtectedSidebar / BROWSE_LINKS */}
          {showRoleSkeleton && (
            <li aria-hidden className="px-3 py-2">
              <div className="h-9 loading-pulse rounded-md bg-muted/70" />
            </li>
          )}
          {!showRoleSkeleton && isSeller && (
            <li>
              {/* ROUTES.myAds is `/activity?tab=ads` (ACTIVITY-HUB-01): the tab lives
                  in the query, which `pathname` never contains, so the old
                  `pathname === ROUTES.myAds` check could never be true. Resolve the
                  active state through navChildIsActive + WithSearch like the groups. */}
              <Suspense fallback={<MyAdsDrawerLink active={false} onNavigate={close} />}>
                <WithSearch>
                  {(search) => (
                    <MyAdsDrawerLink
                      active={navChildIsActive(pathname, { href: ROUTES.myAds }, search)}
                      onNavigate={close}
                    />
                  )}
                </WithSearch>
              </Suspense>
            </li>
          )}
          {sellerLoaded && !isSeller && (
            <li>
              <IntentPrefetchLink
                href={ROUTES.settings.seller}
                prefetch={false}
                onClick={close}
                aria-current={pathname === ROUTES.settings.root ? 'page' : undefined}
                className={cn(
                  'flex h-11 items-center gap-2 rounded-[10px] px-3 text-card-title font-semibold transition-colors',
                  pathname === ROUTES.settings.root
                    ? 'bg-primary/10 font-extrabold text-primary'
                    : 'text-foreground hover:bg-muted/60',
                )}
              >
                <Store className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                أنشئ حساب بائع
              </IntentPrefetchLink>
            </li>
          )}
          {isSeller && (
            <Suspense fallback={<DrawerDisclosureGroup group={STORE_GROUP} pathname={pathname} onNavigate={close} />}>
              <WithSearch>
                {(search) => (
                  <DrawerDisclosureGroup group={STORE_GROUP} pathname={pathname} onNavigate={close} search={search} />
                )}
              </WithSearch>
            </Suspense>
          )}
          {isSeller && myStore?.status === 'ACTIVE' && (
            <li>
              <IntentPrefetchLink
                href={ROUTES.storeDetail(myStore.id)}
                prefetch={false}
                onClick={close}
                aria-current={pathname.startsWith(ROUTES.storeDetail(myStore.id)) ? 'page' : undefined}
                className={cn(
                  'flex h-11 items-center gap-2 rounded-[10px] px-3 text-card-title font-semibold transition-colors',
                  pathname.startsWith(ROUTES.storeDetail(myStore.id))
                    ? 'bg-primary/10 font-extrabold text-primary'
                    : 'text-foreground hover:bg-muted/60',
                )}
              >
                <ExternalLink className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                عرض متجري
              </IntentPrefetchLink>
            </li>
          )}
          {showProviderSkeleton && (
            <li aria-hidden className="px-3 py-2">
              <div className="h-9 loading-pulse rounded-md bg-muted/60" />
            </li>
          )}
          {(isSeller || isProvider) && (
            <li>
              <Suspense fallback={<DrawerDisclosureGroup group={SALES_GROUP} pathname={pathname} onNavigate={close} />}>
                <WithSearch>
                  {(search) => <DrawerDisclosureGroup group={SALES_GROUP} pathname={pathname} onNavigate={close} search={search} />}
                </WithSearch>
              </Suspense>
            </li>
          )}
          {!showProviderSkeleton && isProvider && (
            <Suspense fallback={<DrawerDisclosureGroup group={SERVICES_GROUP} pathname={pathname} onNavigate={close} />}>
              <WithSearch>
                {(search) => (
                  <DrawerDisclosureGroup group={SERVICES_GROUP} pathname={pathname} onNavigate={close} search={search} />
                )}
              </WithSearch>
            </Suspense>
          )}
          <DrawerDisclosureGroup group={requestsGroupFor(false)} pathname={pathname} onNavigate={() => { recordNavigation(ROUTES.myOpenRequests); close(); }} />
          {user && (
            <li>
              <IntentPrefetchLink
                href={ROUTES.userProfile(user.id)}
                prefetch={false}
                onClick={close}
                aria-current={pathname.startsWith(ROUTES.userProfile(user.id)) ? 'page' : undefined}
                className={cn(
                  'flex h-11 items-center gap-2 rounded-[10px] px-3 text-card-title font-semibold transition-colors',
                  pathname.startsWith(ROUTES.userProfile(user.id))
                    ? 'bg-primary/10 font-extrabold text-primary'
                    : 'text-foreground hover:bg-muted/60',
                )}
              >
                <User className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                عرض ملفي
              </IntentPrefetchLink>
            </li>
          )}
          {(pathname.startsWith(ROUTES.activity) || isUsed(ROUTES.activity) || isUsed(ROUTES.favorites) || isUsed(ROUTES.savedSearches)) && (
            <Suspense fallback={<DrawerDisclosureGroup group={ACTIVITY_GROUP} pathname={pathname} onNavigate={close} />}>
              <WithSearch>
                {(search) => (
                  <DrawerDisclosureGroup group={ACTIVITY_GROUP} pathname={pathname} onNavigate={() => { recordNavigation(ROUTES.activity); close(); }} search={search} />
                )}
              </WithSearch>
            </Suspense>
          )}

          <Suspense fallback={<DrawerDisclosureGroup group={settingsGroupFor(isSeller)} pathname={pathname} onNavigate={close} />}>
            <WithSearch>
              {(search) => (
                <DrawerDisclosureGroup group={settingsGroupFor(isSeller)} pathname={pathname} onNavigate={() => { recordNavigation(ROUTES.settings.root); close(); }} search={search} />
              )}
            </WithSearch>
          </Suspense>

          {/* VISUAL-BATCH6-07: direct stories entry — it used to sit only
              inside the collapsed نشاطي disclosure, effectively hidden. */}
          <li>
            <IntentPrefetchLink
              href={ROUTES.stories}
              prefetch={false}
              onClick={close}
              aria-current={pathname.startsWith(ROUTES.stories) ? 'page' : undefined}
              className={cn(
                'flex h-11 items-center gap-2 rounded-[10px] px-3 text-card-title font-semibold transition-colors',
                pathname.startsWith(ROUTES.stories)
                  ? 'bg-primary/10 font-extrabold text-primary'
                  : 'text-foreground hover:bg-muted/60',
              )}
            >
              <GalleryVerticalEnd className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
              القصص
            </IntentPrefetchLink>
          </li>

          {isAdminTier && (
            <li>
              <IntentPrefetchLink
                href={ROUTES.admin.dashboard}
                prefetch={false}
                onClick={close}
                aria-current={pathname === ROUTES.admin.root || pathname.startsWith(`${ROUTES.admin.root}/`) ? 'page' : undefined}
                className={cn(
                  'flex h-11 items-center rounded-[10px] px-3 text-card-title font-semibold transition-colors',
                  pathname === ROUTES.admin.root || pathname.startsWith(`${ROUTES.admin.root}/`)
                    ? 'bg-primary/10 font-extrabold text-primary'
                    : 'text-foreground hover:bg-muted/60',
                )}
              >
                لوحة الإدارة
              </IntentPrefetchLink>
            </li>
          )}
          <li>
            <button type="button"
              onClick={() => { logout(); close(); }}
              disabled={isLoggingOut}
              className="flex h-11 w-full items-center rounded-[10px] px-3 text-start text-card-title font-semibold text-destructive hover:bg-muted/60 disabled:opacity-50"
            >
              {isLoggingOut ? 'جارٍ تسجيل الخروج…' : 'تسجيل الخروج'}
            </button>
          </li>
        </ul>
      </nav>
        </>,
        document.body,
      )}
    </>
  );
}
