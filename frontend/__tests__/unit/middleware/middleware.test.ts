/**
 * __tests__/unit/middleware/middleware.test.ts
 *
 * Coverage targets:
 *  - isProtected: all PROTECTED_PREFIXES + edit regex
 *  - isAdminRoute: /admin paths
 *  - isAuthPage: /login, /register, /forgot-password, /reset-password
 *  - decodeToken: valid JWT / malformed / expired
 *  - isTokenExpired: expired / valid / 10s buffer
 *  - middleware function:
 *    1. Auth page + logged-in → redirect /dashboard
 *    2. Protected route + no token → redirect /login?from=path
 *    3. Protected route + valid token → passes through
 *    4. Admin route + no token → redirect /login
 *    5. Admin route + USER role → passes through to client UX gate
 *    6. Admin route + ADMIN role → passes through
 *    7. Public route → passes through (no redirect)
 *    8. Role cookie is ignored for authorization decisions
 *    9. Request-ID header is always set on pass-through
 */
import { describe, it, expect } from 'vitest';
import { NextRequest } from 'next/server';

// We test the middleware function directly — import it from the source.
// Because next/server is available in jsdom via vitest, this should work.
import { middleware } from '@/middleware';

// ── Helpers ───────────────────────────────────────────────────────

/**
 * Build a minimal JWT with the given payload (HS256 header, no real signature).
 * Sufficient for the middleware's pure-decode usage (it does NOT verify signatures).
 */
function makeJwt(payload: object): string {
  const header  = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).replace(/=/g, '');
  const body    = btoa(JSON.stringify(payload)).replace(/=/g, '');
  return `${header}.${body}.fakesig`;
}

function futureExp(secondsFromNow = 900): number {
  return Math.floor(Date.now() / 1000) + secondsFromNow;
}

function pastExp(secondsAgo = 60): number {
  return Math.floor(Date.now() / 1000) - secondsAgo;
}

function makeRequest(
  pathname: string,
  opts: {
    token?: string | null;
    role?:  string | null;
    headers?: Record<string, string>;
  } = {},
): NextRequest {
  const url = new URL(`http://localhost${pathname}`);
  const req = new NextRequest(url, { headers: opts.headers });

  if (opts.token) {
    req.cookies.set('app_access_token', opts.token);
  }
  if (opts.role) {
    req.cookies.set('app_user_role', opts.role);
  }
  return req;
}

const VALID_TOKEN = makeJwt({ userId: 'user-1', exp: futureExp() });
const EXPIRED_TOKEN = makeJwt({ userId: 'user-1', exp: pastExp() });
const ADMIN_TOKEN = makeJwt({ userId: 'admin-1', exp: futureExp() });

// ── Public routes — no redirect ───────────────────────────────────

describe('middleware — public routes', () => {
  it('passes through / (homepage)', () => {
    const req = makeRequest('/');
    const res = middleware(req);
    expect(res.status).toBe(200);
    expect(res.headers.get('Location')).toBeNull();
  });

  it('passes through /ads/:id (ad detail)', () => {
    const req = makeRequest('/ads/clr123abc');
    const res = middleware(req);
    expect(res.status).toBe(200);
  });

  it('passes through /search', () => {
    const req = makeRequest('/search?q=laptops');
    const res = middleware(req);
    expect(res.status).toBe(200);
  });

  it('passes through /categories/:slug', () => {
    const req = makeRequest('/categories/electronics');
    const res = middleware(req);
    expect(res.status).toBe(200);
  });

  it('passes through /profile/:id', () => {
    const req = makeRequest('/profile/user-123');
    const res = middleware(req);
    expect(res.status).toBe(200);
  });
});

// ── Auth pages — logged-in redirect ──────────────────────────────

describe('middleware — auth pages, logged-in user redirected', () => {
  it('redirects /login → /dashboard when logged in', () => {
    const req = makeRequest('/login', { token: VALID_TOKEN });
    const res = middleware(req);
    expect(res.status).toBe(307);
    expect(res.headers.get('Location')).toContain('/dashboard');
  });

  it('redirects /register → /dashboard when logged in', () => {
    const req = makeRequest('/register', { token: VALID_TOKEN });
    const res = middleware(req);
    expect(res.status).toBe(307);
    expect(res.headers.get('Location')).toContain('/dashboard');
  });

  it('redirects /forgot-password → /dashboard when logged in', () => {
    const req = makeRequest('/forgot-password', { token: VALID_TOKEN });
    const res = middleware(req);
    expect(res.status).toBe(307);
    expect(res.headers.get('Location')).toContain('/dashboard');
  });

  it('allows /login when NOT logged in', () => {
    const req = makeRequest('/login');
    const res = middleware(req);
    expect(res.status).toBe(200);
  });

  it('allows /login when token is expired', () => {
    const req = makeRequest('/login', { token: EXPIRED_TOKEN });
    const res = middleware(req);
    expect(res.status).toBe(200);
  });
});

