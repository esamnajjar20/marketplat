/**
 * FIX TEST-V4-09: api/client.ts had zero test coverage despite being
 * the single most bug-history-laden frontend file across this project's
 * audit sessions — a cookie/token desync bug (the 14-min cookie
 * expiring independently of the access token) and a dead
 * AbortController were both real production bugs found and fixed here.
 *
 * Uses MSW (already a declared dependency, with scaffolding in
 * vitest.setup.ts that nothing previously used — see that file's
 * getMswServer() export, added as part of this fix) to intercept real
 * HTTP calls the actual axios instance makes. This is necessary because
 * the interceptor logic is registered as a side effect at module import
 * time and closes over module-level mutable state (isRefreshing,
 * refreshQueue) — there's no exported function to call directly that
 * would exercise the real retry/queue behavior; only sending real
 * requests through the real apiClient does that.
 *
 * IMPORTANT — single static import, no vi.resetModules(): auth.store.ts's
 * useAuthStore has no globalThis-based singleton protection (unlike the
 * backend's prisma.ts client). Resetting modules between tests would
 * cause api/client.ts's *internal* import of useAuthStore to resolve to
 * a different store instance than the one this test file holds a
 * reference to, completely disconnecting setAuthenticatedState() from
 * what the interceptor actually reads. The interceptor's own
 * isRefreshing/refreshQueue state already self-resets via its `finally`
 * block after each complete request cycle, so sequential tests don't
 * need a module reset at all; true concurrency (the "queues a second
 * concurrent 401" test) is exercised within a single test body via
 * Promise.all, not across tests.
 *
 * PROD-FIX-15: refreshToken no longer lives in the auth store or any
 * request body — the backend reads it from an httpOnly cookie the
 * browser sends automatically (apiClient's withCredentials:true).
 * setAuthenticatedState() below only sets an accessToken now.
 * authApi.refresh() takes no token argument. MSW intercepts requests
 * before they hit a real network stack, so it can't actually validate
 * cookie behavior end-to-end — these tests still confirm the
 * interceptor's own logic (attaching Authorization, retry-on-401,
 * queueing, redirect-on-failure) is unchanged by the fix.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { getMswServer } from '../../../vitest.setup';
import { apiClient, refreshSessionShared, resumeSession } from '@/api/client';
import { authApi } from '@/api/auth.api';
import { useAuthStore } from '@/store/auth.store';
import { API_BASE_URL } from '@/lib/constants';
import { deleteCookie } from '@/lib/cookies';
import { clearPendingServerLogout, markPendingServerLogout } from '@/lib/pendingServerLogout';
import { toast } from 'sonner';
import { __resetBackendCircuitForTests } from '@/lib/backendCircuit';

// UX-FIX P0-1: client.ts's 401/refresh-failure branch now shows a toast
// before redirecting — mocked here the same way other test files in
// this codebase mock sonner, so the test suite doesn't depend on
// sonner's real (headless, but unmounted-Toaster) runtime behavior.
vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

const REFRESH_URL = `${API_BASE_URL}/auth/refresh`;
const PROTECTED_URL = `${API_BASE_URL}/users/me`;

function setAuthenticatedState(accessToken: string) {
  useAuthStore.getState().setAuth(
    { id: 'user-1', name: 'Ahmed', email: 'a@example.com', role: 'USER' },
    { accessToken },
  );
}

describe('api/client.ts — request interceptor', () => {
  beforeEach(() => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    useAuthStore.getState().logout();
    console.log('[client.test.ts] beforeEach: calling resumeSession()');
    __resetBackendCircuitForTests();
    resumeSession(); // Reset sessionRevoked flag from client.ts module state
    console.log('[client.test.ts] beforeEach: resumeSession() done');
    const server = getMswServer();
    if (server) {
      console.log('[client.test.ts] beforeEach: resetting MSW handlers');
      server.resetHandlers();
    } else {
      console.warn('[client.test.ts] MSW server not available in beforeEach');
    }
  });

  it('attaches the Authorization header when an access token is present', async () => {
    setAuthenticatedState('valid-access-token');
    let capturedAuthHeader: string | null = null;

    getMswServer()?.use(
      http.get(PROTECTED_URL, ({ request }) => {
        capturedAuthHeader = request.headers.get('authorization');
        return HttpResponse.json({ success: true, data: {} });
      }),
    );

    await apiClient.get('/users/me');

    expect(capturedAuthHeader).toBe('Bearer valid-access-token');
  });

  it('does not reject a mutation before the Service Worker can queue it when navigator reports offline', async () => {
    const originalOnLine = navigator.onLine;
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    let requestReachedTransport = false;
    getMswServer()?.use(
      http.patch(`${API_BASE_URL}/ads/ad-offline`, async ({ request }) => {
        requestReachedTransport = true;
        expect(await request.json()).toEqual({ title: 'edited offline' });
        return HttpResponse.json({ success: true, data: { id: 'ad-offline' } });
      }),
    );

    try {
      await apiClient.patch('/ads/ad-offline', { title: 'edited offline' });
      expect(requestReachedTransport).toBe(true);
    } finally {
      Object.defineProperty(navigator, 'onLine', { configurable: true, value: originalOnLine });
    }
  });

  it('sends no Authorization header when logged out', async () => {
    let capturedAuthHeader: string | null = 'not-checked-yet';

    getMswServer()?.use(
      http.get(PROTECTED_URL, ({ request }) => {
        capturedAuthHeader = request.headers.get('authorization');
        return HttpResponse.json({ success: true, data: {} });
      }),
    );

    await apiClient.get('/users/me');

    expect(capturedAuthHeader).toBeNull();
  });

  it('keeps one GET on the wire when a StrictMode caller aborts and remounts', async () => {
    let calls = 0;
    getMswServer()?.use(http.get(`${API_BASE_URL}/products/me`, () => {
      calls += 1;
      return HttpResponse.json({ data: [] });
    }));
    const controller = new AbortController();
    const first = apiClient.get('/products/me', { signal: controller.signal });
    const firstRejection = expect(first).rejects.toMatchObject({ code: 'ERR_CANCELED' });
    controller.abort();
    const second = apiClient.get('/products/me', { signal: new AbortController().signal });
    await firstRejection;
    await expect(second).resolves.toMatchObject({ status: 200 });
    expect(calls).toBe(1);
  });

  it('keeps default safe-read timeout above the API Gateway deadline', async () => {
    let capturedTimeout: number | undefined;
    await apiClient.get('/users/me', {
      adapter: (async (config: any) => {
        capturedTimeout = config.timeout;
        return {
          data: { success: true, data: {} },
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
        };
      }) as never,
    });
    expect(capturedTimeout).toBeGreaterThanOrEqual(32_000);
  });

  it('preserves explicit per-call timeouts for safe reads', async () => {
    let capturedTimeout: number | undefined;
    await apiClient.get('/users/me', {
      timeout: 2_000,
      adapter: (async (config: any) => {
        capturedTimeout = config.timeout;
        return {
          data: { success: true, data: {} },
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
        };
      }) as never,
    });
    expect(capturedTimeout).toBe(2_000);
  });

  it('rejects a late response after the active account changes', async () => {
    setAuthenticatedState('user-1-token');
    let releaseResponse: (() => void) | undefined;
    getMswServer()?.use(
      http.get(PROTECTED_URL, async () => {
        await new Promise<void>((resolve) => { releaseResponse = resolve; });
        return HttpResponse.json({ success: true, data: { id: 'user-1' } });
      }),
    );

    const pending = apiClient.get('/users/me');
    // Wait until MSW has received the request before switching accounts.
    for (let attempt = 0; attempt < 20 && !releaseResponse; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(releaseResponse).toBeDefined();
    useAuthStore.getState().setAuth(
      { id: 'user-2', name: 'Sara', email: 'b@example.com', role: 'USER' },
      { accessToken: 'user-2-token' },
    );
    releaseResponse?.();

    await expect(pending).rejects.toMatchObject({ code: 'ERR_CANCELED' });
  });

  // FIX BUG-IMG-CONTENTTYPE-01: apiClient's instance-level default
  // ('Content-Type: application/json', set at axios.create() above)
  // was silently surviving FormData uploads, so the browser never got
  // to set the real 'multipart/form-data; boundary=...' header — the
  // exact bug behind "IMAGE_REQUIRED even though a file was attached"
  // (backend's multer sees zero parsed files, not a parse error).
  it('removes the JSON Content-Type header from FormData before transport', async () => {
    let capturedContentType: string | null | undefined = 'not-checked-yet';

    const form = new FormData();
    form.append('title', 'test');
    form.append('images', new File(['x'], 'photo.jpg', { type: 'image/jpeg' }));

    // Keep this test at the interceptor boundary. jsdom's XHR + MSW
    // multipart transport can hang independently of Axios header handling;
    // the custom adapter observes the post-interceptor request config while
    // leaving the browser responsible for generating the boundary in real use.
    await apiClient.post('/ads', form, {
      adapter: (async (config: any) => {
        capturedContentType = typeof config.headers?.get === 'function'
          ? (config.headers as unknown as { get: (k: string) => string | null }).get('Content-Type')
          : (config.headers as unknown as Record<string, string>)?.['Content-Type'];
        return { data: { success: true, data: {} }, status: 201, statusText: 'Created', headers: {}, config };
      }) as never,
    });

    expect(capturedContentType).not.toBe('application/json');
    expect(capturedContentType ?? null).toBeNull();
  });

  it('still sends Content-Type: application/json for a plain JSON body', async () => {
    let capturedContentType: string | null | undefined = 'not-checked-yet';

    getMswServer()?.use(
      http.patch(`${API_BASE_URL}/ads/ad-1`, ({ request }) => {
        capturedContentType = request.headers.get('content-type');
        return HttpResponse.json({ success: true, data: {} });
      }),
    );

    await apiClient.patch('/ads/ad-1', { title: 'updated' });

    expect(capturedContentType).toBe('application/json');
  });
});

describe('api/client.ts — silent refresh on 401', () => {
  let originalLocation: Location;

  beforeEach(() => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    useAuthStore.getState().logout();
    __resetBackendCircuitForTests();
    resumeSession(); // Reset sessionRevoked flag set by logout()->clearSensitiveLocalData()
    // Reset MSW handlers to prevent leakage from previous tests
    const server = getMswServer();
    if (server) {
      console.log('[client.test.ts:silent-refresh] beforeEach: resetting MSW handlers');
      server.resetHandlers();
    } else {
      console.warn('[client.test.ts:silent-refresh] MSW server not available in beforeEach');
    }
    // BUGFIX (found during a post-implementation code audit): without
    // this, a cookie set by the 'REGRESSION (cookie desync)' test
    // below could leak into a later test run and mask a real failure
    // in client.ts's setCookie() call — the assertion further down
    // (`expect(document.cookie).toContain(...)`) would pass even if
    // that call were broken, simply because a stale cookie with the
    // same literal value happened to still be present from a prior
    // test. `document.cookie = ''` (used elsewhere in this codebase)
    // does NOT clear existing cookies in jsdom or real browsers —
    // it's a no-op, since an empty string isn't a valid
    // "name=value" cookie description; deleteCookie() is the correct
    // way to actually remove one.
    deleteCookie('app_access_token');
    originalLocation = window.location;
    const mockUrl = new URL('http://localhost:3000/dashboard');
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: {
        ...mockUrl,
        href: mockUrl.href,
        origin: mockUrl.origin,
        protocol: mockUrl.protocol,
        host: mockUrl.host,
        hostname: mockUrl.hostname,
        port: mockUrl.port,
        pathname: mockUrl.pathname,
        search: mockUrl.search,
        hash: mockUrl.hash,
        assign: vi.fn(),
        replace: vi.fn(),
        reload: vi.fn(),
      },
    });
  });

  afterEach(() => {
    Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
  });

  it('on a 401, silently refreshes and retries the original request with the new token', async () => {
    setAuthenticatedState('expired-access-token');
    let protectedCallCount = 0;
    let lastAuthHeaderSeen: string | null = null;

    getMswServer()?.use(
      http.post(REFRESH_URL, () =>
        HttpResponse.json({
          success: true,
          data: { tokens: { accessToken: 'new-access-token' }, csrfToken: 'csrf-abc' },
        }),
      ),
      http.get(PROTECTED_URL, ({ request }) => {
        protectedCallCount += 1;
        lastAuthHeaderSeen = request.headers.get('authorization');
        if (protectedCallCount === 1) {
          return HttpResponse.json({ success: false, message: 'Unauthorized' }, { status: 401 });
        }
        return HttpResponse.json({ success: true, data: { ok: true } });
      }),
    );

    const response = await apiClient.get('/users/me');

    expect(protectedCallCount).toBe(2);
    expect(lastAuthHeaderSeen).toBe('Bearer new-access-token');
    expect(response.data.data.ok).toBe(true);
  });

  it('FIX CSRF-403-REFRESH-01: a 403 "Invalid or missing CSRF token" triggers refresh and a retry carrying the fresh X-CSRF-Token', async () => {
    setAuthenticatedState('some-access-token');
    let callCount = 0;
    let csrfHeaderOnRetry: string | null = null;

    getMswServer()?.use(
      http.post(REFRESH_URL, () =>
        HttpResponse.json({
          success: true,
          data: { tokens: { accessToken: 'new-access-token' }, csrfToken: 'csrf-fresh' },
        }),
      ),
      http.patch(`${API_BASE_URL}/users/me/presence`, ({ request }) => {
        callCount += 1;
        if (callCount === 1) {
          return HttpResponse.json(
            { success: false, message: 'Invalid or missing CSRF token' },
            { status: 403 },
          );
        }
        csrfHeaderOnRetry = request.headers.get('x-csrf-token');
        return HttpResponse.json({ success: true });
      }),
    );

    await apiClient.patch('/users/me/presence');

    expect(callCount).toBe(2);
    expect(csrfHeaderOnRetry).toBe('csrf-fresh');
  });

  it('a 403 that is NOT about CSRF is not retried', async () => {
    setAuthenticatedState('some-access-token');
    let callCount = 0;

    getMswServer()?.use(
      http.get(PROTECTED_URL, () => {
        callCount += 1;
        return HttpResponse.json({ success: false, message: 'Forbidden' }, { status: 403 });
      }),
    );

    await expect(apiClient.get('/users/me')).rejects.toMatchObject({ statusCode: 403 });
    expect(callCount).toBe(1);
  });

  it('updates the in-memory access token in the auth store after a successful refresh', async () => {
    setAuthenticatedState('expired-access-token');

    getMswServer()?.use(
      http.post(REFRESH_URL, () =>
        HttpResponse.json({
          success: true,
          data: { tokens: { accessToken: 'new-access-token' }, csrfToken: 'csrf-abc' },
        }),
      ),
      http.get(PROTECTED_URL, ({ request }) => {
        const auth = request.headers.get('authorization');
        if (auth === 'Bearer expired-access-token') {
          return HttpResponse.json({ success: false }, { status: 401 });
        }
        return HttpResponse.json({ success: true, data: {} });
      }),
    );

    await apiClient.get('/users/me');

    expect(useAuthStore.getState().accessToken).toBe('new-access-token');
  });

  it('REGRESSION (cookie desync): re-syncs the app_access_token cookie after a silent refresh, not just at login', async () => {
    setAuthenticatedState('expired-access-token');

    getMswServer()?.use(
      http.post(REFRESH_URL, () =>
        HttpResponse.json({
          success: true,
          data: { tokens: { accessToken: 'new-access-token' }, csrfToken: 'csrf-abc' },
        }),
      ),
      http.get(PROTECTED_URL, ({ request }) => {
        const auth = request.headers.get('authorization');
        if (auth === 'Bearer expired-access-token') {
          return HttpResponse.json({ success: false }, { status: 401 });
        }
        return HttpResponse.json({ success: true, data: {} });
      }),
    );

    await apiClient.get('/users/me');

    expect(document.cookie).toContain('app_access_token=new-access-token');
  });

  it('queues a second concurrent 401 instead of triggering a second refresh call', async () => {
    setAuthenticatedState('expired-access-token');
    let refreshCallCount = 0;

    getMswServer()?.use(
      http.post(REFRESH_URL, async () => {
        refreshCallCount += 1;
        await new Promise((resolve) => setTimeout(resolve, 30));
        return HttpResponse.json({
          success: true,
          data: { tokens: { accessToken: 'new-access-token' }, csrfToken: 'csrf-abc' },
        });
      }),
      http.get(PROTECTED_URL, ({ request }) => {
        const auth = request.headers.get('authorization');
        if (auth === 'Bearer expired-access-token') {
          return HttpResponse.json({ success: false }, { status: 401 });
        }
        return HttpResponse.json({ success: true, data: {} });
      }),
    );

    const [first, second] = await Promise.all([
      apiClient.get('/users/me'),
      apiClient.get('/users/me'),
    ]);

    expect(refreshCallCount).toBe(1);
    expect(first.data.data).toEqual({});
    expect(second.data.data).toEqual({});
  });

  it('does not attempt to refresh when the 401 comes from the refresh endpoint itself', async () => {
    setAuthenticatedState('expired-access-token');
    let refreshCallCount = 0;

    getMswServer()?.use(
      http.post(REFRESH_URL, () => {
        refreshCallCount += 1;
        return HttpResponse.json({ success: false, message: 'Invalid refresh token' }, { status: 401 });
      }),
    );

    // PROD-FIX-15: refresh() no longer takes a token argument — the
    // (invalid, or entirely absent) refreshToken cookie is what the
    // backend actually rejects; there's nothing left for the frontend
    // to pass explicitly.
    await expect(authApi.refresh()).rejects.toBeDefined();
    expect(refreshCallCount).toBe(1);
  });

  it('BUG-FIX: does not attempt a silent refresh (or redirect) when a 401 comes from /auth/login itself', async () => {
    // Deliberately logged out — this is the actual real-world shape of
    // the bug: a visitor on the login page with no session at all,
    // typing a wrong password. Before this fix, the 401 from
    // /auth/login was indistinguishable here from a real expired-
    // session 401, so it fell into the same silent-refresh branch (a
    // doomed refresh with no session to refresh), which then failed
    // and hard-redirected the user back to /login — wiping the form
    // and looking exactly like the page refreshing on every wrong
    // password.
    let refreshCallCount = 0;

    getMswServer()?.use(
      http.post(`${API_BASE_URL}/auth/login`, () =>
        HttpResponse.json(
          { success: false, message: 'Invalid email or password', code: 'INVALID_CREDENTIALS' },
          { status: 401 },
        ),
      ),
      http.post(REFRESH_URL, () => {
        refreshCallCount += 1;
        return HttpResponse.json({ success: true, data: { tokens: { accessToken: 'x' }, csrfToken: 'y' } });
      }),
    );

    await expect(apiClient.post('/auth/login', { email: 'a@example.com', password: 'wrong' }))
      .rejects.toBeDefined();

    expect(refreshCallCount).toBe(0);
    expect(window.location.href).not.toContain('reason=session_expired');
  });

  it('BUG-FIX: does not attempt a silent refresh (or redirect) when a 401 comes from /auth/register itself', async () => {
    let refreshCallCount = 0;

    getMswServer()?.use(
      http.post(`${API_BASE_URL}/auth/register`, () =>
        HttpResponse.json(
          { success: false, message: 'Account is deactivated', code: 'ACCOUNT_DEACTIVATED' },
          { status: 401 },
        ),
      ),
      http.post(REFRESH_URL, () => {
        refreshCallCount += 1;
        return HttpResponse.json({ success: true, data: { tokens: { accessToken: 'x' }, csrfToken: 'y' } });
      }),
    );

    await expect(
      apiClient.post('/auth/register', { email: 'a@example.com', password: 'x', name: 'A' }),
    ).rejects.toBeDefined();

    expect(refreshCallCount).toBe(0);
    expect(window.location.href).not.toContain('reason=session_expired');
  });

  it('on refresh failure, shows a toast and redirects to /login with `from` and `reason` params', async () => {
    vi.mocked(toast.error).mockClear();
    setAuthenticatedState('expired-access-token');

    getMswServer()?.use(
      http.post(REFRESH_URL, () =>
        HttpResponse.json({ success: false, message: 'Invalid refresh token' }, { status: 401 }),
      ),
      http.get(PROTECTED_URL, () =>
        HttpResponse.json({ success: false }, { status: 401 }),
      ),
    );

    await expect(apiClient.get('/users/me')).rejects.toBeDefined();

    expect(useAuthStore.getState().isAuthenticated).toBe(false);

    // UX-FIX P0-1/P0-2: the redirect is no longer immediate — a toast is
    // shown first (asserted in the LoginForm/client unit-level toast
    // coverage), then navigation fires after a short real delay so the
    // toast actually has time to be seen. Wait for that delay (real
    // timers — mixing fake timers with MSW's own internal scheduling is
    // unreliable) rather than asserting synchronously.
    await vi.waitFor(
      () => expect(window.location.href).toBe('/login?from=%2Fdashboard&reason=session_expired'),
      { timeout: 2000, interval: 50 },
    );
    expect(toast.error).toHaveBeenCalledWith('انتهت جلستك، الرجاء تسجيل الدخول مجددًا');
  });

  it('does not retry a request that already failed once (the _retry guard)', async () => {
    setAuthenticatedState('expired-access-token');
    let protectedCallCount = 0;
    let refreshCallCount = 0;
    // Use a unique test-only endpoint to avoid MSW handler leakage from other tests
    const TEST_PROTECTED_URL = `${API_BASE_URL}/test/retry-guard`;

    getMswServer()?.use(
      http.post(REFRESH_URL, () => {
        refreshCallCount += 1;
        console.log(`[TEST] Refresh URL called #${refreshCallCount}`);
        return HttpResponse.json({
          success: true,
          data: { tokens: { accessToken: 'new-access-token' }, csrfToken: 'csrf-abc' },
        });
      }),
      http.get(TEST_PROTECTED_URL, () => {
        protectedCallCount += 1;
        console.log(`[TEST] Protected URL called #${protectedCallCount}`);
        return HttpResponse.json({ success: false }, { status: 401 });
      }),
    );

    await expect(apiClient.get('/test/retry-guard')).rejects.toBeDefined();

    console.log(`[TEST] Final protectedCallCount: ${protectedCallCount}, refreshCallCount: ${refreshCallCount}`);
    expect(protectedCallCount).toBe(2);
    expect(refreshCallCount).toBe(1);
  });

  // FIX AUTH-OFFLINE-01: the refresh call failing because the device is
  // offline (a genuine network error — no HTTP response at all, unlike
  // every other test in this block which mocks a real 401 response
  // body) is NOT the same thing as the backend rejecting the session.
  // Before this fix, ANY refresh failure here — network error included —
  // logged the user out and hard-redirected to /login. That meant a
  // perfectly valid session could get torn down by nothing more than a
  // momentary connectivity blip on the original 401 that kicked off this
  // flow (e.g. a normal access-token expiry that happens to coincide
  // with the wifi dropping for a second). HttpResponse.error() makes
  // MSW simulate exactly that: the request never gets an HTTP response.
  it('REGRESSION (offline false-logout): a network error on /auth/refresh itself does not log out or redirect', async () => {
    setAuthenticatedState('expired-access-token');

    getMswServer()?.use(
      http.post(REFRESH_URL, () => HttpResponse.error()),
      http.get(PROTECTED_URL, () =>
        HttpResponse.json({ success: false }, { status: 401 }),
      ),
    );

    await expect(apiClient.get('/users/me')).rejects.toBeDefined();

    // The original request's own rejection is still surfaced to the
    // caller (the calling mutation/query hook still sees a failure and
    // can show its own message) — what must NOT happen is the session
    // being torn down over it.
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
    expect(useAuthStore.getState().accessToken).toBe('expired-access-token');
    expect(window.location.href).not.toContain('reason=session_expired');
  });

  // FIX WEB-PENDING-LOGOUT-01: while a server-side logout is still owed, the
  // refresh cookie belongs to a session the user ended. The 401 interceptor
  // (like page-load hydration) must not use it to revive that session.
  it('REGRESSION (pending logout): a 401 does NOT trigger /auth/refresh while a server logout is owed', async () => {
    markPendingServerLogout('one', 'sess-A');
    setAuthenticatedState('expired-access-token');

    let refreshCalls = 0;
    getMswServer()?.use(
      http.post(REFRESH_URL, () => {
        refreshCalls += 1;
        return HttpResponse.json(
          { success: true, data: { tokens: { accessToken: 'revived', expiresIn: '15m' }, csrfToken: 'c' } },
          { status: 200 },
        );
      }),
      http.get(PROTECTED_URL, () => HttpResponse.json({ success: false }, { status: 401 })),
    );

    try {
      await expect(apiClient.get('/users/me')).rejects.toBeDefined();
      expect(refreshCalls).toBe(0);
      expect(useAuthStore.getState().accessToken).not.toBe('revived');
    } finally {
      clearPendingServerLogout();
    }
  });

  it('backs off refresh failures even when other endpoints answer, then recovers', async () => {
    setAuthenticatedState('expired-access-token');
    let refreshCalls = 0;
    let now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    getMswServer()?.use(
      http.get(`${API_BASE_URL}/health`, () => HttpResponse.json({ ok: true })),
      http.post(REFRESH_URL, () => {
        refreshCalls += 1;
        return refreshCalls < 3
          ? HttpResponse.json({ success: false }, { status: 503 })
          : HttpResponse.json({ data: { tokens: { accessToken: 'fresh', expiresIn: 900 }, csrfToken: 'csrf' } });
      }),
    );
    try {
      await expect(refreshSessionShared()).rejects.toMatchObject({ statusCode: 503 });
      await apiClient.get('/health');
      now += 2_999;
      await expect(refreshSessionShared()).rejects.toMatchObject({ statusCode: 503 });
      expect(refreshCalls).toBe(1);
      now += 1;
      await expect(refreshSessionShared()).rejects.toMatchObject({ statusCode: 503 });
      now += 5_999;
      await expect(refreshSessionShared()).rejects.toMatchObject({ statusCode: 503 });
      expect(refreshCalls).toBe(2);
      now += 1;
      await refreshSessionShared();
      expect(refreshCalls).toBe(3);
      expect(useAuthStore.getState().accessToken).toBe('fresh');
    } finally {
      clock.mockRestore();
    }
  });

  // FIX AUTH-REFRESH-TRANSIENT-01: only 401/403 from /auth/refresh are a
  // verdict on the session (lib/authRestoreError.ts). A 5xx/429 means the
  // backend could not answer right now (cold start, deploy, Redis blip) —
  // the refresh cookie is still valid, so tearing the session down and
  // wiping local data would turn an infrastructure hiccup into a forced
  // logout. The previous code only exempted statusCode 0 (no response).
  it.each([
    ['503 Service Unavailable', 503],
    ['502 Bad Gateway', 502],
    ['500 Internal Server Error', 500],
    ['429 Too Many Requests', 429],
  ])('REGRESSION (transient refresh failure): %s on /auth/refresh keeps the session', async (_label, status) => {
    vi.mocked(toast.error).mockClear();
    setAuthenticatedState('expired-access-token');

    getMswServer()?.use(
      http.post(REFRESH_URL, () =>
        HttpResponse.json({ success: false, message: 'temporarily unavailable' }, { status }),
      ),
      http.get(PROTECTED_URL, () =>
        HttpResponse.json({ success: false }, { status: 401 }),
      ),
    );

    await expect(apiClient.get('/users/me')).rejects.toBeDefined();

    // Give any (buggy) delayed redirect/toast the chance to fire before
    // asserting that none did.
    await new Promise((r) => setTimeout(r, 900));

    expect(useAuthStore.getState().isAuthenticated).toBe(true);
    expect(useAuthStore.getState().accessToken).toBe('expired-access-token');
    expect(window.location.href).not.toContain('reason=session_expired');
    expect(toast.error).not.toHaveBeenCalledWith('انتهت جلستك، الرجاء تسجيل الدخول مجددًا');
  });

  it('REGRESSION (transient retry failure): a 401 on the first refresh followed by a 503 on the retry keeps the session', async () => {
    vi.mocked(toast.error).mockClear();
    setAuthenticatedState('expired-access-token');

    let refreshCalls = 0;
    getMswServer()?.use(
      http.post(REFRESH_URL, () => {
        refreshCalls += 1;
        return refreshCalls === 1
          ? HttpResponse.json({ success: false, message: 'Invalid refresh token' }, { status: 401 })
          : HttpResponse.json({ success: false, message: 'temporarily unavailable' }, { status: 503 });
      }),
      http.get(PROTECTED_URL, () =>
        HttpResponse.json({ success: false }, { status: 401 }),
      ),
    );

    await expect(apiClient.get('/users/me')).rejects.toBeDefined();
    await new Promise((r) => setTimeout(r, 900));

    expect(refreshCalls).toBe(2);
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
    expect(window.location.href).not.toContain('reason=session_expired');
  });

  it('a 403 from /auth/refresh is still a definitive rejection and ends the session', async () => {
    setAuthenticatedState('expired-access-token');

    getMswServer()?.use(
      http.post(REFRESH_URL, () =>
        HttpResponse.json({ success: false, message: 'Forbidden' }, { status: 403 }),
      ),
      http.get(PROTECTED_URL, () =>
        HttpResponse.json({ success: false }, { status: 401 }),
      ),
    );

    await expect(apiClient.get('/users/me')).rejects.toBeDefined();
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
  });

  // FIX QUEUE-UX-01: sw.js answers an offline-queued mutation with
  // 202 {queued:true, message} instead of a network error, precisely so
  // it doesn't look like a hard failure. Axios treats any 2xx as success
  // by default, so without the interceptor change this resolved exactly
  // like a real created/updated resource — every mutation hook's
  // onSuccess (toast "تم نشر الإعلان بنجاح", redirect to the new
  // resource, cache invalidation) fired for a write that never reached
  // the server. Asserted directly against the real interceptor (MSW,
  // same as every other test in this file) rather than against sw.js
  // itself, since sw.js only runs in a real browser/SW context.
  it('rejects a 202 {queued:true} response instead of resolving it as success', async () => {
    getMswServer()?.use(
      http.post(`${API_BASE_URL}/ads`, () =>
        HttpResponse.json(
          { queued: true, message: 'لا يوجد اتصال بالإنترنت — سيُعاد إرسال الطلب تلقائيًا عند عودة الاتصال.' },
          { status: 202 },
        ),
      ),
    );

    await expect(apiClient.post('/ads', {})).rejects.toMatchObject({
      statusCode: 202,
      code: 'OFFLINE_QUEUED',
      queued: true,
      message: 'لا يوجد اتصال بالإنترنت — سيُعاد إرسال الطلب تلقائيًا عند عودة الاتصال.',
    });
  });

  it('does not reject an ordinary 202 response that is not the offline queue shape', async () => {
    getMswServer()?.use(
      http.post(`${API_BASE_URL}/ads`, () =>
        HttpResponse.json({ success: true, data: { id: 'ad-1' } }, { status: 202 }),
      ),
    );

    await expect(apiClient.post('/ads', {})).resolves.toMatchObject({ status: 202 });
  });
});
