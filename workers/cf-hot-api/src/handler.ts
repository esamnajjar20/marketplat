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
  /** Run work after the response is sent (ctx.waitUntil). Optional so tests can omit it. */
  afterResponse?(work: Promise<unknown>): void;
}

const API_PREFIX = '/api/v1';
// Mirrors the "reference" HTTP cache policy in shared/cache-policy.json (300s / swr 600s).
const REFERENCE_CACHE_CONTROL = 'public, max-age=300, stale-while-revalidate=600';
// Mirrors the "publicLive" policy (30s / swr 120s) the gateway sends for ad detail. No s-maxage: this Worker
// reads live data and is not part of the gateway's tag-purge cache.
const AD_DETAIL_CACHE_CONTROL = 'public, max-age=30, stale-while-revalidate=120';
const VARY = 'Authorization, Cookie, Accept-Encoding';

const AUTH_COOKIE_RE = /(?:^|;\s*)(?:refreshToken|app_has_session|app_access_token)=/;

export type RouteId = 'categories' | 'categoryBySlug' | 'adDetail';

export function matchRoute(method: string, pathname: string): { id: RouteId; slug?: string; adId?: string } | null {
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
  const ad = /^\/api\/v1\/ads\/([A-Za-z0-9_-]{1,64})$/.exec(path);
  // 'me' and 'search' are static routes registered before /:id in Express.
  if (ad && ad[1] !== 'me' && ad[1] !== 'search') return { id: 'adDetail', adId: ad[1] };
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

function json(body: unknown, origin: string | null, env: HotEnv, cacheControl = REFERENCE_CACHE_CONTROL): Response {
  const headers = new Headers({
    'content-type': 'application/json; charset=utf-8',
    'cache-control': cacheControl,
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

/** Prisma serializes Decimal via decimal.js toString: no trailing zeros ("100.00" -> "100"). */
export function normalizeDecimal(v: unknown): unknown {
  if (typeof v !== 'string' || !v.includes('.')) return v;
  return v.replace(/0+$/, '').replace(/\.$/, '');
}

const AD_DETAIL_SQL = `
SELECT a.id, a.title, a.description, a.price, a.images, a.city, a.latitude, a.longitude, a.condition,
  a."isNegotiable", a.status, a."expiresAt", a."expirationNotifiedAt", a.views, a."viewsAtLastReport",
  a."isFeatured", a."isPinned", a."pinnedByAdmin", a."riskScore", a."flaggedForReview",
  a."createdAt", a."updatedAt", a."userId", a."categoryId", a."sellerProfileId", a."storeId", a."offlineOperationId",
  u.id AS u_id, u.name AS u_name, u.city AS u_city, u."avatarUrl" AS u_avatar, u."isActive" AS u_active,
  c.id AS c_id, c.name AS c_name, c."nameAr" AS c_name_ar,
  sp.id AS sp_id, sp.verified AS sp_verified, sp."averageRating" AS sp_rating, sp."totalRatings" AS sp_total,
  sp.suspended AS sp_suspended, o."isActive" AS sp_owner_active,
  s.id AS s_id, s.name AS s_name, s.slug AS s_slug, s."logoUrl" AS s_logo, s.status AS s_status
FROM ads a
JOIN users u ON u.id = a."userId"
LEFT JOIN categories c ON c.id = a."categoryId"
LEFT JOIN seller_profiles sp ON sp.id = a."sellerProfileId"
LEFT JOIN users o ON o.id = sp."userId"
LEFT JOIN store_details s ON s.id = a."storeId"
WHERE a.id = $1
LIMIT 1`;

const AD_SCALARS = ['id','title','description','price','images','city','latitude','longitude','condition','isNegotiable','status','expiresAt','expirationNotifiedAt','views','viewsAtLastReport','isFeatured','isPinned','pinnedByAdmin','riskScore','flaggedForReview','createdAt','updatedAt','userId','categoryId','sellerProfileId','storeId','offlineOperationId'] as const;

/**
 * Mirrors adsService.getAdById + adsRepository.findPublicDetailById. Returns null for every
 * case where Express would answer with an error (missing, DELETED, blocked owner/seller,
 * inactive store) so the caller forwards and Express produces the canonical error body.
 */
export async function findPublicAd(db: Queryable, id: string): Promise<Record<string, unknown> | null> {
  const r = await db.query(AD_DETAIL_SQL, [id]);
  const row = r.rows[0];
  if (!row) return null;
  if (row.status === 'DELETED') return null;
  if (row.sp_id && (row.sp_suspended || !row.sp_owner_active)) return null;
  if (!row.u_active) return null;
  if (row.storeId && (!row.s_id || row.s_status !== 'ACTIVE')) return null;
  const ad: Record<string, unknown> = {};
  for (const k of AD_SCALARS) ad[k] = row[k];
  ad.price = normalizeDecimal(ad.price);
  ad.latitude = normalizeDecimal(ad.latitude);
  ad.longitude = normalizeDecimal(ad.longitude);
  ad.user = { id: row.u_id, name: row.u_name, city: row.u_city, avatarUrl: row.u_avatar };
  ad.category = row.c_id ? { id: row.c_id, name: row.c_name, nameAr: row.c_name_ar } : null;
  ad.sellerProfile = row.sp_id
    ? { verified: row.sp_verified, averageRating: normalizeDecimal(row.sp_rating), totalRatings: row.sp_total }
    : null;
  ad.store = row.s_id ? { id: row.s_id, name: row.s_name, slug: row.s_slug, logoUrl: row.s_logo, status: row.s_status } : null;
  return ad;
}

export async function handle(request: Request, env: HotEnv, deps: Deps): Promise<Response> {
  const url = new URL(request.url);
  // Calls from the gateway carry this header. The gateway already has the Express fallback, so we
  // never forward them back (that would loop) and never send the view beacon (the gateway does).
  const internal = request.headers.get('x-gateway-internal') === '1';
  const forward = (r: Request): Promise<Response> =>
    internal ? Promise.resolve(new Response(null, { status: 503, headers: { 'x-hot-api-declined': '1', 'cache-control': 'no-store' } })) : deps.forward(r);
  const route = matchRoute(request.method, url.pathname);
  const enabled = enabledRoutes(env);
  if (!route || !enabled.has(route.id) || !isAnonymous(request) || url.search !== '') {
    return forward(request);
  }
  const origin = request.headers.get('origin');
  try {
    if (route.id === 'categories') {
      const data = await deps.withDb(listCategories);
      return json({ success: true, message: 'Categories fetched', data }, origin, env);
    }
    if (route.id === 'adDetail') {
      const ad = await deps.withDb(db => findPublicAd(db, route.adId as string));
      if (!ad) return forward(request);
      // View counting stays in Express (Redis dedup buffer): fire a bodyless POST after responding.
      if (deps.afterResponse && !internal) {
        const beacon = new Request(new URL(`${API_PREFIX}/ads/${route.adId}/view`, url.origin), {
          method: 'POST',
          headers: { 'cf-connecting-ip': request.headers.get('cf-connecting-ip') ?? '' },
        });
        deps.afterResponse(deps.forward(beacon).catch(() => undefined));
      }
      return json({ success: true, message: 'Ad fetched', data: ad }, origin, env, AD_DETAIL_CACHE_CONTROL);
    }
    const found = await deps.withDb(db => findCategoryBySlug(db, route.slug as string));
    if (!found) return forward(request); // let Express produce the canonical 404 body
    return json({ success: true, message: 'Category fetched', data: found }, origin, env);
  } catch {
    return forward(request);
  }
}
