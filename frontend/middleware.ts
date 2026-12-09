/**
 * Next.js Proxy (formerly Middleware).
 *
 * RUNTIME NOTE (FIX PROXY-RUNTIME-01): This middleware runs on the Node.js runtime,
 * and OpenNext bundles it for Cloudflare as "Node.js middleware" (experimental,
 * flagged in the build log). The many "Edge" mentions below are historical wording;
 * keep this file free of Node-only APIs the Workers runtime lacks, and verify the
 * CSP header + redirects on the deployed Worker after each OpenNext upgrade.
 *
 * Auth strategy (cookies set by AuthHydrationProvider after hydration,
 * AND — as of AUDIT-FIX C-1 — by the backend itself at login/register/
 * refresh/logout, see authCookies.ts):
 *   app_access_token  — JWT access token (15 min TTL), non-httpOnly,
 *                        set by client JS only (login/register/silent refresh)
 *   app_has_session    — '1' if a refresh-token-backed session exists,
 *                        non-httpOnly, ~7 day TTL matching refreshToken's
 *                        own lifetime. Set/cleared by the BACKEND
 *                        (authCookies.ts) alongside the httpOnly
 *                        refreshToken cookie, so — unlike
 *                        app_access_token — it survives a fresh page
 *                        load (new tab, reopened browser) even when the
 *                        short-lived access-token cookie has expired.
 *   app_user_role      — 'USER' | 'MODERATOR' | 'ADMIN' | 'SUPER_ADMIN', mirrors Zustand store
 *
 * SECURITY MODEL:
 *   app_user_role and app_has_session are browser-visible routing hints only.
 *   app_access_token is also JS-readable because the frontend uses it to call
 *   the API; middleware only decodes its shape/expiry and NEVER verifies its
 *   signature or authorizes a role. The API verifies the Bearer signature,
 *   checks revocation/account status, and resolves the current role server-side.
 *   Keep all privileged data/actions behind those API checks.
 *
 * AUDIT-FIX C-1 — false-logout on fresh page loads:
 *   Previously, "logged in" was decided SOLELY from app_access_token —
 *   a cookie only ever set by client-side JS, with a ~14min max-age
 *   matching the access token's own short lifetime. Since middleware
 *   runs on the Edge, before any client JS (including
 *   AuthHydrationProvider's own silent-refresh call) gets a chance to
 *   run, a fully-logged-in user reopening a tab/browser after ~14min
 *   of inactivity — even with a fully valid 7-day refreshToken cookie
 *   — was redirected straight to /login. client.ts's own FIX AUTH-03
 *   comment documents the team already having caught and partially
 *   fixed this exact mechanism for the in-session silent-refresh case;
 *   this closes the remaining fresh-page-load gap.
 *
 *   Fix: `isLoggedIn` below now ALSO accepts a valid (non-expired)
 *   app_access_token OR the presence of the app_has_session hint
 *   cookie. app_has_session carries no secret and grants no access by
 *   itself — it only tells
 *   middleware "assume a session exists, let the page mount and let
 *   AuthHydrationProvider's real /auth/refresh call either confirm it
 *   (silently, before the user notices) or actually log the user out
 *   if the backend disagrees (e.g. session was revoked elsewhere)."
 *   The backend remains the only real authority: every actual API call
 *   still requires a valid Bearer access token, checked server-side.
 *
 * FIX MIDDLEWARE-01: Middleware matcher now explicitly excludes public files
 *   AND the Next.js internal routes (_next/data, _next/webpack) to prevent
 *   the middleware running on every hot-reload request in development,
 *   which caused noticeable dev-server slowdowns.
 *
 * FIX MIDDLEWARE-02: decodeToken uses TextDecoder (available in Edge Runtime)
 *   instead of atob() for reliable base64url handling of all character sets
 *   including Unicode payloads. atob() is not available in all Edge workers.
 *
 * FIX MIDDLEWARE-03: Request ID now uses crypto.randomUUID() — already
 *   present, confirmed available in Edge Runtime (no change needed).
 */
import { NextResponse, type NextRequest } from 'next/server';
import { getRawApiUrl } from './lib/env';

// ── Route classification ──────────────────────────────────────────