// ── Protected routes — unauthenticated redirect ───────────────────

describe('middleware — protected routes, unauthenticated redirect', () => {
  const protectedPaths = [
    '/dashboard',
    '/favorites',
    '/my-ads',
    '/settings/profile',
    '/ads/create',
    '/messages',
    '/ads/clr123/edit',
  ];

  for (const path of protectedPaths) {
    it(`redirects ${path} → /login?from=... when no token`, () => {
      const req = makeRequest(path);
      const res = middleware(req);
      expect(res.status).toBe(307);
      const location = res.headers.get('Location') ?? '';
      expect(location).toContain('/login');
      expect(location).toContain('from=');
    });
  }

  it('encodes the original path in ?from param', () => {
    const req = makeRequest('/my-ads');
    const res = middleware(req);
    const location = res.headers.get('Location') ?? '';
    expect(location).toContain(encodeURIComponent('/my-ads').replace(/%20/g, '+'));
  });

  it('REGRESSION ROUTE-FIX-01: keeps the query string (hub tab) in ?from', () => {
    const req = makeRequest('/my-store?tab=analytics');
    const res = middleware(req);
    const location = res.headers.get('Location') ?? '';
    const from = new URL(location, 'http://localhost').searchParams.get('from');
    expect(from).toBe('/my-store?tab=analytics');
  });

  it('allows /dashboard with valid token', () => {
    const req = makeRequest('/dashboard', { token: VALID_TOKEN });
    const res = middleware(req);
    expect(res.status).toBe(200);
  });

  it('blocks /dashboard with expired token', () => {
    const req = makeRequest('/dashboard', { token: EXPIRED_TOKEN });
    const res = middleware(req);
    expect(res.status).toBe(307);
    expect(res.headers.get('Location')).toContain('/login');
  });

  it('blocks /dashboard with malformed token', () => {
    const req = makeRequest('/dashboard', { token: 'not.a.token' });
    const res = middleware(req);
    expect(res.status).toBe(307);
  });

  it('matches /ads/:id/edit via regex', () => {
    const req = makeRequest('/ads/abc123/edit');
    const res = middleware(req);
    expect(res.status).toBe(307);
    expect(res.headers.get('Location')).toContain('/login');
  });

  it('does NOT match /ads/:id (view page) as protected', () => {
    const req = makeRequest('/ads/abc123');
    const res = middleware(req);
    expect(res.status).toBe(200);
  });
});

// ── Admin routes ──────────────────────────────────────────────────

describe('middleware — admin routes', () => {
  it('blocks /admin with no token → redirects /login', () => {
    const req = makeRequest('/admin');
    const res = middleware(req);
    expect(res.status).toBe(307);
    expect(res.headers.get('Location')).toContain('/login');
  });

  it('allows /admin/users with USER role → 200 (AdminLayoutClient + backend enforce role)', () => {
    const req = makeRequest('/admin/users', { token: VALID_TOKEN, role: 'USER' });
    const res = middleware(req);
    expect(res.status).toBe(200);
  });

  it('allows /admin/dashboard with ADMIN role + valid token', () => {
    const req = makeRequest('/admin/dashboard', { token: ADMIN_TOKEN, role: 'ADMIN' });
    const res = middleware(req);
    expect(res.status).toBe(200);
  });

  it('allows /admin/ads with ADMIN role', () => {
    const req = makeRequest('/admin/ads', { token: ADMIN_TOKEN, role: 'ADMIN' });
    const res = middleware(req);
    expect(res.status).toBe(200);
  });

  it('allows /admin with valid token and no role cookie → 200 (role enforced client-side + backend)', () => {
    const req = makeRequest('/admin', { token: ADMIN_TOKEN });
    const res = middleware(req);
    expect(res.status).toBe(200);
  });

  // Gap #20 (admin permission tiers): middleware no longer gates on role cookie.
  // Any authenticated user can reach /admin/*; AdminLayoutClient + backend enforce the role.
  it('allows /admin with MODERATOR role — 200, client-side gate decides', () => {
    const req = makeRequest('/admin', { token: VALID_TOKEN, role: 'MODERATOR' });
    const res = middleware(req);
    expect(res.status).toBe(200);
  });

  it('allows /admin with SUPER_ADMIN role — 200', () => {
    const req = makeRequest('/admin', { token: VALID_TOKEN, role: 'SUPER_ADMIN' });
    const res = middleware(req);
    expect(res.status).toBe(200);
  });

});

