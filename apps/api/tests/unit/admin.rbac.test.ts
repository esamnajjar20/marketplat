/**
 * Item 30 (pending part): prove at the HTTP layer that a USER-role
 * token cannot call ANY admin API endpoint — not just /admin/stats,
 * which is the one route the integration suite already checks with a
 * real 403 (tests/integration/admin.test.ts, needs Postgres + Redis).
 *
 * What this test does that the middleware unit tests
 * (admin.middleware.test.ts) cannot: it mounts the REAL admin routers
 * (adminRouter, userSimulatorRouter, analyticsAdminRouter,
 * auditLogsRouter, fraudRouter) on a real Express app with the real
 * requireAdmin/requireMinRole gates in place, enumerates every route
 * the routers actually register (read from router.stack, so a route
 * added later without a gate is picked up automatically), and asserts
 * each one answers 403 to a USER role before any controller runs.
 *
 * Mocking boundaries:
 * - authenticate is replaced by a header-driven stub: the JWT/session
 *   verification it does in production is covered elsewhere
 *   (auth.middleware.test.ts and the integration suite); what matters
 *   here is the role it stamps on req.user, which is what the admin
 *   gates decide on. The stub takes the role from X-Test-Role and
 *   rejects with 401 when the header is absent, mirroring a request
 *   with no/invalid token.
 * - The rate limiters are pass-through (their own behavior is covered
 *   by rateLimit.middleware.test.ts / adminRateLimit.test.ts).
 * - Every controller is a 200-responding stub. That is the tripwire:
 *   if any admin route ever loses its requireMinRole/requireAdmin
 *   gate, the USER request below returns 200 from the stub instead of
 *   403, and this test fails. The "reaches the controller for ADMIN"
 *   checks prove the tripwire is live.
 */

// --- Controller stubs ---------------------------------------------------
// A Proxy fabricates a stub handler for every exported controller
// method, so this test keeps compiling when controllers grow methods.
const stubController = () =>
  new Proxy(
    {},
    {
      get: (t: Record<string, unknown>, k: string) =>
        (t[k] ??= (_req: unknown, res: { status: (c: number) => { json: (b: unknown) => void } }) =>
          res.status(200).json({ ok: true })),
    }
  );

jest.mock('../../src/modules/platform/admin/admin.controller', () => ({
  adminController: stubController(),
}));
jest.mock('../../src/modules/platform/admin/hyperdriveProbe.controller', () => ({
  hyperdriveProbeController: stubController(),
}));
jest.mock('../../src/modules/identity/sellers/sellers.controller', () => ({
  sellersController: stubController(),
}));
jest.mock('../../src/modules/commerce/stores/stores.controller', () => ({
  storesController: stubController(),
}));
jest.mock('../../src/modules/commerce/store-types/store-types.controller', () => ({
  storeTypesController: stubController(),
}));
jest.mock('../../src/modules/commerce/store-types/store-type-fields.controller', () => ({
  storeTypeFieldsController: stubController(),
}));
jest.mock('../../src/modules/platform/user-simulator/user-simulator.controller', () => ({
  userSimulatorController: stubController(),
}));
jest.mock('../../src/modules/platform/analytics/analytics.controller', () => ({
  analyticsController: stubController(),
}));
jest.mock('../../src/modules/trust/audit-logs/audit-logs.controller', () => ({
  auditLogsController: stubController(),
}));
jest.mock('../../src/modules/trust/fraud/fraud.controller', () => ({
  fraudController: stubController(),
}));

// --- authenticate stub: stamps the role the gates decide on ----------
jest.mock('../../src/middlewares/auth.middleware', () => ({
  authenticate: (
    req: {
      headers: Record<string, string | undefined>;
      user?: { userId: string; sessionId: string; role: string };
    },
    _res: unknown,
    next: (err?: unknown) => void
  ) => {
    const role = req.headers['x-test-role'];
    if (!role) {
      const { UnauthorizedError } = jest.requireActual(
        '../../src/shared/errors/UnauthorizedError'
      ) as typeof import('../../src/shared/errors/UnauthorizedError');
      return next(new UnauthorizedError('No token provided'));
    }
    req.user = { userId: 'u-test', sessionId: 's-test', role };
    next();
  },
}));

// --- rate limiters: pass-through (covered by their own unit tests) ---
jest.mock('../../src/middlewares/rateLimit.middleware', () => {
  const pass = (_req: unknown, _res: unknown, next: () => void) => next();
  return new Proxy(
    { __esModule: true },
    { get: (t: Record<string, unknown>, k: string) => (k in t ? t[k] : (t[k] = pass)) }
  );
});

import express, { Router } from 'express';
import request from 'supertest';
import { adminRouter } from '../../src/modules/platform/admin/admin.routes';
import { userSimulatorRouter } from '../../src/modules/platform/user-simulator/user-simulator.routes';
import { analyticsAdminRouter } from '../../src/modules/platform/analytics/analytics.routes';
import { auditLogsRouter } from '../../src/modules/trust/audit-logs/audit-logs.routes';
import { fraudRouter } from '../../src/modules/trust/fraud/fraud.routes';
import { errorMiddleware } from '../../src/middlewares/error.middleware';