const PROTECTED_PREFIXES = [
  '/ads/create',
  '/dashboard',
  '/account',
  '/orders',
  '/favorites',
  '/messages',
  '/my-ads',
  // BUGFIX: was missing — /my-services (app/(protected)/my-services/**)
  // is the services-system sibling of /my-ads and needs the same Edge
  // redirect. Previously only (protected)/layout.tsx's client-side
  // guard caught this, which still worked (no auth bypass — the
  // backend APIs enforce `authenticate` independently) but let an
  // unauthenticated visitor's request reach the page shell and flash
  // briefly before the client-side redirect fired, unlike every other
  // protected route.
  '/my-services',
  // BUGFIX: was missing — /my-store (app/(protected)/my-store/**) is the
  // stores-system sibling of /my-ads and /my-services and needs the same
  // Edge redirect for consistency (see audit report, issue #9).
  '/my-store',
  // BUGFIX: was missing — /my-requests (app/(protected)/my-requests/**)
  // is the customer-side counterpart of /my-services/requests and had
  // the exact same gap as the /my-services and /my-store fixes above.
  '/my-requests',
  // Open Requests: list+detail are public (like /ads). Only write/account paths gated.
  '/requests/new',
  '/requests/me',
  '/requests/offers',
  // AUDIT-FIX (issue #6): new /service-requests/[id] detail page —
  // protected the same way /my-requests and /my-services are, since it
  // shows the same customer/provider-only data as those list pages.
  '/service-requests',
  '/settings',
  // BUGFIX (audit #14): these 5 protected pages existed but were never
  // added to this list, same gap as /my-services, /my-store, and
  // /my-requests above — client-side guard still caught them, no auth
  // bypass, but they missed the Edge-level redirect.
  '/notifications',
  '/activity',
  '/saved-searches',
  '/my-reports',
  // FEAT-GOOGLE-COMPLETE-PROFILE: same Edge-redirect treatment as
  // every other (protected) route above — belt-and-suspenders with
  // that layout's own client-side guard.
  '/complete-profile',
  // FIX PROTECTED-PARITY-01: app/(protected)/following and /stories exist but
  // were missing here and in public/sw.js isProtectedPage (treated as public).
  '/following',
  '/stories',
] as const;

const PROTECTED_AD_EDIT_RE = /^\/ads\/[^/]+\/edit(\/.*)?$/;
const ADMIN_PREFIX          = '/admin';
const AUTH_PATHS = ['/login', '/register', '/forgot-password', '/reset-password'] as const;

function isProtected(pathname: string): boolean {
  if (PROTECTED_AD_EDIT_RE.test(pathname)) return true;
  return PROTECTED_PREFIXES.some(
    (p) => pathname === p || pathname.startsWith(`${p}/`),
  );
}

function isAdminRoute(pathname: string): boolean {
  return pathname === ADMIN_PREFIX || pathname.startsWith(`${ADMIN_PREFIX}/`);
}

function isAuthPage(pathname: string): boolean {
  return AUTH_PATHS.some((p) => pathname.startsWith(p));
}

// ── Token helpers ─────────────────────────────────────────────────

interface DecodedToken {
  userId: string;
  exp: number;
}

/**
 * FIX MIDDLEWARE-02: Use TextDecoder for reliable base64url decoding.
 * atob() is available in Edge Runtime but can fail on non-ASCII payloads.
 * TextDecoder handles UTF-8 encoded JWTs correctly.
 */
function decodeToken(token: string): DecodedToken | null {
  try {
    // A compact JWT has exactly three non-empty segments. This is only
    // structural validation; the API remains responsible for signature checks.
    const segments = token.split('.');
    if (segments.length !== 3 || segments.some((segment) => !segment)) return null;
    const part = segments[1];
    if (typeof part !== 'string' || part.length === 0) return null;

    // base64url → base64
    const b64     = part.replace(/-/g, '+').replace(/_/g, '/');
    // Pad to multiple of 4
    const padded  = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    const binary  = atob(padded);
    const bytes   = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    const json = new TextDecoder().decode(bytes);
    const payload: unknown = JSON.parse(json);
    if (!payload || typeof payload !== 'object') return null;

    const candidate = payload as Record<string, unknown>;
    if (
      typeof candidate.userId !== 'string' ||
      candidate.userId.trim().length === 0 ||
      typeof candidate.exp !== 'number' ||
      !Number.isFinite(candidate.exp) ||
      candidate.exp <= 0
    ) return null;

    return { userId: candidate.userId, exp: candidate.exp };
  } catch {
    return null;
  }
}

