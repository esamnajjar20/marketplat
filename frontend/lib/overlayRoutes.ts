/**
 * Routes where floating promo layers (analytics consent card, install-app
 * banner) must stay hidden: they sit over the form's submit area on phones
 * (390x844 shows the city field and the submit button behind them).
 * Consent is still asked on every other page.
 */
const OVERLAY_FREE_PREFIXES = [
  '/login',
  '/register',
  '/forgot-password',
  '/reset-password',
  '/verify-email',
  '/complete-profile',
  // Long creation forms: a floating banner covers the wizard's Next/Publish row.
  '/requests/new',
  '/my-store/products/new',
  '/my-services/new',
  '/ads/create',
] as const;

export function isOverlayFreeRoute(pathname: string | null | undefined): boolean {
  if (!pathname) return false;
  return OVERLAY_FREE_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}