// ── MRT-03: Role cookie is NOT a security boundary in middleware ─────

describe('middleware — MRT-03 role cookie is not a security boundary', () => {
  it('allows any authenticated user to reach /admin (role enforced client-side + backend)', () => {
    const req = makeRequest('/admin', { token: VALID_TOKEN, role: 'USER' });
    const res = middleware(req);
    expect(res.status).toBe(200);
    expect(res.headers.get('Location')).toBeNull();
  });

  it('ignores forged admin-tier role cookie for routing decisions', () => {
    const req = makeRequest('/admin', { token: VALID_TOKEN, role: 'ADMIN' });
    const res = middleware(req);
    expect(res.status).toBe(200);
  });

  it('ignores unknown/injected role cookie values', () => {
    const req = makeRequest('/admin', { token: VALID_TOKEN, role: 'SUPERADMIN' });
    const res = middleware(req);
    expect(res.status).toBe(200);
  });

  it('allows /admin with empty role cookie', () => {
    const req = makeRequest('/admin', { token: VALID_TOKEN, role: '' });
    const res = middleware(req);
    expect(res.status).toBe(200);
  });

  it('allows /admin with no role cookie at all', () => {
    const req = makeRequest('/admin', { token: VALID_TOKEN });
    const res = middleware(req);
    expect(res.status).toBe(200);
  });
});

// ── Public HTML vs. Next.js Flight cache isolation ──────────────────

describe('middleware — RSC responses never receive shared HTML cache policy', () => {
  it('marks public document HTML no-store for ordinary browser navigations', () => {
    // Legacy shared HTML tiers were removed: every rendered document carries
    // a fresh CSP nonce, so public HTML is explicitly no-store.
    const response = middleware(makeRequest('/ads/example-ad'));
    expect(response.headers.get('Cache-Control')).toBe('private, no-store, max-age=0, must-revalidate');
    expect(response.headers.get('CDN-Cache-Control')).toBe('no-store');
  });

  it('marks RSC Flight requests no-store even on public detail routes', () => {
    const response = middleware(makeRequest('/ads/example-ad?_rsc=abc', {
      headers: {
        RSC: '1',
        Accept: 'text/x-component',
        'Next-Router-State-Tree': 'state-a',
      },
    }));
    expect(response.headers.get('Cache-Control')).toBe('private, no-store, max-age=0, must-revalidate');
    expect(response.headers.get('CDN-Cache-Control')).toBe('no-store');
    expect(response.headers.get('Cloudflare-CDN-Cache-Control')).toBe('no-store');
    expect(response.headers.get('Cache-Control')).not.toContain('s-maxage');
  });

  it('also detects RSC by transport headers when the query token is absent', () => {
    const response = middleware(makeRequest('/products/example-product', {
      headers: { 'Next-Router-Prefetch': '1' },
    }));
    expect(response.headers.get('Cache-Control')).toContain('no-store');
    expect(response.headers.get('Cache-Control')).not.toContain('s-maxage');
  });
});

// ── Protected HTML routes never inherit broad public cache tiers ─────────────

describe('middleware — protected HTML routes stay out of shared caches', () => {
  const protectedPaths = [
    '/ads/create',
    '/ads/example-ad/edit',
    '/requests/new',
    '/requests/me',
    '/requests/offers',
    '/stories',
    '/following',
    '/admin/ads',
  ];

  for (const pathname of protectedPaths) {
    it(`does not assign public/shared Cache-Control to ${pathname}`, () => {
      const response = middleware(makeRequest(pathname, { token: VALID_TOKEN }));
      expect(response.status).toBe(200);
      const cacheControl = response.headers.get('Cache-Control') ?? '';
      expect(cacheControl).not.toContain('public');
      expect(cacheControl).not.toContain('s-maxage');
    });
  }

  it('keeps a public ad detail out of shared caches (no-store HTML)', () => {
    const response = middleware(makeRequest('/ads/example-ad'));
    expect(response.headers.get('Cache-Control')).toBe('private, no-store, max-age=0, must-revalidate');
    expect(response.headers.get('Cache-Control')).not.toContain('s-maxage');
  });

  it('keeps a public request detail out of shared caches (no-store HTML)', () => {
    const response = middleware(makeRequest('/requests/example-request'));
    expect(response.headers.get('Cache-Control')).toBe('private, no-store, max-age=0, must-revalidate');
    expect(response.headers.get('Cache-Control')).not.toContain('s-maxage');
  });
});

