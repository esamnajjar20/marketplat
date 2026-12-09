/**
 * Hot-path read handler. Pure logic with injected dependencies so it is unit-testable
 * without Workers or a database.
 *
 * Design rules:
 *  - Only anonymous GET requests for explicitly enabled routes are served from the DB.
 *  - Anything else (auth headers/cookies, other methods, unknown paths, 404s) is
 *    forwarded unchanged to the Express API so error shapes and cache headers stay identical.
 *  - Any DB failure (including Hyperdrive free-tier daily-query exhaustion) falls back
 *    to Express for that request. The Worker never returns a DB error to the client.
 */

export interface Queryable {
  query(sql: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
}

export interface HotEnv {
  UPSTREAM_ORIGIN: string;
  FRONTEND_ORIGIN?: string;
  HOT_API_ENABLED?: string;
  HOT_API_ROUTES?: string;
}

export interface Deps {
  /** Opens one short-lived client; handler calls close() in finally. */
  withDb<T>(fn: (db: Queryable) => Promise<T>): Promise<T>;
  forward(request: Request): Promise<Response>;
}

const API_PREFIX = '/api/v1';
// Mirrors the "reference" HTTP cache policy in shared/cache-policy.json (300s / swr 600s).
const REFERENCE_CACHE_CONTROL = 'public, max-age=300, stale-while-revalidate=600';
const VARY = 'Authorization, Cookie, Accept-Encoding';

const AUTH_COOKIE_RE = /(?:^|;\s*)(?:refreshToken|app_has_session|app_access_token)=/;

export type RouteId = 'categories' | 'categoryBySlug';

export function matchRoute(method: string, pathname: string): { id: RouteId; slug?: string } | null {
  if (method !== 'GET') return null;
  const path = pathname.replace(/\/+$/, '');
  if (path === `${API_PREFIX}/categories`) return { id: 'categories' };
  const m = /^\/api\/v1\/categories\/slug\/([^/]+)$/.exec(path);
  if (m) {
    try {
      const slug = decodeURIComponent(m[1]);
      if (slug.length > 0 && slug.length <= 200) return { id: 'categoryBySlug', slug };
    } catch {
      return null;
    }
  }
  return null;
}

export function isAnonymous(request: Request): boolean {
  if (request.headers.get('authorization')) return false;
  return !AUTH_COOKIE_RE.test(request.headers.get('cookie') ?? '');
}

export function enabledRoutes(env: HotEnv): Set<string> {
  if (env.HOT_API_ENABLED !== 'true') return new Set();
  return new Set(
    (env.HOT_API_ROUTES ?? '')
      .split(',')
      .map(s => s.trim())
      .filter(Boolean)
  );
}

const CATEGORY_COLS = 'id, name, "nameAr", slug, "parentId", "createdAt"';

function json(body: unknown, origin: string | null, env: HotEnv): Response {
  const headers = new Headers({
    'content-type': 'application/json; charset=utf-8',
    'cache-control': REFERENCE_CACHE_CONTROL,
    vary: VARY,
    'x-hot-api': 'hyperdrive',
  });
  if (origin && env.FRONTEND_ORIGIN && env.FRONTEND_ORIGIN.split(',').map(s => s.trim()).includes(origin)) {
    headers.set('access-control-allow-origin', origin);
    headers.set('access-control-allow-credentials', 'true');
  }
  return new Response(JSON.stringify(body), { status: 200, headers });
}

/** Same rows/order/shape as categoriesRepository.findMany (Prisma: parentId null, children included, name asc). */
export async function listCategories(db: Queryable): Promise<unknown[]> {
  const [parents, children] = await Promise.all([
    db.query(`SELECT ${CATEGORY_COLS} FROM categories WHERE "parentId" IS NULL ORDER BY name ASC`),
    db.query(
      `SELECT ${CATEGORY_COLS} FROM categories WHERE "parentId" IN (SELECT id FROM categories WHERE "parentId" IS NULL)`
    ),
  ]);
  const byParent = new Map<string, Record<string, unknown>[]>();
  for (const c of children.rows) {
    const key = String(c.parentId);
    const list = byParent.get(key) ?? [];
    list.push(c);
    byParent.set(key, list);
  }
  return parents.rows.map(p => ({ ...p, children: byParent.get(String(p.id)) ?? [] }));
}

/** Same as categoriesRepository.findBySlug. Returns null when absent (caller falls back for the 404 shape). */
export async function findCategoryBySlug(db: Queryable, slug: string): Promise<unknown | null> {
  const r = await db.query(`SELECT ${CATEGORY_COLS} FROM categories WHERE slug = $1 LIMIT 1`, [slug]);
  return r.rows[0] ?? null;
}

export async function handle(request: Request, env: HotEnv, deps: Deps): Promise<Response> {
  const url = new URL(request.url);
  const route = matchRoute(request.method, url.pathname);
  const enabled = enabledRoutes(env);
  if (!route || !enabled.has(route.id) || !isAnonymous(request) || url.search !== '') {
    return deps.forward(request);
  }
  const origin = request.headers.get('origin');
  try {
    if (route.id === 'categories') {
      const data = await deps.withDb(listCategories);
      return json({ success: true, message: 'Categories fetched', data }, origin, env);
    }
    const found = await deps.withDb(db => findCategoryBySlug(db, route.slug as string));
    if (!found) return deps.forward(request); // let Express produce the canonical 404 body
    return json({ success: true, message: 'Category fetched', data: found }, origin, env);
  } catch {
    return deps.forward(request);
  }
}