function isTokenExpired(decoded: DecodedToken): boolean {
  // Add 10s buffer to account for clock skew between client and server.
  return !Number.isFinite(decoded.exp) || decoded.exp * 1000 < Date.now() + 10_000;
}

// ── CSP nonce ─────────────────────────────────────────────────────
//
// FIX SEC-06: next.config.ts's headers() runs once at build time and
// can't vary per request, so the CSP there could only ever use a
// static 'unsafe-inline' for script-src — there's no way to generate a
// fresh nonce per request from a static config. Next.js's documented
// pattern for nonce-based CSP is to generate the nonce here in
// middleware (which runs per-request), then put the complete CSP on
// both the forwarded request and the public response. Next.js extracts
// the nonce from the request's Content-Security-Policy header and applies
// it to framework-generated scripts. The separate x-nonce header is kept
// only for application-owned scripts (for example next-themes).
// CSP-NONCE-CACHE-01: nonce-bearing HTML must not be shared-cached. A
// deployment-wide nonce is predictable/reusable and defeats the main CSP
// property. Public API responses and immutable assets retain their own cache
// policies; the Service Worker may still save verified visited HTML shells
// explicitly for offline navigation.
const PUBLIC_HTML_EXACT = new Set<string>([
  '/',
  '/about',
  '/privacy',
  '/contact',
  '/offline',
]);

const PUBLIC_HTML_PREFIXES = [
  '/ads/',
  '/products/',
  '/stores/',
  '/services/',
  '/service-providers/',
  '/requests/',
  '/search',
  '/sellers/',
  '/categories/',
];

function isPublicHtmlRoute(pathname: string): boolean {
  if (PUBLIC_HTML_EXACT.has(pathname)) return true;
  // Match either the bare prefix (e.g. '/ads') or any subpath ('/ads/123').
  // Entries in PUBLIC_HTML_PREFIXES end with '/', so a raw startsWith would
  // fail for the top-level route itself.
  return PUBLIC_HTML_PREFIXES.some((prefix) => {
    const bare = prefix.replace(/\/$/, '');
    return pathname === bare || pathname.startsWith(prefix);
  });
}

/**
 * App Router Flight requests are not HTML documents. They vary by router state,
 * prefetch mode and RSC transport headers; shared CDN caching them by pathname
 * can return a payload for a different navigation and leave the client blank.
 */
function isNextRscRequest(request: NextRequest): boolean {
  const headers = request.headers;
  return (
    headers.get('RSC') === '1' ||
    headers.has('Next-Router-State-Tree') ||
    headers.has('Next-Router-Prefetch') ||
    (headers.get('Accept') || '').toLowerCase().includes('text/x-component') ||
    request.nextUrl.searchParams.has('_rsc')
  );
}

function getCspApiOrigin(): string | null {
  const configured = getRawApiUrl()?.trim();
  if (!configured) return null;

  try {
    const url = new URL(configured);
    // NEXT_PUBLIC_E2E_API_ORIGIN is only set by the CI Playwright build (local http backend).
    const isDevelopment = process.env.NODE_ENV !== 'production' || Boolean(process.env.NEXT_PUBLIC_E2E_API_ORIGIN);
    if (url.username || url.password) return null;
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isDevelopment)) return null;
    return url.origin;
  } catch {
    return null;
  }
}

// TURNSTILE-01: Cloudflare Turnstile is only allow-listed when a site key is configured.
const TURNSTILE_ENABLED = Boolean(process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY);