// ── Request ID header ─────────────────────────────────────────────

describe('middleware — X-Request-Id header', () => {
  it('sets X-Request-Id on pass-through responses', () => {
    const req = makeRequest('/');
    const res = middleware(req);
    const id = res.headers.get('X-Request-Id');
    expect(id).toBeTruthy();
    expect(id).toMatch(/^[0-9a-f-]{36}$/); // UUID format
  });

  it('each request gets a unique Request-Id', () => {
    const a = middleware(makeRequest('/')).headers.get('X-Request-Id');
    const b = middleware(makeRequest('/')).headers.get('X-Request-Id');
    expect(a).not.toBe(b);
  });
});

// ── decodeToken edge cases ────────────────────────────────────────

describe('middleware — token edge cases (decodeToken)', () => {
  it('handles token with no parts (empty string → blocks protected route)', () => {
    const req = makeRequest('/dashboard', { token: '' });
    const res = middleware(req);
    expect(res.status).toBe(307);
  });

  it('handles token with only one part (malformed)', () => {
    const req = makeRequest('/dashboard', { token: 'onlyonepart' });
    const res = middleware(req);
    expect(res.status).toBe(307);
  });

  it('handles token whose payload is not valid JSON', () => {
    const badPayload = btoa('not json!!!').replace(/=/g, '');
    const req = makeRequest('/dashboard', { token: `header.${badPayload}.sig` });
    const res = middleware(req);
    expect(res.status).toBe(307);
  });

  it('10-second clock-skew buffer: token expiring in 5s is treated as expired', () => {
    // exp is 5s in the future, but buffer is 10s → treated as expired
    const token = makeJwt({ userId: 'u', exp: Math.floor(Date.now() / 1000) + 5 });
    const req = makeRequest('/dashboard', { token });
    const res = middleware(req);
    expect(res.status).toBe(307);
  });

  it('token expiring in 20s is treated as valid (beyond 10s buffer)', () => {
    const token = makeJwt({ userId: 'u', exp: Math.floor(Date.now() / 1000) + 20 });
    const req = makeRequest('/dashboard', { token });
    const res = middleware(req);
    expect(res.status).toBe(200);
  });
});

// ── Session hint mirror (AUTH-ANON-REFRESH-01) ─────────────────────
// The backend's app_has_session cookie is httpOnly; the middleware mirrors it into the
// JS-readable app_session_hint cookie so client code can tell "anonymous" from "maybe logged in".

describe('middleware — app_session_hint mirror', () => {
  function requestWithCookies(pathname: string, cookies: Record<string, string>): NextRequest {
    const req = new NextRequest(new URL(`http://localhost${pathname}`));
    for (const [k, v] of Object.entries(cookies)) req.cookies.set(k, v);
    return req;
  }

  it('sets the readable mirror when the httpOnly hint is present', () => {
    const res = middleware(requestWithCookies('/', { app_has_session: '1' }));
    const mirror = res.cookies.get('app_session_hint');
    expect(mirror?.value).toBe('1');
    expect(mirror?.path).toBe('/');
  });

  it('does not touch cookies for an anonymous visitor', () => {
    const res = middleware(requestWithCookies('/', {}));
    expect(res.cookies.get('app_session_hint')).toBeUndefined();
  });

  it('does not re-send the mirror when it is already present', () => {
    const res = middleware(requestWithCookies('/', { app_has_session: '1', app_session_hint: '1' }));
    expect(res.cookies.get('app_session_hint')).toBeUndefined();
  });

  it('clears a stale mirror once the backend hint is gone (logout)', () => {
    const res = middleware(requestWithCookies('/', { app_session_hint: '1' }));
    const mirror = res.cookies.get('app_session_hint');
    expect(mirror?.value).toBe('');
    expect(mirror?.maxAge).toBe(0);
  });
});

describe('middleware: malformed percent-encoding', () => {
  it('answers 400 instead of letting dynamic routes 500', () => {
    const req = new NextRequest(new URL('http://localhost/categories/%E0%A4%A'));
    const res = middleware(req);
    expect(res.status).toBe(400);
  });

  it('still passes a valid encoded Arabic slug', () => {
    const req = new NextRequest(new URL(`http://localhost/categories/${encodeURIComponent('إلكترونيات')}`));
    const res = middleware(req);
    expect(res.status).toBe(200);
  });
});