// Mounts mirror routes/platform.routes.ts + routes/trust.routes.ts —
// the full /admin/* surface, in the same registration order.
const MOUNTS: Array<[string, Router]> = [
  ['/admin/user-simulator', userSimulatorRouter],
  ['/admin', adminRouter],
  ['/admin/analytics', analyticsAdminRouter],
  ['/admin/audit-logs', auditLogsRouter],
  ['/admin/fraud', fraudRouter],
];

const app = express();
app.use(express.json());
for (const [prefix, router] of MOUNTS) app.use(prefix, router);
app.use(errorMiddleware);

type HttpMethod = 'get' | 'post' | 'patch' | 'put' | 'delete';

interface AdminRoute {
  method: HttpMethod;
  path: string; // concrete path: route params replaced with a dummy id
}

// Read the route table out of each mounted router itself, so a route
// added later is swept automatically instead of silently escaping the
// test. Route params are filled with a dummy id; static segments like
// "bulk" come through as-is, so the registration-order-sensitive bulk
// routes are exercised exactly as Express resolves them.
function enumerateRoutes(): AdminRoute[] {
  const routes: AdminRoute[] = [];
  for (const [prefix, router] of MOUNTS) {
    const stack = (router as unknown as { stack: Array<{ route?: { path: string; methods: Record<string, boolean> } }> }).stack;
    for (const layer of stack) {
      if (!layer.route) continue; // router-level .use() middleware
      const concrete = layer.route.path.replace(/:[^/]+/g, 'x1');
      for (const method of Object.keys(layer.route.methods) as HttpMethod[]) {
        if (method === ('head' as HttpMethod)) continue; // HEAD rides the GET route
        routes.push({ method, path: `${prefix}${concrete === '/' ? '' : concrete}` || prefix });
      }
    }
  }
  return routes;
}

const ADMIN_ROUTES = enumerateRoutes();

describe('Admin API RBAC: a USER-role token cannot call any admin endpoint', () => {
  it('sweeps a non-trivial number of admin routes (sanity on the enumerator)', () => {
    // 52 routes on adminRouter + 13 user-simulator + 1 analytics +
    // 1 audit-logs + 7 fraud at the time of writing. If this number
    // drops to ~0 the enumerator broke and the sweep below is vacuous.
    expect(ADMIN_ROUTES.length).toBeGreaterThanOrEqual(50);
  });

  it.each(ADMIN_ROUTES.map((r) => [r.method.toUpperCase(), r.path, r.method] as const))(
    'USER role gets 403 from %s %s',
    async (_label, path, method) => {
      const res = await request(app)[method](path).set('X-Test-Role', 'USER');
      // 403 — not 404 (a typo'd path slips past the gate untested),
      // not 200 (the controller stub answered: the gate is missing).
      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
    }
  );

  it.each(ADMIN_ROUTES.map((r) => [r.method.toUpperCase(), r.path, r.method] as const))(
    'missing token gets 401 from %s %s',
    async (_label, path, method) => {
      const res = await request(app)[method](path);
      expect(res.status).toBe(401);
      expect(res.body.success).toBe(false);
    }
  );

  // Tripwire check: the stub controllers DO answer when the gate
  // passes, so a 200 above can only mean "gate missing", never
  // "harness can never reach a controller".
  it.each([
    ['get', '/admin/stats'],
    ['get', '/admin/users'],
    ['get', '/admin/user-simulator/status'],
    ['get', '/admin/analytics/summary'],
    ['get', '/admin/audit-logs'],
    ['get', '/admin/fraud/ads'],
  ] as Array<[HttpMethod, string]>)(
    'ADMIN role reaches the controller on %s %s (proves the USER 403s come from the gate)',
    async (method, path) => {
      const res = await request(app)[method](path).set('X-Test-Role', 'ADMIN');
      expect(res.status).toBe(200);
    }
  );

  // Gap #20 nuance: MODERATOR passes the moderation surface but must
  // be refused by the ADMIN-tier routes a plain USER is refused by.
  it.each([
    ['get', '/admin/users'],
    ['patch', '/admin/users/x1/role'],
    ['get', '/admin/stats'],
    ['post', '/admin/notifications/broadcast'],
    ['get', '/admin/user-simulator/status'],
    ['get', '/admin/analytics/summary'],
    ['get', '/admin/audit-logs'],
  ] as Array<[HttpMethod, string]>)(
    'MODERATOR role gets 403 from ADMIN-tier %s %s',
    async (method, path) => {
      const res = await request(app)[method](path).set('X-Test-Role', 'MODERATOR');
      expect(res.status).toBe(403);
    }
  );
});