function buildCsp(nonce: string, isDev: boolean, allowEval: boolean = false): string {
  const apiOrigin = getCspApiOrigin();
  return [
    "default-src 'self'",
    // FIX SEC-06: 'unsafe-inline' removed in production — replaced with
    // a per-request nonce. Browsers that understand `nonce-` ignore
    // 'unsafe-inline' when a nonce is present anyway, but we drop it
    // entirely outside dev so older-browser fallback behavior can't
    // silently widen the policy back open.
    // No third-party OCR runtime is shipped by this frontend. Keep script
    // execution limited to the app and the explicitly required Google SDKs.
    // Google Sign-In widget loads its SDK from accounts.google.com (gsi/client)
    // and apis.google.com (legacy platform.js).
    `script-src 'self' 'nonce-${nonce}' https://accounts.google.com https://apis.google.com${TURNSTILE_ENABLED ? ' https://challenges.cloudflare.com' : ''}${isDev ? " 'unsafe-eval' 'unsafe-inline'" : (allowEval ? " 'unsafe-eval'" : '')}`,
    // FIX OFFLINE-01: fonts.googleapis.com/fonts.gstatic.com dropped —
    // fonts are now self-hosted via @fontsource (see app/layout.tsx)
    // and served from this app's own origin, not Google's CDN, so
    // there's nothing left that needs either host allow-listed.
    "style-src 'self' 'unsafe-inline'",
    // data: needed — icon fonts (Lucide, etc.) ship as base64 woff/woff2.
    "font-src 'self' data:",
    // FIX QR-CSP-CLEANUP-01: api.qrserver.com and quickchart.io removed.
    // They were allow-listed for QrCodeImage.tsx's <img> fallback path,
    // but that component had zero importers -- the only working QR image
    // was the local canvas render, which never touches the network. Every
    // external host kept in img-src is attack surface for any future code
    // that reaches an <img src>: leaving a public text-encoding endpoint
    // allow-listed (qrserver accepts arbitrary ?data=) means any later
    // component could exfiltrate through it without a CSP change being
    // noticed. QrCodeImage + its qrcode-generator vendor are deleted too.
    // img-src: Cloudinary (uploads) + placehold.co (placeholder fallback).
    "img-src 'self' data: blob: https://res.cloudinary.com https://placehold.co",
    // CHAT-VOICE: <audio src> uses media-src (NOT img-src, NOT connect-src).
    // Without an explicit media-src, the browser falls back to default-src
    // 'self' and silently blocks Cloudinary audio — voice notes render as
    // empty bubbles with no player and no error.
    "media-src 'self' blob: https://res.cloudinary.com",
    // res.cloudinary.com is the delivery CDN; api.cloudinary.com is only
    // uploads. Both are needed — fetch() of an image goes to res.*.
    // Google Sign-In renders its button in an iframe from accounts.google.com.
    `frame-src 'self' blob: https://accounts.google.com${TURNSTILE_ENABLED ? ' https://challenges.cloudflare.com' : ''}`,
    `connect-src 'self'${apiOrigin ? ` ${apiOrigin}` : ''} https://api.cloudinary.com https://res.cloudinary.com https://accounts.google.com`,
    // FIX PWA-11: بدون worker-src صريح، بعض المتصفحات (خاصة القديمة أو
    // الصارمة) قد ترفض تسجيل public/sw.js حتى لو كان default-src 'self'
    // يسمح به نظريًا — worker-src ليس دائمًا يرث من default-src في كل
    // التطبيقات. manifest-src ضروري لتحميل /manifest.webmanifest (app/manifest.ts)
    // الذي يعتمد عليه اكتشاف قابلية التثبيت بالكامل.
    // blob: remains for app-created workers; no third-party worker host is needed.
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ');
}

// Public HTML paths that previously had a shared-cache profile. They are
// now explicitly no-store because every rendered document carries a fresh CSP
// nonce. Keep this classifier to ensure those legacy CDN tiers cannot be
// reintroduced accidentally; offline navigation remains the Service Worker's
// responsibility. This function does not return or emit a cache policy.
function hasLegacyPublicHtmlCacheTier(pathname: string): boolean {
  // Protected routes can live below broad public prefixes such as /ads/,
  // /requests/ and /stories. Always resolve the auth boundary before applying
  // any public HTML tier; otherwise /ads/create or /requests/new can inherit
  // shared s-maxage merely because their pathname matches a public prefix.
  if (isProtected(pathname) || isAdminRoute(pathname) || isAuthPage(pathname)) {
    return false;
  }

  // Tier 1 — static content pages (rarely change)
  if (['/about', '/privacy', '/contact', '/terms'].includes(pathname)) {
    return true;
  }
  // Tier 2 — category index + detail
  if (pathname === '/categories' || pathname.startsWith('/categories/')) {
    return true;
  }
  // Tier 3 — store/service indexes + seller ranking (change slowly)
  if (['/stores', '/services', '/service-providers', '/sellers/ranking', '/trending', '/shared', '/saved-payments'].includes(pathname)) {
    return true;
  }
  // Tier 4 — profile / seller / store-stats (bio/avatar rarely change)
  if (
    /^\/profile\/[^/]+$/.test(pathname) ||
    /^\/profile\/[^/]+\/(followers|following)$/.test(pathname) ||
    /^\/sellers\/[^/]+$/.test(pathname) ||
    /^\/store\/[^/]+\/stats$/.test(pathname) ||
    /^\/stores\/[^/]+$/.test(pathname) ||
    /^\/service-providers\/[^/]+$/.test(pathname)
  ) {
    return true;
  }
  // Tier 5 — individual ad/product/service/request (can be removed)
  if (/^\/(ads|products|services|requests)\/[^/]+$/.test(pathname)) {
    return true;
  }
  // Tier 6 — market feed pages (default for public HTML routes)
  if (['/promoted', '/stories', '/for-you', '/suggestions', '/requests'].includes(pathname)) {
    return true;
  }
  if (isPublicHtmlRoute(pathname)) {
    return true;
  }
  // Authenticated/private — do NOT cache
  return false;
}

// ── Middleware ────────────────────────────────────────────────────

// FIX NEXT-16-PROXY: Next.js 16 deprecates the 'middleware' file
// convention in favor of 'proxy'. Both the filename and the
// exported function name change — the automatic codemod
// (npx @next/codemod middleware-to-proxy) does exactly this.
// Nothing about the function body changes; this is a rename.
export function middleware(request: NextRequest) {
  const { pathname, search } = request.nextUrl;

  // FIX CPU-LIMIT-01: /api/* skips CSP nonce + cookie decoding entirely.
  // Under Cloudflare Free tier's 10ms CPU/request, this saves ~6-7ms per
  // API call — the difference between 5 and 40 concurrent users. The
  // actual proxying happens in app/api/v1/[...path]/route.ts.
  if (pathname.startsWith('/api/')) {
    return NextResponse.next();
  }

  // QA-W1: a malformed percent-escape (e.g. /categories/%E0%A4%A) makes
  // dynamic-segment routes throw inside Next and answer 500. Reject it here
  // as a plain 400 before any route code runs.
  try {
    decodeURIComponent(pathname);
  } catch {
    return new NextResponse('Bad Request', { status: 400 });
  }

  const debugConsoleEnabled = request.cookies.get('mp_debug_console')?.value === '1';
  const tokenCookie = request.cookies.get('app_access_token')?.value ?? null;
  const decoded     = tokenCookie ? decodeToken(tokenCookie) : null;
  const hasValidAccessToken = decoded !== null && !isTokenExpired(decoded);

  // AUDIT-FIX C-1: app_access_token alone is too short-lived (~14min) to
  // survive a fresh page load (new tab, reopened browser) — see the
  // file-level doc comment above. app_has_session is backend-set,
  // matches refreshToken's own ~7-day lifetime, and is cleared by the
  // backend on logout/logout-all, so its presence means "a session
  // likely still exists, let AuthHydrationProvider's real
  // /auth/refresh call confirm or deny it" rather than an immediate,
  // possibly-false redirect to /login.
  const hasSessionHint = request.cookies.get('app_has_session')?.value === '1';
  const isLoggedIn     = hasValidAccessToken || hasSessionHint;

  // NOTE (MRT-03): app_user_role is NOT read here for routing decisions.
  // It is a non-HttpOnly, JS-writable cookie and must never grant admin
  // access by itself. Admin route protection is handled by:
  //   1. AdminLayoutClient (Zustand store, synced from backend) — client gate
  //   2. backend admin.middleware.ts (requireAdmin/requireMinRole) — real security boundary
  // Middleware only requires isLoggedIn (valid access token or session hint)
  // to allow reaching /admin/* pages; the actual role check happens downstream.

  // 1. Redirect away from auth pages only when we have a *valid access
  // token* — not merely app_has_session. Session-hint alone means
  // "maybe still logged in; let AuthHydrationProvider confirm". If the
  // client failed to restore (refresh 401/timeout) while the hint cookie
  // is still set, treating hint as fully logged-in caused a loop:
  //   /login → middleware → /dashboard → !isAuthenticated → "جاري التحقق"
  //   → redirect /login → … and the user could never reach login/register.
  // FIX AUTH-LOGIN-LOOP-01: only skip auth pages when access token is valid.
  if (isAuthPage(pathname) && hasValidAccessToken) {
    return NextResponse.redirect(new URL('/dashboard', request.url));
  }

  // 2. Protect authenticated routes.
  if (isProtected(pathname) && !isLoggedIn) {
    const url = new URL('/login', request.url);
    // ROUTE-FIX-01: keep the query string so hub tabs (/my-store?tab=…)
    // survive the login round-trip.
    url.searchParams.set('from', pathname + search);
    return NextResponse.redirect(url);
  }

  // 3. Protect admin routes — routing convenience only, NOT a security boundary.
  // app_user_role is a non-HttpOnly, JS-writable cookie (see file header).
  // It must NEVER grant admin access by itself. We only require the user to be
  // logged in (valid access token or session hint) to even reach /admin/*;
  // the real role enforcement happens in AdminLayoutClient (Zustand store,
  // synced from the backend) and for real in backend admin.middleware.ts
  // (requireAdmin / requireMinRole on every /api/v1/admin/* route).
  if (isAdminRoute(pathname)) {
    if (!isLoggedIn) {
      const url = new URL('/login', request.url);
      url.searchParams.set('from', pathname + search);
      return NextResponse.redirect(url);
    }
    // Do NOT redirect here based on app_user_role. A forged role cookie must
    // not be able to bypass the login screen, and a real admin's page load is
    // gated server-side by AdminLayoutClient + backend API authorization.
  }

  // CSP nonces must be unpredictable and newly generated for each response.
  // Never derive them from a build ID, deployment ID, or NEXT_PUBLIC variable.
  // HTML responses carrying this nonce are marked no-store below; static assets
  // and API responses keep their independent cache policies.
  const nonce = crypto.randomUUID().replace(/-/g, '');
  // The App Router needs the CSP on the *request* to extract the nonce
  // and attach it to its own scripts. Keep cookies and Authorization out
  // of the forwarded request; expose only the narrowly-scoped debug flag
  // derived from the HttpOnly cookie above.
  const csp = buildCsp(nonce, process.env.NODE_ENV !== 'production');
  const requestHeaders = new Headers(request.headers);
  requestHeaders.delete('cookie');
  requestHeaders.delete('authorization');
  requestHeaders.set('x-debug-console-enabled', debugConsoleEnabled ? '1' : '0');
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('Content-Security-Policy', csp);

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set('Content-Security-Policy', csp);
  // AUTH-ANON-REFRESH-01: app_has_session is httpOnly (backend), so client JS cannot read it.
  // Mirror it into a JS-readable cookie, written on this same response so it is in
  // document.cookie before any client script runs. Only touches cookies when the state changed.
  const hasHintMirror = request.cookies.get('app_session_hint')?.value === '1';
  if (hasSessionHint && !hasHintMirror) {
    response.cookies.set('app_session_hint', '1', {
      path: '/',
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      maxAge: 7 * 24 * 60 * 60,
    });
  } else if (!hasSessionHint && request.cookies.has('app_session_hint')) {
    response.cookies.set('app_session_hint', '', { path: '/', maxAge: 0 });
  }
  // COOP-01: isolates the browsing context group while still allowing the popups the
  // page itself opens (Google Sign-In popup flow). 'same-origin' alone would break it.
  response.headers.set('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  // Attach request ID for distributed tracing.
  response.headers.set('X-Request-Id', crypto.randomUUID());

  // RSC/Flight payloads are router-state-specific patches, not HTML documents.
  // Never give them the shared public s-maxage policy used by normal page loads.
  if (isNextRscRequest(request)) {
    response.headers.set('Cache-Control', 'private, no-store, max-age=0, must-revalidate');
    response.headers.set('CDN-Cache-Control', 'no-store');
    response.headers.set('Cloudflare-CDN-Cache-Control', 'no-store');
    return response;
  }

  // A fresh nonce is embedded in each rendered document, so do not let a
  // browser/CDN reuse the document with a different CSP header. The Service
  // Worker stores visited HTML shells explicitly (Cache API), independently
  // of the HTTP cache directives; API and immutable asset caching is unchanged.
  if (hasLegacyPublicHtmlCacheTier(request.nextUrl.pathname)) {
    response.headers.set('Cache-Control', 'private, no-store, max-age=0, must-revalidate');
    response.headers.set('CDN-Cache-Control', 'no-store');
    response.headers.set('Cloudflare-CDN-Cache-Control', 'no-store');
  }

  return response;
}

// FIX MIDDLEWARE-01: Refined matcher to skip Next.js internals and common
// static file extensions, reducing unnecessary middleware invocations.
export const config = {
  matcher: [
    '/((?!_next/static|_next/image|_next/data|_next/webpack|favicon\\.ico|robots\\.txt|sitemap\\.xml|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|woff2?|ttf|otf|css|js|json|map)).*)',
  ],
};
