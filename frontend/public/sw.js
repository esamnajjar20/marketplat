/**
 * Service Worker — سوق غزة PWA
 * - مستندات App Shell: شبكة أولًا ثم HTML موثّق عند الانقطاع؛ RSC: شبكة فقط، وعند فشل Flight يحوّل العميل التنقل إلى مستند HTML محفوظ.
 * - ملفات Next الثابتة ذات المسارات المضمّنة بالهاش: Cache First؛ بقية الأصول الثابتة: Stale-While-Revalidate.
 * - الصور الأصلية: Cache First؛ صور Next المحسّنة: تحديث بعد انتهاء max-age مع stale fallback عند انقطاع الشبكة.
 * - API (GET): شبكة أولًا مع SWR قصير للقوائم العامة؛ البيانات الشخصية في كاش مقسَّم حسب المستخدم.
 * - API (الكتابة): طابور IndexedDB يُعاد إرساله عند عودة الاتصال.
 * - لا كاش لـ /auth و /csrf ولا لصفحات المصادقة.
 * - ارفع CACHE_VERSION عند تغيّر سياسة الكاش، وطابقه مع SW_CACHE_VERSION في lib/cacheVersion.ts.
 * - لا تستدعِ skipWaiting() من install؛ التفعيل برسالة SKIP_WAITING.
 */

try { importScripts('/cache-policy.js', '/cache-contract.js'); } catch (_) {}
const MARKET_STORAGE_POLICY = self.MARKET_CACHE_POLICY?.storage?.serviceWorker ?? {};

// ارفع الرقم عند تغيير سياسة الكاش أو استراتيجيات fetch.
const CACHE_VERSION = 'v98';

const STATIC_CACHE = `market-static-${CACHE_VERSION}`;
const IMAGE_CACHE = `market-images-${CACHE_VERSION}`;
const API_CACHE = `market-api-${CACHE_VERSION}`;

// كاش بيانات المستخدم مقسَّم حسب هويته (يُمسح عند الخروج).
const USER_DATA_CACHE_PREFIX = `market-user-data-${CACHE_VERSION}-`;

const MAX_USER_DATA_ENTRIES = MARKET_STORAGE_POLICY.userDataEntries ?? 600;
const MAX_USER_DATA_BYTES = MARKET_STORAGE_POLICY.userDataBytes ?? 83886080;

// الباك-إند يوقّع userId، و sub مدعوم أيضًا.
function jwtSubject(payload) {
  if (!payload || typeof payload !== 'object') return null;
  if (typeof payload.userId === 'string' && payload.userId) return payload.userId;
  if (typeof payload.sub === 'string' && payload.sub) return payload.sub;
  return null;
}

function userDataCacheName(userId) {
  return `${USER_DATA_CACHE_PREFIX}${encodeURIComponent(userId)}`;
}

function userIdFromAuthorization(request) {
  try {
    const header = request.headers.get('authorization') || '';
    const match = header.match(/^Bearer\s+([^\s]+)$/i);
    if (!match) return null;
    const parts = match[1].split('.');
    if (parts.length !== 3) return null;
    const normalized = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
    const json = atob(padded);
    const payload = JSON.parse(json);
    return jwtSubject(payload);
  } catch {
    return null;
  }
}

function userDataCacheForRequest(request) {
  const userId = userIdFromAuthorization(request);
  return userId ? userDataCacheName(userId) : null;
}

// آخر مستخدم كتب في كاشه (لإعادة التحميل أوفلاين بلا توكن).
const SW_META_CACHE = 'market-sw-meta';
const LAST_USER_KEY = '/__sw-last-user';
let lastUserIdMemo = null;

function lastUserKeyUrl() {
  return new URL(LAST_USER_KEY, self.location.origin).href;
}

async function rememberLastUserId(userId) {
  if (!userId || userId === lastUserIdMemo) return;
  lastUserIdMemo = userId;
  try {
    const cache = await caches.open(SW_META_CACHE);
    await cache.put(lastUserKeyUrl(), new Response(userId, { headers: { 'Content-Type': 'text/plain' } }));
  } catch {   }
}

async function readLastUserId() {
  if (lastUserIdMemo) return lastUserIdMemo;
  try {
    const cache = await caches.open(SW_META_CACHE);
    const res = await cache.match(lastUserKeyUrl());
    if (!res) return null;
    const text = (await (typeof res.clone === 'function' ? res.clone() : res).text()).trim();
    if (text) lastUserIdMemo = text;
    return text || null;
  } catch {
    return null;
  }
}

async function forgetLastUserId() {
  lastUserIdMemo = null;
  try { await caches.delete(SW_META_CACHE); } catch {   }
}

const DATA_CACHE_MIGRATION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

// ترحيل بيانات الكاش الحديثة بين الإصدارات قبل حذف القديم.
async function copyCacheEntries(fromName, toName) {
  const from = await caches.open(fromName);
  const to = await caches.open(toName);
  const requests = await from.keys();
  for (const req of requests) {
    try {
      if (await to.match(req, { ignoreVary: true })) continue;
      const res = await from.match(req, { ignoreVary: true });
      if (!res) continue;
      const cachedAt = Number(res.headers && res.headers.get('X-SW-Cached-At')) || 0;
      if (cachedAt && Date.now() - cachedAt > DATA_CACHE_MIGRATION_MAX_AGE_MS) continue;
      await to.put(req, res);
    } catch {   }
  }
}

function planDataCacheMigration(cacheNames) {
  const plan = [];
  for (const name of cacheNames) {
    let m = /^market-api-v(\d+)$/.exec(name);
    if (m) { if (name !== API_CACHE) plan.push({ v: Number(m[1]), from: name, to: API_CACHE }); continue; }
    m = /^market-core-v(\d+)$/.exec(name);
    if (m) { if (name !== CORE_CACHE) plan.push({ v: Number(m[1]), from: name, to: CORE_CACHE }); continue; }
    m = /^market-images-v(\d+)$/.exec(name);
    if (m) { if (name !== IMAGE_CACHE) plan.push({ v: Number(m[1]), from: name, to: IMAGE_CACHE }); continue; }
    m = /^market-user-data-v(\d+)-(.+)$/.exec(name);
    if (m) {
      const to = `${USER_DATA_CACHE_PREFIX}${m[2]}`;
      if (name !== to) plan.push({ v: Number(m[1]), from: name, to });
    }
  }
  return plan.sort((a, b) => b.v - a.v);
}

async function migrateDataCaches(cacheNames) {
  for (const step of planDataCacheMigration(cacheNames)) {
    try { await copyCacheEntries(step.from, step.to); } catch {   }
  }
}

const SHELL_CACHE_MIGRATION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const SHELL_MIGRATION_RECENT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const SHELL_MIGRATION_KEEP_PUBLIC = 40;
const SHELL_MIGRATION_KEEP_PERSONAL = 20;

function extractStaticAssetUrls(html) {
  return [...new Set(Array.from(
    String(html || '').matchAll(/(?:src|href)=["'](\/_next\/static\/[^"']+\.(?:m?js|css|woff|woff2|ttf|eot))(?:\?[^"']*)?["']/g),
  ).map((match) => match[1]).filter((value) => typeof value === 'string' && value.length > 0))];
}

function isSafeShellMigrationEntry(request, response, sourceCacheName) {
  if (!request || !response || !response.ok || response.status === 206) return false;
  let url;
  try { url = new URL(request.url); } catch { return false; }
  if (url.origin !== self.location.origin) return false;
  if (url.pathname.startsWith('/api/') || url.pathname === '/api') return false;
  if (url.pathname.startsWith('/admin') || isAuthPage(url)) return false;
  if (url.pathname.startsWith('/_next/image')) return false;

  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  const isStaticAsset = url.pathname.startsWith('/_next/static/') &&
    (contentType.includes('javascript') || contentType.includes('ecmascript') ||
     contentType.includes('text/css') || contentType.startsWith('font/') ||
     contentType.includes('application/font') || contentType.includes('woff'));
  const isHtml = contentType.includes('text/html');
  const isRscKey = url.searchParams.has('_rsc') || url.searchParams.has('__offline_rsc_shell');
  // Flight responses are router-state-specific and are no longer used as
  // offline page fallbacks. Discard them during migration to reclaim storage;
  // only HTML documents and verified static assets are transferable.
  if (isRscKey || url.pathname.startsWith('/_next/') && !isStaticAsset) return false;

  if (sourceCacheName.startsWith('market-personal-shell-')) {
    if (PROTECTED_AD_EDIT_RE.test(url.pathname) || !isPersonalShellRoute(url)) return false;
    return isHtml;
  }
  if (isProtectedPage(url)) return false;
  if (isStaticAsset) return true;
  if (isHtml) {
    // Don't migrate arbitrary query-specific pages; each query-specific
    // document must be visited again under the current cache generation.
    if (url.search) return false;
    return true;
  }
  return false;
}

function selectShellsToMigrate(shells, now, keepAllWithinMs, keepRecentCount) {
  const keep = [];
  const recent = [];
  for (const shell of shells) {
    if (shell.permanent) {
      keep.push(shell);
      continue;
    }
    if (!shell.cachedAt) continue;
    const age = now - shell.cachedAt;
    if (age < 0) continue;
    if (keepAllWithinMs > 0 && age <= keepAllWithinMs) {
      keep.push(shell);
      continue;
    }
    if (
      age <= SHELL_MIGRATION_RECENT_MAX_AGE_MS &&
      (shell.source === 'visit' || shell.source === 'visit-recovery') &&
      shell.isHtml
    ) recent.push(shell);
  }
  recent.sort((a, b) => b.cachedAt - a.cachedAt);
  return keep.concat(recent.slice(0, keepRecentCount));
}

async function migrateShellCaches(cacheNames) {
  const migrations = [];
  for (const name of cacheNames) {
    let match = /^market-static-v(\d+)$/.exec(name);
    if (match && name !== STATIC_CACHE) {
      migrations.push({ from: name, to: STATIC_CACHE, version: Number(match[1]) });
      continue;
    }
    match = /^market-personal-shell-v(\d+)$/.exec(name);
    if (match && name !== PERSONAL_SHELL_CACHE) {
      migrations.push({ from: name, to: PERSONAL_SHELL_CACHE, version: Number(match[1]) });
    }
  }
  migrations.sort((a, b) => b.version - a.version);

  const now = Date.now();
  const assetCandidates = [];
  const shellCandidates = { static: [], personal: [] };
  const seen = new Set();

  for (const migration of migrations) {
    let from;
    let keys;
    try {
      from = await caches.open(migration.from);
      keys = await from.keys();
    } catch {
      continue;
    }
    const kind = migration.to === PERSONAL_SHELL_CACHE ? 'personal' : 'static';
    for (const request of keys) {
      try {
        const dedupeKey = `${kind}|${request.url}`;
        if (seen.has(dedupeKey)) continue;
        const response = await from.match(request, { ignoreVary: true });
        if (!isSafeShellMigrationEntry(request, response, migration.from)) continue;
        const url = new URL(request.url);
        const cachedAt = Number(response.headers.get('X-SW-Cached-At')) || 0;
        const source = response.headers.get('X-SW-Cache-Source') || '';
        const contentType = (response.headers.get('content-type') || '').toLowerCase();
        seen.add(dedupeKey);
        if (url.pathname.startsWith('/_next/static/')) {
          assetCandidates.push({ from, request, cachedAt });
        } else {
          shellCandidates[kind].push({
            from,
            request,
            cachedAt,
            source,
            isHtml: contentType.includes('text/html'),
            permanent: kind === 'personal'
              ? PERMANENT_PERSONAL_SHELL_PATHS.has(url.pathname)
              : PERMANENT_PUBLIC_SHELL_PATHS.has(url.pathname),
          });
        }
      } catch { /* One stale or unsupported entry must not block the rest. */ }
    }
  }

  const keepShells = [
    ...selectShellsToMigrate(
      shellCandidates.static,
      now,
      SHELL_CACHE_MIGRATION_MAX_AGE_MS,
      SHELL_MIGRATION_KEEP_PUBLIC,
    ).map((shell) => ({ ...shell, kind: 'static' })),
    ...selectShellsToMigrate(
      shellCandidates.personal,
      now,
      0,
      SHELL_MIGRATION_KEEP_PERSONAL,
    ).map((shell) => ({ ...shell, kind: 'personal' })),
  ];

  const neededAssetPaths = new Set();
  for (const shell of keepShells) {
    if (!shell.isHtml) continue;
    try {
      const response = await shell.from.match(shell.request, { ignoreVary: true });
      if (!response) continue;
      for (const assetUrl of extractStaticAssetUrls(await response.clone().text())) {
        neededAssetPaths.add(assetUrl);
      }
    } catch { /* A malformed shell does not block other migrations. */ }
  }

  let staticCache;
  try {
    staticCache = await caches.open(STATIC_CACHE);
  } catch {
    return;
  }

  for (const asset of assetCandidates) {
    try {
      const pathname = new URL(asset.request.url).pathname;
      const age = asset.cachedAt ? now - asset.cachedAt : Infinity;
      const recent = age >= 0 && age <= SHELL_CACHE_MIGRATION_MAX_AGE_MS;
      if (!neededAssetPaths.has(pathname) && !recent) continue;
      if (await staticCache.match(asset.request, { ignoreVary: true })) continue;
      const response = await asset.from.match(asset.request, { ignoreVary: true });
      if (response) await staticCache.put(asset.request, response.clone());
    } catch { /* A single bad asset does not block other migrations. */ }
  }

  for (const shell of keepShells) {
    try {
      const targetCache = shell.kind === 'personal'
        ? await caches.open(PERSONAL_SHELL_CACHE)
        : staticCache;
      if (await targetCache.match(shell.request, { ignoreVary: true })) continue;
      const response = await shell.from.match(shell.request, { ignoreVary: true });
      if (!response) continue;
      if (shell.isHtml && !(await verifyCachedChunks(response, staticCache))) continue;
      await targetCache.put(shell.request, response.clone());
    } catch { /* Keep activation resilient to a single broken entry. */ }
  }

  // Pass 1: migrate eligible hashed assets first. HTML must not be copied
  // before its referenced assets reach the new static cache. Trim afterward.
  await trimCache(STATIC_CACHE, MAX_STATIC_ENTRIES, MAX_STATIC_BYTES);
  await trimCache(PERSONAL_SHELL_CACHE, MAX_PERSONAL_SHELL_ENTRIES);
}

// شكل الصفحات الشخصية — منفصل ويُمسح عند الخروج.
const PERSONAL_SHELL_CACHE = `market-personal-shell-${CACHE_VERSION}`;

// يطابق CORE_CACHE في lib/offlineCoreBundle.ts.
const CORE_CACHE = `market-core-${CACHE_VERSION}`;

// إعلانات محفوظة يدويًا — بلا رقم إصدار عمدًا.
const SAVED_ADS_CACHE = 'market-saved-ads';

const MAX_API_ENTRIES = MARKET_STORAGE_POLICY.apiEntries ?? 200;

const MAX_IMAGE_ENTRIES = MARKET_STORAGE_POLICY.imageEntries ?? 300;

const MAX_STATIC_ENTRIES = MARKET_STORAGE_POLICY.staticEntries ?? 1200;

const MAX_STATIC_BYTES = MARKET_STORAGE_POLICY.staticBytes ?? 104857600;

const MAX_SAVED_ADS_ENTRIES = MARKET_STORAGE_POLICY.savedAdsEntries ?? 1500;

const MAX_PERSONAL_SHELL_ENTRIES = MARKET_STORAGE_POLICY.personalShellEntries ?? 750;

// ⚠️ Must match PERMANENT_*_SHELL_ROUTES in lib/offlineRouteShells.ts
// (enforced by __tests__/unit/lib/permanentShellParity.test.ts).
const PERMANENT_PUBLIC_SHELL_PATHS = new Set([
  '/offline', '/saved-payments', '/about', '/contact', '/privacy', '/terms', '/shared',
]);
const PERMANENT_PERSONAL_SHELL_PATHS = new Set([
  '/ads/create', '/my-store/products/new', '/my-services/new', '/requests/new', '/complete-profile',
  '/account/sales', '/account/customers', '/my-store', '/my-services', '/settings',
]);

function pathnameOfCacheKey(request) {
  try { return new URL(typeof request === 'string' ? request : request.url, self.location.origin).pathname; }
  catch { return ''; }
}

function isPermanentShellKey(request, cacheName) {
  const pathname = pathnameOfCacheKey(request);
  if (cacheName === PERSONAL_SHELL_CACHE) return PERMANENT_PERSONAL_SHELL_PATHS.has(pathname);
  if (cacheName === STATIC_CACHE) return PERMANENT_PUBLIC_SHELL_PATHS.has(pathname);
  return false;
}

async function collectPermanentShellAssets() {
  const assets = new Set();
  const cacheSpecs = [
    [STATIC_CACHE, PERMANENT_PUBLIC_SHELL_PATHS],
    [PERSONAL_SHELL_CACHE, PERMANENT_PERSONAL_SHELL_PATHS],
  ];
  await Promise.all(cacheSpecs.map(async ([cacheName, paths]) => {
    try {
      const cache = await caches.open(cacheName);
      const keys = await cache.keys();
      await Promise.all(keys.map(async (key) => {
        if (!paths.has(pathnameOfCacheKey(key))) return;
        const response = await cache.match(key);
        if (!response || !response.headers.get('content-type')?.toLowerCase().includes('text/html')) return;
        const html = await response.clone().text();
        for (const match of html.matchAll(/(?:src|href)=["'](\/_next\/static\/[^"']+\.(?:js|css|woff|woff2|ttf|eot))(?:[?][^"']*)?["']/g)) {
          if (match[1]) assets.add(new URL(match[1], self.location.origin).href);
        }
      }));
    } catch {   }
  }));
  return assets;
}

const OFFLINE_URL = '/offline';

// صفحة خطأ صغيرة تُبقي الرابط وتعرض زر إعادة المحاولة.
function buildOfflineErrorPage() {
  const html = [
    '<!DOCTYPE html><html lang="ar" dir="rtl"><head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    '<title>\u062a\u0639\u0630\u0651\u0631 \u0627\u0644\u062a\u062d\u0645\u064a\u0644</title>',
    '<style>',
    'html,body{margin:0;font-family:system-ui,-apple-system,Segoe UI,sans-serif;background:#fafaf8;color:#1f1a13;min-height:100%}',
    'body{display:flex;align-items:center;justify-content:center;min-height:100vh;padding:1rem}',
    '.card{max-width:22rem;width:100%;padding:2rem 1.5rem;border:1px solid #e6e2db;border-radius:1rem;background:#fff;box-shadow:0 4px 12px rgba(0,0,0,0.04);text-align:center}',
    'h1{font-size:1.125rem;margin:0 0 .5rem;font-weight:700}',
    'p{color:#6b6358;font-size:.875rem;margin:0 0 1.25rem;line-height:1.6}',
    'button{background:#2d5a3d;color:#fff;border:0;border-radius:.6rem;padding:.75rem 1.25rem;font-size:.875rem;font-weight:600;cursor:pointer;font-family:inherit}',
    'button:active{transform:scale(.97)}',
    '</style></head><body><div class="card">',
    '<h1>\u062a\u0639\u0630\u0651\u0631 \u062a\u062d\u0645\u064a\u0644 \u0627\u0644\u0635\u0641\u062d\u0629</h1>',
    '<p>\u064a\u0628\u062f\u0648 \u0623\u0646 \u0627\u0644\u0627\u062a\u0635\u0627\u0644 \u0636\u0639\u064a\u0641 \u0623\u0648 \u0645\u0646\u0642\u0637\u0639\u060c \u0648\u0627\u0644\u0635\u0641\u062d\u0629 \u0627\u0644\u0645\u0637\u0644\u0648\u0628\u0629 \u0644\u0645 \u062a\u064f\u062d\u0641\u064e\u0638 \u0639\u0644\u0649 \u062c\u0647\u0627\u0632\u0643.</p>',
    '<button onclick="location.reload()">\u0625\u0639\u0627\u062f\u0629 \u0627\u0644\u0645\u062d\u0627\u0648\u0644\u0629</button>',
    '</div></body></html>',
  ].join('');
  return new Response(html, {
    status: 503,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

const READ_BATCH_PATH = '/api/v1/batch';

// يجب أن تطابق lib/offlineQueue.ts.
const QUEUE_DB_NAME = 'market-offline-queue';
const QUEUE_DB_VERSION = 2;
const QUEUE_STORE_NAME = 'requests';

const SYNC_TAG = 'replay-offline-queue';

// مهلات الشبكة الضعيفة: الطلب الحقيقي يكمل بالخلفية بعد المهلة.
const NETWORK_TIMEOUT_MS = 5000

const NAVIGATE_TIMEOUT_MS = 15000

// Exposed to the unit tests through the sw.test.ts harness.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const NAVIGATE_TIMEOUT_CACHED_MS = 8000


const NAVIGATE_MAX_WAIT_MS = 30000

const MAX_QUEUE_RETRIES = 5

const MAX_QUEUE_SERVER_RETRIES = 3

const QUEUE_RETRY_MIN_GAP_MS = 30_000;

let queueRetryMinGapMs = QUEUE_RETRY_MIN_GAP_MS;
let queueConcurrencyHint = 1;

const MAX_QUEUE_BODY_BYTES = 6 * 1024 * 1024;

const MAX_QUEUE_ENTRIES = 500;
const MAX_QUEUE_TOTAL_BYTES = 20 * 1024 * 1024;

// ترويسات لا تُخزَّن ولا تُعاد (بينها Authorization).
const QUEUE_STRIP_HEADERS = new Set([
  'content-length',
  'host',
  'connection',
  'keep-alive',
  'transfer-encoding',
  'te',
  'trailer',
  'upgrade',
  'proxy-connection',
  'accept-encoding',

  'authorization',
]);

function decodeAccessTokenUserId(token) {
  if (typeof token !== 'string' || !token) return null;
  try {
    const part = token.split('.')[1];
    if (!part) return null;
    const normalized = part.replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
    const payload = JSON.parse(atob(padded));
    return jwtSubject(payload);
  } catch {
    return null;
  }
}

function createOfflineOperationId() {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
    }
  } catch {}

  return `offline-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

function sanitizeQueueHeaders(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [key, value] of Object.entries(raw)) {
    if (QUEUE_STRIP_HEADERS.has(String(key).toLowerCase())) continue;
    out[key] = value;
  }
  return out;
}

// سباق بين fetch والمهلة دون إلغاء fetch.
function withNetworkTimeout(fetchPromise, ms) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(Object.assign(new Error('SW network timeout'), { name: 'SwTimeoutError' }));
    }, ms);

    fetchPromise.then(
      (response) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(response);
      },
      (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

async function withNavigationDeadline(fetchPromise, initialTimeoutMs, maxWaitMs = NAVIGATE_MAX_WAIT_MS) {
  try {
    return await withNetworkTimeout(fetchPromise, initialTimeoutMs);
  } catch (err) {
    if (!err || err.name !== 'SwTimeoutError') throw err;
    return withNetworkTimeout(
      fetchPromise,
      Math.max(0, maxWaitMs - initialTimeoutMs),
    );
  }
}

const API_PATH_PREFIX = '/api/v1';

const PROTECTED_AD_EDIT_RE = /^\/ads\/[^/]+\/edit(?:\/.*)?$/;

// صفحات شخصية: لا تُخزَّن في STATIC_CACHE العام. طابِقها مع middleware.ts.
function isProtectedPage(url) {
  if (PROTECTED_AD_EDIT_RE.test(url.pathname)) return true;
  const protectedPrefixes = [
    '/dashboard',
    '/account',
    '/settings',
    '/my-ads',
    '/my-services',
    '/favorites',
    '/messages',

    '/notifications',
    '/ads/create',

    '/my-store',
    '/admin',

    '/service-requests',
    '/my-reports',
    '/complete-profile',

    '/my-requests',
    '/requests/new',
    '/requests/me',
    '/requests/offers',
    '/activity',
    '/saved-searches',
    // FIX PROTECTED-PARITY-01: sync with middleware.ts
    '/following',
    '/stories',
  ];
  return protectedPrefixes.some(
    (prefix) => url.pathname === prefix || url.pathname.startsWith(`${prefix}/`),
  );
}

function isNeverCache(url) {
  // FIX BUILD-ID-NOCACHE-01: /build-id.json?t=<now> is a version probe; it must
  // always hit the network and must never create a new STATIC_CACHE entry per load.
  return url.pathname.includes('/auth/') || url.pathname.includes('/csrf') ||
    url.pathname === '/build-id.json';
}

function isAuthPage(url) {
  const authPaths = ['/login', '/register', '/forgot-password', '/reset-password'];
  return authPaths.some((p) => url.pathname === p || url.pathname.startsWith(`${p}/`));
}

function isApiRequest(url) {
  return url.pathname.includes('/api/');
}

// قوائم عامة تُحفظ في كاش المستخدم حتى مع Authorization.
const PUBLIC_LIST_API_PREFIXES = [
  '/api/v1/ads',
  '/api/v1/products',
  '/api/v1/stores',
  '/api/v1/services',
  '/api/v1/service-listings',
  '/api/v1/categories',
  '/api/v1/product-categories',
  '/api/v1/service-categories',
  '/api/v1/home',
  '/api/v1/home/static',

  '/api/v1/home/feed',
];

function isPublicListApiPath(url) {
  const path = url.pathname;
  return PUBLIC_LIST_API_PREFIXES.some((prefix) => path === prefix);
}

// تفاصيل العناصر العامة تُخزّن في مساحة المستخدم عند وجود Authorization،
// كي تعمل الصفحات التي زارها المستخدم وهو مسجّل دون تسريبها إلى الكاش المشترك.
function isPublicEntityDetailApiPath(url) {
  return /^\/api\/v\d+\/(?:ads|products|stores|sellers|service-listings)\/[^/]+\/?$/.test(url.pathname);
}

function isImageRequest(request, url) {
  if (request.destination === 'image') return true;

  const host = String(url.hostname || '').toLowerCase();
  return host === 'cloudinary.com' || host.endsWith('.cloudinary.com');
}

// الـ API يُستدعى من نفس النطاق؛ يمكن إضافة نطاقات عبر MARKET_CACHE_POLICY.apiOrigins.
const EXTRA_API_ORIGINS = new Set(
  Array.isArray(self.MARKET_CACHE_POLICY?.apiOrigins)
    ? self.MARKET_CACHE_POLICY.apiOrigins.filter((o) => typeof o === 'string')
    : [],
);

function isTrustedApiOrigin(url) {
  return url.origin === self.location.origin || EXTRA_API_ORIGINS.has(url.origin);
}

// Queue records created by the current worker store `url`. Older worker builds
// briefly persisted `_url`; accept it only as a migration fallback so already
// queued operations remain replayable after a service-worker upgrade.
function queuedEntryUrl(entry) {
  if (typeof entry?.url === 'string' && entry.url.trim()) return entry.url.trim();
  if (typeof entry?._url === 'string' && entry._url.trim()) return entry._url.trim();
  return '';
}

// عناصر الطابور تُرسل مع الكوكيز والتوكن: لا تُرسل إلا لـ API الخاص بنا.
function isTrustedQueueUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl));
    return (u.protocol === 'https:' || u.protocol === 'http:') &&
      isTrustedApiOrigin(u) &&
      u.pathname.startsWith(`${API_PATH_PREFIX}/`);
  } catch { return false; }
}

// روابط الإشعارات: نفس النطاق فقط.
function safeSameOriginUrl(raw, fallback = '/') {
  try {
    const parsed = new URL(String(raw ?? ''), self.location.origin);
    if (parsed.origin !== self.location.origin) return fallback;
    return parsed.pathname + parsed.search + parsed.hash;
  } catch { return fallback; }
}

function isReadBatchRequest(url, request) {
  return request.method === 'POST' && url.pathname === READ_BATCH_PATH;
}

function isUnsafeMethod(method) {
  const m = String(method || 'POST').toUpperCase();
  return m !== 'GET' && m !== 'HEAD' && m !== 'OPTIONS';
}

function isRscShellRequest(request) {
  if (!request || !request.headers) return false;
  if (
    request.headers.get('RSC') === '1' ||
    request.headers.has('Next-Router-State-Tree') ||
    request.headers.has('Next-Router-Prefetch') ||
    (request.headers.get('Accept') || '').toLowerCase().includes('text/x-component')
  ) return true;
  try {
    return new URL(request.url, self.location.origin).searchParams.has('_rsc');
  } catch {
    return false;
  }
}

// A Next.js Flight/RSC payload is a patch for a particular Router State Tree,
// not a reusable page shell. Never satisfy an online RSC request from the
// path-only `__offline_rsc_shell` snapshot: it can belong to another tab,
// prefetch, or navigation state and Next may fail to reconcile it (blank page).
// Keep RSC transport network-only. Offline document shells remain available
// through normal `mode: navigate` requests and their verified JS/CSS assets.
function hasRscContentType(response) {
  const contentType = (response && response.headers.get('content-type') || '').toLowerCase();
  return contentType.includes('text/x-component');
}

function _isUsableRscResponse(response) {
  return Boolean(response && response.ok && response.status !== 206 && hasRscContentType(response));
}

async function networkOnlyRscRequest(event, request) {
  try {
    const response = await withNavigationDeadline(fetch(request), NAVIGATE_MAX_WAIT_MS);
    if (!response) return Response.error();
    // Preserve valid Flight error responses (including 404/500), but reject
    // HTML/login/captive-portal bodies and partial responses for every status.
    if (response.status === 206 || !hasRscContentType(response)) {
      console.warn('[SW] rejected non-RSC response for an RSC request');
      return Response.error();
    }
    if (!isSameOriginResponse(response)) return Response.error();
    // Do not infer a real visit from an RSC request: Next may issue it as a
    // prefetch and later consume it without another request. The mounted-page
    // tracker sends CACHE_VISITED_PAGE only after navigation actually commits.
    return response;
  } catch {
    // RSC/Flight is a patch for a particular router state. Even a payload
    // produced without an explicit tree is not a safe replacement for an
    // offline navigation. The client falls back to a document request, where
    // the verified visited HTML shell is served from the correct cache.
    return Response.error();
  }
}

const HUB_PATHS = new Set([
  '/my-store',
  '/my-services',
  '/settings',
  '/activity',
  ]);

// Tracking-only query parameters must not create separate offline copies of the same public page.
const TRACKING_QUERY_KEYS = new Set([
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content',
  'utm_id', 'utm_source_platform', 'utm_creative_format', 'utm_marketing_tactic',
  'gclid', 'dclid', 'gbraid', 'wbraid', 'fbclid', 'msclkid', 'ttclid',
  'twclid', 'igshid', 'mc_cid', 'mc_eid',
]);

function canonicalDocumentUrl(input) {
  const url = input instanceof URL ? new URL(input.href) : new URL(String(input), self.location.origin);
  url.searchParams.delete('_rsc');
  for (const key of [...url.searchParams.keys()]) {
    if (TRACKING_QUERY_KEYS.has(key.toLowerCase())) url.searchParams.delete(key);
  }
  if (HUB_PATHS.has(url.pathname)) url.search = '';
  return url;
}

function hubDocumentKey(request, url) {
  if (
    request.mode === 'navigate' &&
    HUB_PATHS.has(url.pathname) &&
    url.search
  ) {
    return url.origin + url.pathname;
  }
  return request;
}

function rscShellKey(input) {
  let url;
  try {
    url = input instanceof URL ? input : new URL(String(input), self.location.origin);
  } catch {
    return `${String(input).split('?')[0]}?__offline_rsc_shell`;
  }

  const params = new URLSearchParams(url.search);
  params.delete('_rsc');
  params.delete('__offline_rsc_shell');
  if (HUB_PATHS.has(url.pathname)) {
    return `${url.pathname}?__offline_rsc_shell`;
  }
  params.sort();
  const query = params.toString();
  return `${url.pathname}?${query ? `${query}&` : ''}__offline_rsc_shell`;
}

function isPersonalShellRoute(url) {
  const path = url.pathname;

  if (PROTECTED_AD_EDIT_RE.test(path)) return false;
  if (path === '/admin' || path.startsWith('/admin/')) return false;
  if (isAuthPage(url)) return false;

  return isProtectedPage(url);
}

// يكشف captive portal (تحويل لأصل مختلف).
function isSameOriginResponse(response) {
  if (!response) return false;
  if (!response.redirected) return true;
  try {
    return new URL(response.url).origin === self.location.origin;
  } catch {
    return false;
  }
}

async function stripVaryAndClone(response) {
  const headers = new Headers(response.headers);
  headers.delete('Vary');
  // Use arrayBuffer() rather than blob(): passing a Blob to new Response()
  // stringifies it as '[object Blob]' in Node.js's undici implementation,
  // while arrayBuffer() is handled correctly both in browsers and Node.
  // The Content-Type is preserved explicitly via the headers argument, so
  // no type information is lost.
  const body = await response.arrayBuffer();
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function normalizeExistingHtmlCache(cacheName) {
  try {
    const cache = await caches.open(cacheName);
    const requests = await cache.keys();
    for (const request of requests) {
      try {
        let url;
        try { url = new URL(request.url); } catch { continue; }
        if (url.origin !== self.location.origin || url.pathname.startsWith('/_next/') || url.pathname.startsWith('/api/')) continue;
        if (url.searchParams.has('_rsc') || url.searchParams.has('__offline_rsc_shell')) continue;
        if (/\.[a-z0-9]{2,8}$/i.test(url.pathname)) continue;
        const response = await cache.match(request);
        if (!response || !response.headers.get('content-type')?.toLowerCase().includes('text/html')) continue;
        if (!response.headers.has('Vary')) continue;
        await cache.put(request, await stripVaryAndClone(response));
      } catch {

        continue;
      }
    }
  } catch {

  }
}

async function putTimestamped(cache, request, response, cacheSource, options = {}) {
  if (response.type === 'opaque') {
    // Opaque responses have status 0 and an unreadable body. Cache API can
    // store them directly, but Response() cannot reconstruct their type.
    await cache.put(request, response.clone());
    return;
  }
  const headers = new Headers(response.headers);
  headers.set('X-SW-Cached-At', String(Date.now()));
  if (cacheSource) headers.set('X-SW-Cache-Source', cacheSource);
  if (options.stripVary) headers.delete('Vary');
  if (options.headers) {
    for (const [name, value] of Object.entries(options.headers)) headers.set(name, String(value));
  }
  // Cache.put() consumes the stream, avoiding an additional full-body
  // ArrayBuffer allocation for larger chunks and image responses.
  const body = options.body !== undefined ? options.body : response.body;
  const stamped = new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
  await cache.put(request, stamped);
}

function isUsableStaticAssetResponse(assetUrl, response) {
  if (!response || !response.ok || !isSameOriginResponse(response)) return false;
  let pathname = assetUrl;
  try { pathname = new URL(assetUrl, self.location.origin).pathname; } catch {   }
  const contentType = (response.headers.get('content-type') || '').split(';', 1)[0].trim().toLowerCase();
  if (/\.css$/i.test(pathname)) return contentType === 'text/css';
  if (/\.m?js$/i.test(pathname)) return contentType.includes('javascript') || contentType.includes('ecmascript');
  if (/\.woff2?$/i.test(pathname)) return contentType.startsWith('font/') || contentType === 'application/font-woff' || contentType === 'application/x-font-woff';
  if (/\.ttf$/i.test(pathname)) return contentType === 'font/ttf' || contentType === 'application/x-font-ttf';
  if (/\.eot$/i.test(pathname)) return contentType === 'application/vnd.ms-fontobject' || contentType === 'application/octet-stream';
  return false;
}

function isImmutableNextStaticAssetUrl(url) {
  return url.origin === self.location.origin && url.pathname.startsWith('/_next/static/') &&
    /\.(?:m?js|css|woff2?|ttf|eot)$/i.test(url.pathname);
}

// Next.js content-hashed assets are immutable (see public/_headers). Do not
// rewrite their cache entry on every request: one validated write is enough.
async function cacheFirstNextStaticAsset(event, request, url) {
  const cache = await caches.open(STATIC_CACHE);
  const cached = await cache.match(request);
  if (isUsableStaticAssetResponse(url.href, cached)) return cached;
  if (cached) await cache.delete(request).catch(() => {});

  try {
    const response = await fetch(request);
    if (isUsableStaticAssetResponse(url.href, response) &&
        !cacheControlRequiresValidation(response.headers.get('cache-control') || '')) {
      const snapshot = response.clone();
      event.waitUntil((async () => {
        try {
          await putTimestamped(cache, request, snapshot, 'immutable-asset');
          await trimCache(STATIC_CACHE, MAX_STATIC_ENTRIES, MAX_STATIC_BYTES);
        } catch { /* The live asset response must not depend on cache storage. */ }
      })());
    }
    return response;
  } catch {
    return Response.error();
  }
}

// Failed shell writes remain retryable across worker restarts.
const SHELL_PENDING_KEY = '/__sw-pending-shells';
const SHELL_PENDING_MAX_ENTRIES = 30;
const SHELL_PENDING_MAX_ATTEMPTS = 5;
const SHELL_PENDING_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const SHELL_RETRY_BATCH = 5;
const SHELL_RETRY_SYNC_TAG = 'retry-shell-cache';
const SHELL_ASSET_FETCH_TRIES = 2;
const SHELL_ASSET_RETRY_DELAY_MS = 400;

const failedShellCacheKeys = new Set();
const SHELL_FAILURE_MARKER_PATH = '/__sw-shell-save-failure';
let shellPendingChain = Promise.resolve();
let shellRetryRunning = false;

function shellPendingKeyUrl() {
  return new URL(SHELL_PENDING_KEY, self.location.origin).href;
}

function shellKindFor(cacheName) {
  return cacheName === PERSONAL_SHELL_CACHE ? 'personal' : 'static';
}

async function readShellPending() {
  try {
    const cache = await caches.open(SW_META_CACHE);
    const response = await cache.match(shellPendingKeyUrl());
    if (!response) return [];
    const parsed = JSON.parse(await response.clone().text());
    return Array.isArray(parsed)
      ? parsed.filter((entry) =>
          entry &&
          typeof entry.href === 'string' &&
          (entry.kind === 'static' || entry.kind === 'personal') &&
          Number.isFinite(entry.attempts) &&
          Number.isFinite(entry.firstAt),
        )
      : [];
  } catch {
    return [];
  }
}

async function writeShellPending(entries) {
  try {
    const cache = await caches.open(SW_META_CACHE);
    if (!entries.length) {
      await cache.delete(shellPendingKeyUrl());
      return;
    }
    await cache.put(
      shellPendingKeyUrl(),
      new Response(JSON.stringify(entries.slice(-SHELL_PENDING_MAX_ENTRIES)), {
        headers: { 'Content-Type': 'application/json' },
      }),
    );
  } catch {
    // A pending marker is best-effort; it must never block the current response.
  }
}

function updateShellPending(mutate) {
  const run = shellPendingChain
    .then(async () => {
      const now = Date.now();
      const current = (await readShellPending()).filter(
        (entry) => now - entry.firstAt <= SHELL_PENDING_MAX_AGE_MS,
      );
      const next = mutate(current, now);
      if (next) await writeShellPending(next);
      return next || current;
    })
    .catch(() => []);
  shellPendingChain = run;
  return run;
}

function markShellPending(href, kind) {
  return updateShellPending((entries, now) => {
    if (entries.some((entry) => entry.href === href && entry.kind === kind)) return null;
    return entries.concat({ href, kind, attempts: 0, firstAt: now, lastAt: now });
  });
}

async function clearShellPending(href, kind) {
  let existed = false;
  await updateShellPending((entries) => {
    const next = entries.filter((entry) => !(entry.href === href && entry.kind === kind));
    if (next.length === entries.length) return null;
    existed = true;
    return next;
  });
  return existed;
}

async function recordShellFailure(href, kind) {
  let outcome = { attempts: 1, gaveUp: false };
  await updateShellPending((entries, now) => {
    const index = entries.findIndex((entry) => entry.href === href && entry.kind === kind);
    const entry = index >= 0
      ? { ...entries[index] }
      : { href, kind, attempts: 0, firstAt: now, lastAt: now };
    entry.attempts += 1;
    entry.lastAt = now;
    outcome = { attempts: entry.attempts, gaveUp: entry.attempts >= SHELL_PENDING_MAX_ATTEMPTS };
    const rest = entries.filter((_, candidateIndex) => candidateIndex !== index);
    return outcome.gaveUp ? rest : rest.concat(entry);
  });
  return outcome;
}

async function scheduleShellRetrySync() {
  try {
    if (self.registration?.sync) await self.registration.sync.register(SHELL_RETRY_SYNC_TAG);
  } catch {
    // The online event and next activation remain retry opportunities.
  }
}

async function notifyShellResult(docUrl, status) {
  try {
    await notifyClients({ type: 'SHELL_CACHE_RESULT', pathname: docUrl.pathname, status });
  } catch {
    // Client notification is best-effort.
  }
}

async function fetchShellAsset(assetUrl) {
  let lastError;
  for (let attempt = 1; attempt <= SHELL_ASSET_FETCH_TRIES; attempt += 1) {
    try {
      const asset = await withNetworkTimeout(
        fetch(assetUrl, { credentials: 'same-origin' }),
        NETWORK_TIMEOUT_MS,
      );
      if (!isUsableStaticAssetResponse(assetUrl, asset)) {
        const invalid = new Error(`asset-invalid-${asset.status}`);
        invalid.permanent = asset.status === 404 || asset.status === 410;
        throw invalid;
      }
      return asset;
    } catch (error) {
      lastError = error;
      if (error?.permanent) break;
      if (attempt < SHELL_ASSET_FETCH_TRIES) {
        await new Promise((resolve) => setTimeout(resolve, SHELL_ASSET_RETRY_DELAY_MS));
      }
    }
  }
  throw lastError;
}

async function retryPendingShells() {
  if (shellRetryRunning || self.navigator?.onLine === false) return;
  shellRetryRunning = true;
  try {
    const now = Date.now();
    const pending = (await readShellPending())
      .filter((entry) =>
        now - entry.firstAt <= SHELL_PENDING_MAX_AGE_MS &&
        entry.attempts < SHELL_PENDING_MAX_ATTEMPTS,
      )
      .slice(0, SHELL_RETRY_BATCH);
    for (const entry of pending) {
      let target;
      try {
        target = new URL(entry.href);
      } catch {
        await clearShellPending(entry.href, entry.kind);
        continue;
      }
      if (target.origin !== self.location.origin) {
        await clearShellPending(entry.href, entry.kind);
        continue;
      }
      const cacheName = entry.kind === 'personal' ? PERSONAL_SHELL_CACHE : STATIC_CACHE;
      const cache = await caches.open(cacheName);
      await cacheVisitedDocumentShell(target, cache, undefined, cacheName);
    }
  } catch {
    // Retrying is opportunistic; a later sync/online/activation can retry again.
  } finally {
    shellRetryRunning = false;
  }
}

function shellFailureMarkerUrl(statusKey) {
  const marker = new URL(SHELL_FAILURE_MARKER_PATH, self.location.origin);
  marker.searchParams.set('key', statusKey);
  return marker.href;
}

async function hasShellSaveFailure(statusKey) {
  if (failedShellCacheKeys.has(statusKey)) return true;
  try {
    const cache = await caches.open(SW_META_CACHE);
    return Boolean(await cache.match(shellFailureMarkerUrl(statusKey)));
  } catch {
    return false;
  }
}

async function storeShellSaveFailure(statusKey) {
  failedShellCacheKeys.delete(statusKey);
  failedShellCacheKeys.add(statusKey);
  if (failedShellCacheKeys.size > 200) {
    failedShellCacheKeys.delete(failedShellCacheKeys.values().next().value);
  }
  try {
    const cache = await caches.open(SW_META_CACHE);
    const markerUrl = shellFailureMarkerUrl(statusKey);
    await cache.put(markerUrl, new Response('failed', { headers: { 'Content-Type': 'text/plain' } }));
    const markers = (await cache.keys()).filter((request) => {
      try {
        return new URL(request.url).pathname === SHELL_FAILURE_MARKER_PATH;
      } catch {
        return false;
      }
    });
    while (markers.length > 200) {
      await cache.delete(markers.shift());
    }
  } catch {
    // Failure history is diagnostic; never block an otherwise usable shell.
  }
}

async function clearShellSaveFailure(statusKey) {
  failedShellCacheKeys.delete(statusKey);
  try {
    const cache = await caches.open(SW_META_CACHE);
    await cache.delete(shellFailureMarkerUrl(statusKey));
  } catch {
    // The shell itself is already committed; metadata cleanup is best-effort.
  }
}

function hasPrivateOfflineDocumentQuery(url) {
  const privateKeys = new Set([
    'q', 'query', 'search', 'term', 'lat', 'lng', 'latitude', 'longitude',
    'location', 'coordinates', 'providerid', 'userid', 'ownerid', 'sellerid', 'storeownerid',
  ]);
  for (const key of url.searchParams.keys()) {
    if (privateKeys.has(String(key).toLowerCase())) return true;
  }
  return false;
}

// Deduplicate the document fetch when a hard navigation and the mounted-page
// tracker report the same first visit concurrently. This keeps route-commit
// capture from downloading a second copy of HTML/assets for the same page.
const inFlightShellSaves = new Map();
function cacheVisitedDocumentShell(url, htmlCache, documentResponse, htmlCacheName = STATIC_CACHE) {
  let dedupeKey;
  try {
    dedupeKey = `${htmlCacheName}\n${canonicalDocumentUrl(url).href}`;
  } catch {
    return Promise.resolve('failed');
  }
  const existing = inFlightShellSaves.get(dedupeKey);
  if (existing) return existing;
  const pending = cacheVisitedDocumentShellInternal(url, htmlCache, documentResponse, htmlCacheName)
    .finally(() => {
      if (inFlightShellSaves.get(dedupeKey) === pending) inFlightShellSaves.delete(dedupeKey);
    });
  inFlightShellSaves.set(dedupeKey, pending);
  return pending;
}

async function cacheVisitedDocumentShellInternal(url, htmlCache, documentResponse, htmlCacheName = STATIC_CACHE) {
  const kind = shellKindFor(htmlCacheName);
  let docUrl = null;
  let targetUrl = null;
  let statusKey = '';
  let pendingBeforeSave = false;
  const fail = async (error) => {
    if (!docUrl) return 'failed';
    if (error?.permanent) {
      await clearShellPending(docUrl.href, kind);
      if (statusKey) await clearShellSaveFailure(statusKey);
      await notifyShellResult(docUrl, 'failed');
      return 'failed';
    }
    if (statusKey) await storeShellSaveFailure(statusKey);
    const outcome = await recordShellFailure(docUrl.href, kind);
    if (!outcome.gaveUp) await scheduleShellRetrySync();
    await notifyShellResult(docUrl, outcome.gaveUp ? 'failed' : 'pending');
    return 'failed';
  };

  try {
    docUrl = canonicalDocumentUrl(url);
    targetUrl = docUrl;
    // Search phrases and user/location context are intentionally not written
    // into the shared HTML shell cache. Their result data is not persisted either.
    if (htmlCacheName === STATIC_CACHE && hasPrivateOfflineDocumentQuery(docUrl)) return 'skipped';
    statusKey = `${htmlCacheName}\n${docUrl.href}`;

    const response = documentResponse
      ? documentResponse.clone()
      : await withNetworkTimeout(
          fetch(docUrl.href, {
            credentials: 'same-origin',
            headers: { Accept: 'text/html' },
          }),
          NETWORK_TIMEOUT_MS,
        );
    if (
      !response.ok ||
      !isSameOriginResponse(response) ||
      !response.headers.get('content-type')?.toLowerCase().includes('text/html')
    ) {
      if (response.status === 404 || response.status === 410) {
        await clearShellPending(docUrl.href, kind);
        if (statusKey) await clearShellSaveFailure(statusKey);
        return 'failed';
      }
      return fail();
    }

    if (response.redirected) {
      let finalUrl = null;
      try {
        finalUrl = canonicalDocumentUrl(response.url);
      } catch {
        finalUrl = null;
      }
      const rejected = !finalUrl ||
        finalUrl.origin !== self.location.origin ||
        isAuthPage(finalUrl) ||
        finalUrl.pathname.startsWith('/admin') ||
        (kind === 'personal' ? !isPersonalShellRoute(finalUrl) : isProtectedPage(finalUrl));
      if (rejected) {
        await clearShellPending(docUrl.href, kind);
        if (statusKey) await clearShellSaveFailure(statusKey);
        return 'failed';
      }
      targetUrl = finalUrl;
    }

    const html = await response.clone().text();
    const assetUrls = extractStaticAssetUrls(html);
    const cacheKey = HUB_PATHS.has(targetUrl.pathname) && targetUrl.search
      ? targetUrl.pathname
      : targetUrl.href;
    statusKey = `${htmlCacheName}\n${cacheKey}`;
    pendingBeforeSave = (await readShellPending()).some(
      (entry) => entry.href === docUrl.href && entry.kind === kind,
    );
    // بعض صفحات المحتوى العام قد تكون HTML بسيطة بلا chunks محلية.
    // لا تُسقط نسخة الصفحة لمجرد أن قائمة الأصول فارغة؛ احفظ HTML وتحقق
    // من كل أصل تم اكتشافه فقط.
    const staticCache = await caches.open(STATIC_CACHE);
    const missing = [];
    const alreadyCached = [];
    // PERF: match بالتوازي، ولا نعيد كتابة الملفات الموجودة والصالحة.
    const existingAssets = await Promise.all(assetUrls.map((assetUrl) => staticCache.match(assetUrl)));
    for (let i = 0; i < assetUrls.length; i += 1) {
      const assetUrl = assetUrls[i];
      const existing = existingAssets[i];
      if (isUsableStaticAssetResponse(assetUrl, existing)) alreadyCached.push({ assetUrl, asset: existing });
      else {
        if (existing) await staticCache.delete(assetUrl);
        missing.push(assetUrl);
      }
    }
    if (missing.length > 0) await markShellPending(docUrl.href, kind);

    const downloaded = [];
    for (let i = 0; i < missing.length; i += 4) {
      const batch = await Promise.all(missing.slice(i, i + 4).map(async (assetUrl) => {
        const asset = await fetchShellAsset(assetUrl);
        return { assetUrl, asset };
      }));
      downloaded.push(...batch);
    }

    // PERF: الملفات الموجودة (alreadyCached) سليمة ومخزّنة أصلًا؛ إعادة put لها
    // كانت تعيد قراءة وكتابة كل chunk عند كل زيارة. نكتب ما نزلناه الآن فقط.
    for (const item of downloaded) {
      await putTimestamped(staticCache, item.assetUrl, item.asset, 'visit-asset');
    }
    const recovering = pendingBeforeSave || await hasShellSaveFailure(statusKey);
    const hasRenderableBody = /<body[^>]*>[\s\S]*?\S[\s\S]*?<\/body>/i.test(html);
    const serializedAssetManifest = assetUrls.length <= 128 ? JSON.stringify(assetUrls) : null;
    const shellMetadataHeaders = {
      'X-SW-Shell-Body-Valid': hasRenderableBody ? '1' : '0',
      ...(serializedAssetManifest !== null && serializedAssetManifest.length <= 8 * 1024
        ? { 'X-SW-Assets': serializedAssetManifest }
        : {}),
    };
    await putTimestamped(
      htmlCache,
      cacheKey,
      response.clone(),
      recovering ? 'visit-recovery' : 'visit',
      {
        stripVary: true,
        headers: shellMetadataHeaders,
      },
    );

    const committedHtml = await htmlCache.match(cacheKey);
    if (!committedHtml || !committedHtml.headers.get('content-type')?.toLowerCase().includes('text/html')) {
      return fail();
    }
    // PERF: الملفات القديمة تحققنا منها قبل قليل؛ نتحقق فقط مما كُتب الآن (بالتوازي).
    const committedUrls = downloaded.map((item) => item.assetUrl);
    const committedAssets = await Promise.all(committedUrls.map((assetUrl) => staticCache.match(assetUrl)));
    for (let i = 0; i < committedUrls.length; i += 1) {
      const assetUrl = committedUrls[i];
      const committedAsset = committedAssets[i];
      if (!isUsableStaticAssetResponse(assetUrl, committedAsset)) {
        await htmlCache.delete(cacheKey);
        return fail();
      }
    }
    if (recovering) await clearShellSaveFailure(statusKey);
    await clearShellPending(docUrl.href, kind);
    if (recovering) {
      await notifyShellResult(docUrl, 'saved');
    }
    await trimCache(STATIC_CACHE, MAX_STATIC_ENTRIES, MAX_STATIC_BYTES);
    if (htmlCacheName === PERSONAL_SHELL_CACHE) {
      await trimCache(PERSONAL_SHELL_CACHE, MAX_PERSONAL_SHELL_ENTRIES);
    }
    return recovering ? 'recovered' : 'saved';
  } catch (error) {
    return fail(error);
  }
}


// كتابة الكاش بالخلفية دون حجب الرد.
async function staleWhileRevalidate(event, request, cacheKey) {
  // Defense in depth: no call site may persist or replay Flight payloads as page data.
  if (isRscShellRequest(request)) return networkOnlyRscRequest(event, request);
  const cache = await caches.open(STATIC_CACHE);
  const cachedResponse = await cache.match(cacheKey);

  const networkFetch = fetch(request)
    .then((response) => {
      if (response && response.ok && response.status !== 206 && isSameOriginResponse(response)) {

        const snapshot = response.clone();
        event.waitUntil((async () => {
          try {
            await putTimestamped(cache, cacheKey, snapshot);
            await trimCache(STATIC_CACHE, MAX_STATIC_ENTRIES, MAX_STATIC_BYTES);
          } catch {   }
        })());
      }
      return response;
    })
    .catch(() => undefined);

  event.waitUntil(networkFetch);

  if (cachedResponse) return cachedResponse;

  const networkResponse = await networkFetch;
  if (networkResponse) return networkResponse;

  if (request.mode === 'navigate') {
    return buildOfflineErrorPage();
  }

  return Response.error();
}

// لا تُقدَّم صفحة مخزنة إن غابت ملفاتها (يمنع ChunkLoadError).
async function verifyCachedChunks(cachedResponse, cache) {
  try {
    if (!cachedResponse.headers.get('content-type')?.toLowerCase().includes('text/html')) return false;

    let chunkUrls = null;
    const manifest = cachedResponse.headers.get('X-SW-Assets');
    if (manifest !== null && manifest.length <= 24 * 1024) {
      try {
        const parsed = JSON.parse(manifest);
        if (Array.isArray(parsed) && parsed.length <= 128 && parsed.every((assetUrl) => {
          if (typeof assetUrl !== 'string' || assetUrl.length > 2048) return false;
          const parsedUrl = new URL(assetUrl, self.location.origin);
          return parsedUrl.origin === self.location.origin && parsedUrl.pathname.startsWith('/_next/static/');
        })) {
          chunkUrls = parsed;
        }
      } catch {
        // Older/corrupt metadata falls back to the authoritative HTML parser.
      }
    }
    if (chunkUrls === null) {
      // Backward compatibility and bounded fallback for oversized manifests.
      const html = await cachedResponse.clone().text();
      chunkUrls = extractStaticAssetUrls(html);
      // HTML without chunks is valid only if it contains a non-empty body.
      if (chunkUrls.length === 0) return /<body[^>]*>[\s\S]*?\S[\s\S]*?<\/body>/i.test(html);
    } else if (chunkUrls.length === 0) {
      return cachedResponse.headers.get('X-SW-Shell-Body-Valid') === '1';
    }

    // PERF: verify all referenced assets concurrently; new shells avoid reparsing HTML.
    const hits = await Promise.all(chunkUrls.map((url) => cache.match(url)));
    for (let i = 0; i < chunkUrls.length; i += 1) {
      if (!isUsableStaticAssetResponse(chunkUrls[i], hits[i])) return false;
    }
    return true;
  } catch {
    return false;
  }
}

// FIX SW-BARE-FALLBACK-ONLINE-01: `allowBare:false` skips the query-stripped
// (bare pathname) fallback. That fallback is right when offline / after a network
// failure, but serving /search without ?q= while the network is reachable can show
// wrong content or a hydration mismatch.
async function lookupShellWithFallback(cache, request, url, opts) {
  const allowBare = opts && typeof opts.allowBare === 'boolean'
    ? opts.allowBare
    : !hasPrivateOfflineDocumentQuery(url);
  const isRsc = isRscShellRequest(request);
  const exact = await cache.match(request);
  if (exact) return exact;
  if (request.mode !== 'navigate' && !isRsc) return null;
  if (url.search) {
    const canonicalUrl = canonicalDocumentUrl(url);
    if (canonicalUrl.href !== url.href) {
      const canonicalKey = isRsc ? rscShellKey(canonicalUrl) : canonicalUrl.href;
      const canonicalHit = await cache.match(canonicalKey);
      if (canonicalHit) return canonicalHit;
    }
    if (allowBare) {
      const bareKey = isRsc ? rscShellKey(url.origin + url.pathname) : url.origin + url.pathname;
      const bare = await cache.match(bareKey);
      if (bare) return bare;
    }
  }
  const altPath = url.pathname.endsWith('/')
    ? url.pathname.slice(0, -1) || '/'
    : url.pathname + '/';
  const altKey = isRsc ? rscShellKey(url.origin + altPath) : url.origin + altPath;
  return await cache.match(altKey) || null;
}

// Update a cached document without delaying navigation. The network request is
// bounded and the already-validated shell is returned immediately. This avoids
// making users wait for the full 30s network deadline on flaky links.
// PERF: لا نعيد جلب نفس الصفحة وتخزينها عند كل تنقل. نسمح بتحديث واحد لكل
// (كاش + رابط) كل SHELL_REFRESH_MIN_GAP_MS؛ النسخة المحفوظة تُعرض فورًا في كل الأحوال.
const SHELL_REFRESH_MIN_GAP_MS = 10 * 60 * 1000;
const SHELL_REFRESH_MAX_TRACKED = 200;
const lastShellRefreshAt = new Map();
function shellRefreshKey(cacheName, url) {
  return `${cacheName}
${url.origin}${url.pathname}${url.search}`;
}

/** Pure check — records nothing. Call markShellRefreshed() only after a successful put. */
function shouldRefreshShellNow(cacheName, url) {
  const last = lastShellRefreshAt.get(shellRefreshKey(cacheName, url));
  if (!last) return true;
  return Date.now() - last >= SHELL_REFRESH_MIN_GAP_MS;
}

/** Bounded-LRU commit — call ONLY after cache.put succeeded. */
function markShellRefreshed(cacheName, url) {
  const key = shellRefreshKey(cacheName, url);
  // Re-inserting an existing key must not evict a stranger (previous bug).
  if (lastShellRefreshAt.has(key)) {
    lastShellRefreshAt.delete(key);
  } else if (lastShellRefreshAt.size >= SHELL_REFRESH_MAX_TRACKED) {
    const oldest = lastShellRefreshAt.keys().next().value;
    if (oldest !== undefined) lastShellRefreshAt.delete(oldest);
  }
  lastShellRefreshAt.set(key, Date.now());
}

function refreshDocumentShellInBackground(event, request, url, cacheName, maxWaitMs = 10000) {
  if (!shouldRefreshShellNow(cacheName, url)) return;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), maxWaitMs);
  const task = (async () => {
    try {
      const response = await withNavigationDeadline(
        fetch(request, { signal: controller.signal }),
        maxWaitMs,
      );
      const contentType = (response.headers.get('content-type') || '').toLowerCase();
      if (response && response.ok && response.status !== 206 && isSameOriginResponse(response) &&
          request.mode === 'navigate' && contentType.includes('text/html')) {
        const cache = await caches.open(cacheName);
        const result = await cacheVisitedDocumentShell(url, cache, response.clone(), cacheName);
        // Record the refresh only AFTER a successful write — a failed or
        // skipped save must not start the throttle window (otherwise the
        // shell is refetched on every navigation).
        if (result === 'saved' || result === 'recovered') {
          markShellRefreshed(cacheName, url);
        }
      }
    } catch {
      // Stale-but-valid shell remains available; a failed refresh is non-fatal.
    } finally {
      clearTimeout(timer);
    }
  })();
  event.waitUntil(task);
}

// صفحات عامة: الشبكة أولًا عند عدم وجود shell؛ عند وجود shell صالح نعرضه فورًا
// ونجلب النسخة الأحدث في الخلفية بدل انتظار 8–30 ثانية.
async function networkFirstPage(event, request) {
  if (isRscShellRequest(request)) return networkOnlyRscRequest(event, request);
  const url = new URL(request.url);
  const cache = await caches.open(STATIC_CACHE);

  const cachedShell = await lookupShellWithFallback(cache, request, url);
  if (cachedShell && request.mode === 'navigate') {
    const safe = await verifyCachedChunks(cachedShell, cache);
    if (safe) {
      refreshDocumentShellInBackground(event, request, url, STATIC_CACHE);
      return cachedShell;
    }
  }
  const navigateTimeout = NAVIGATE_TIMEOUT_MS;
  const fetchPromise = fetch(request);
  try {
    const response = await withNavigationDeadline(fetchPromise, navigateTimeout);
    if (
      response && response.ok && isSameOriginResponse(response) &&
      request.mode === 'navigate' &&
      (response.headers.get('content-type') || '').toLowerCase().includes('text/html')
    ) {
      // Page-shell storage is HTML-only. RSC/JSON/error bodies are never
      // promoted to document cache entries, even if a server returns 200.
      event.waitUntil(cacheVisitedDocumentShell(url, cache, response.clone(), STATIC_CACHE));
    }
    return response;
  } catch (err) {

    if (err && err.name === 'SwTimeoutError') {
      event.waitUntil(
        withNavigationDeadline(fetchPromise, navigateTimeout)
          .then(async (response) => {
            if (response && response.ok && response.status !== 206 && isSameOriginResponse(response)) {
              const isHtmlVisit = request.mode === 'navigate' &&
                (response.headers.get('content-type') || '').toLowerCase().includes('text/html');
              if (isHtmlVisit) {
                await cacheVisitedDocumentShell(url, cache, response.clone(), STATIC_CACHE);
              }
            }
          })
          .catch(() => {}),
      );
    }

    const cachedResponse = await lookupShellWithFallback(cache, request, url);
    if (cachedResponse) {

      if (!isRscShellRequest(request)) {
        const safe = await verifyCachedChunks(cachedResponse, cache);
        if (!safe) {
          // FIX SW-OFFLINE-FALSE-01: a timeout is not an outage. The cached shell is
          // unusable (missing chunks), so keep waiting for the real response and
          // show /offline only on a real network failure.
          return buildOfflineErrorPage();
        }
      }
      return cachedResponse;
    }

    if (isRscShellRequest(request)) {
      return Response.error();
    }

    if (request.mode === 'navigate') {
      return buildOfflineErrorPage();
    }

    return Response.error();
  }
}

const protectedNavGeneration = new Map();


// Legacy function name retained for compatibility with older call sites.
// Page documents are network-first now; RSC transport requests are network-only.
// This deliberately prevents stale RSC patches or stale HTML from being returned
// before the current deployment has had a chance to respond.
async function _staleWhileRevalidatePage(event, request) {
  if (isRscShellRequest(request)) return networkOnlyRscRequest(event, request);
  return networkFirstPage(event, request);
}

// صفحات محمية: شبكة أولًا؛ كاش PERSONAL_SHELL للمسارات المسموحة فقط.
async function handleProtectedPage(event, request, url) {
  if (isRscShellRequest(request)) return networkOnlyRscRequest(event, request);
  const useShellCache = isPersonalShellRoute(url);
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- literal asserted by offline-cache-truth-audit
  const cacheKey = hubDocumentKey(request, url);

  const myGeneration = (protectedNavGeneration.get(url.pathname) || 0) + 1;
  protectedNavGeneration.set(url.pathname, myGeneration);

  if (protectedNavGeneration.size > 200) {
    const keysToDelete = Array.from(protectedNavGeneration.keys()).slice(0, 100);
    keysToDelete.forEach((k) => protectedNavGeneration.delete(k));
  }

  if (useShellCache && request.mode === 'navigate') {
    const shellCache = await caches.open(PERSONAL_SHELL_CACHE);
    const cachedShell = await lookupShellWithFallback(shellCache, request, url);
    if (cachedShell) {
      const staticCache = await caches.open(STATIC_CACHE);
      const safe = await verifyCachedChunks(cachedShell, staticCache);
      if (safe) {
        refreshDocumentShellInBackground(event, request, url, PERSONAL_SHELL_CACHE);
        return cachedShell;
      }
    }
  }
  const navigateTimeout = NAVIGATE_TIMEOUT_MS;
  const fetchPromise = fetch(request);
  try {
    const response = await withNavigationDeadline(fetchPromise, navigateTimeout);

    if (useShellCache && response && response.ok && response.status !== 206 && isSameOriginResponse(response)) {
      const cache = await caches.open(PERSONAL_SHELL_CACHE);
      const isHtmlVisit = request.mode === 'navigate' &&
        (response.headers.get('content-type') || '').toLowerCase().includes('text/html');
      if (isHtmlVisit) {
        event.waitUntil(cacheVisitedDocumentShell(url, cache, response.clone(), PERSONAL_SHELL_CACHE));
      }
    }
    return response;
  } catch (err) {

    if (err && err.name === 'SwTimeoutError') {
      if (useShellCache) {
        event.waitUntil(
          withNavigationDeadline(fetchPromise, navigateTimeout)
            .then(async (response) => {
              if (response && response.ok && response.status !== 206 && isSameOriginResponse(response)) {
                const cache = await caches.open(PERSONAL_SHELL_CACHE);
                const isHtmlVisit = request.mode === 'navigate' &&
                  (response.headers.get('content-type') || '').toLowerCase().includes('text/html');
                if (isHtmlVisit) {
                  await cacheVisitedDocumentShell(url, cache, response.clone(), PERSONAL_SHELL_CACHE);
                }
              }
            })
            .catch(() => {}),
        );
      }
    }

    const isSupersededRace =
      err && err.name === 'AbortError' && protectedNavGeneration.get(url.pathname) !== myGeneration;
    if (isSupersededRace) {
      throw err;
    }
    if (useShellCache) {
      const shellCache = await caches.open(PERSONAL_SHELL_CACHE);

      const cachedShell = await lookupShellWithFallback(shellCache, request, url);
      if (cachedShell) {

        if (!isRscShellRequest(request)) {
          const staticCache = await caches.open(STATIC_CACHE);
          const safe = await verifyCachedChunks(cachedShell, staticCache);
          if (!safe) {
            if (request.mode === 'navigate') {
              const offlineFallback = await staticCache.match(OFFLINE_URL);
              return offlineFallback || Response.error();
            }
            return Response.error();
          }
        }
        return cachedShell;
      }
    }

    if (isRscShellRequest(request)) {
      return Response.error();
    }

    if (request.mode === 'navigate') {
      const cache = await caches.open(STATIC_CACHE);
      const offlineFallback = await cache.match(OFFLINE_URL);
      return offlineFallback || Response.error();
    }
    return Response.error();
  }
}

async function handlePageRequest(event, request, url) {
  // RSC responses are router-state-specific transport, never public/personal page shells.
  if (isRscShellRequest(request)) return networkOnlyRscRequest(event, request);

  if (isProtectedPage(url)) {
    return handleProtectedPage(event, request, url);
  }

  if (isAuthPage(url)) {
    return withNavigationDeadline(fetch(request), NAVIGATE_TIMEOUT_MS);
  }

  // A verified cached HTML shell is served immediately by the navigation
  // handlers above; revalidation runs through event.waitUntil in the background.
  // RSC remains network-only because router-state payloads are not reusable shells.
  return networkFirstPage(event, request);
}

// Do not treat HTML error/login responses as images: some CDNs/proxies
// return status 200 for an HTML fallback, which otherwise becomes a poisoned
// offline image cache entry.
function isUsableCachedImage(response) {
  if (!response) return false;
  // Cross-origin <img> requests may be opaque by design: their headers/body
  // cannot be inspected, but caching them is necessary for offline images.
  // Their storage remains bounded by MAX_IMAGE_ENTRIES.
  if (response.type === 'opaque') return true;
  if (!response.ok || response.status === 206) return false;
  const contentType = (response.headers.get('content-type') || '').split(';', 1)[0].trim().toLowerCase();
  return contentType.startsWith('image/');
}

async function findUsableImage(cache, request) {
  const cached = await cache.match(request);
  if (!cached) return null;
  if (isUsableCachedImage(cached)) return cached;
  // Remove only the bad exact-key entry; never return it as an image.
  try { await cache.delete(request); } catch {}
  return null;
}

function isFreshOptimizedNextImage(response, now = Date.now()) {
  if (!response) return false;
  const cachedAt = Number(response.headers.get('X-SW-Cached-At'));
  if (!Number.isFinite(cachedAt) || cachedAt <= 0 || cachedAt > now + 60_000) return false;

  const cacheControl = response.headers.get('cache-control') || '';
  if (cacheControlRequiresValidation(cacheControl)) return false;
  const maxAgeMatch = cacheControl.match(/(?:^|,)\s*max-age\s*=\s*\"?(\d+)\"?/i);
  // Keep the fallback aligned with public/_headers for /_next/image.
  const maxAgeMs = maxAgeMatch ? Number(maxAgeMatch[1]) * 1000 : 60_000;
  if (!Number.isFinite(maxAgeMs) || maxAgeMs <= 0) return false;
  const upstreamAgeSeconds = Number(response.headers.get('age'));
  const upstreamAgeMs = Number.isFinite(upstreamAgeSeconds) && upstreamAgeSeconds > 0
    ? upstreamAgeSeconds * 1000
    : 0;
  return now - cachedAt + upstreamAgeMs <= maxAgeMs;
}

// Next.js may request an optimized URL (/_next/image?url=...&w=...&q=...),
// while the original image was cached under its source URL. Try every bounded
// image-capable cache for that source before giving up offline.
async function findCachedNextImageSource(url) {
  if (url.pathname !== '/_next/image') return null;
  const inner = url.searchParams.get('url');
  if (!inner) return null;
  let sourceRequest;
  try {
    const sourceUrl = new URL(inner, url.origin);
    if (sourceUrl.protocol !== 'https:' && sourceUrl.protocol !== 'http:') return null;
    sourceRequest = new Request(sourceUrl.href, { method: 'GET' });
  } catch {
    return null;
  }
  for (const cacheName of [IMAGE_CACHE, SAVED_ADS_CACHE, CORE_CACHE]) {
    try {
      const cache = await caches.open(cacheName);
      const hit = await findUsableImage(cache, sourceRequest);
      if (hit) return hit;
    } catch {
      // A missing/inaccessible cache should not prevent checking the others.
    }
  }
  return null;
}

// الصور: IMAGE_CACHE ثم SAVED_ADS ثم CORE ثم الشبكة.
async function cacheFirstImage(event, request, url) {
  const isOptimizedNextImage = url.pathname === '/_next/image';
  const cache = await caches.open(IMAGE_CACHE);
  const cached = await findUsableImage(cache, request);
  if (cached && (!isOptimizedNextImage || isFreshOptimizedNextImage(cached))) return cached;

  // A stale optimized image must be revalidated instead of being short-circuited
  // by a duplicate copy in the saved/core buckets. Those buckets remain useful
  // as offline fallbacks after the network attempt.
  if (!isOptimizedNextImage) {
    const savedCache = await caches.open(SAVED_ADS_CACHE);
    const savedHit = await findUsableImage(savedCache, request);
    if (savedHit) {
      event.waitUntil(trimCache(SAVED_ADS_CACHE, MAX_SAVED_ADS_ENTRIES));
      return savedHit;
    }

    try {
      const coreCache = await caches.open(CORE_CACHE);
      const coreHit = await findUsableImage(coreCache, request);
      if (coreHit) return coreHit;
    } catch {

    }
  }

  try {
    const response = await fetch(request);

    if (isOptimizedNextImage && STALE_ON_ERROR_STATUSES.has(response.status) && cached) {
      return cached;
    }

    if (isUsableCachedImage(response)) {
      if (isOptimizedNextImage && cacheControlRequiresValidation(response.headers.get('cache-control') || '')) {
        return response;
      }
      // Opaque cross-origin images cannot expose MIME, length, or body bytes;
      // retain them under the existing strict entry-count cap.
      if (response.type === 'opaque') {
        const opaqueCopy = response.clone();
        event.waitUntil((async () => {
          try {
            if (await shouldSkipDisposableCacheWrite(IMAGE_CACHE)) return;
            await putTimestamped(cache, request, opaqueCopy);
            await trimCache(IMAGE_CACHE, MAX_IMAGE_ENTRIES);
          } catch {}
        })());
        return response;
      }
      const len = response.headers.get('content-length');
      const declaredLength = len ? Number(len) : NaN;
      // Enforce a real byte limit even when servers omit Content-Length.
      const toCache = response.clone();
      event.waitUntil((async () => {
        try {
          if (Number.isFinite(declaredLength) && declaredLength > 2.5 * 1024 * 1024) return;
          const body = await toCache.clone().arrayBuffer();
          if (body.byteLength === 0 || body.byteLength > 2.5 * 1024 * 1024) return;
          if (await shouldSkipDisposableCacheWrite(IMAGE_CACHE)) return;
          await putTimestamped(cache, request, toCache, undefined, { body });
          await trimCache(IMAGE_CACHE, MAX_IMAGE_ENTRIES);
        } catch {}
      })());
    }
    return response;
  } catch (error) {
    if (cached) return cached;
    const cachedSourceAfterNetworkFailure = await findCachedNextImageSource(url);
    if (cachedSourceAfterNetworkFailure) return cachedSourceAfterNetworkFailure;
    console.warn('[SW IMAGE] network error', request.url, error && error.message);
    return Response.error();
  }
}

const AGE_WEIGHT = {
  200: 0.1,
  100: 0.1,
   60: 0.5,
   55: 0.5,
   45: 1,
   20: 1,
   15: 5,
    8: 2,
    3: 3,
   10: 1,
};
function ageWeightFor(tier) {
  return AGE_WEIGHT[tier] ?? 1;
}

// أولوية الاحتفاظ لكل مدخل عند التقليم (الأعلى يبقى أطول).
function inferCacheTier(cacheName, request) {
  if (cacheName.includes('saved-ads')) return 200;
  if (cacheName.includes('personal-shell')) {

    try {
      const path = new URL(request.url).pathname;

      if (path === '/settings/storage' || path === '/settings/sync') return 55;
    } catch {

    }
    return 20;
  }
  if (cacheName.includes('image')) return 3;
  if (cacheName.includes('api')) return 15;
  if (cacheName.includes('static')) {
    try {
      const parsedRequestUrl = new URL(request.url);
      if (parsedRequestUrl.searchParams.has('__offline_rsc_shell')) return 8;
      const path = parsedRequestUrl.pathname;
      if (path === '/offline' || path === '/') return 100;

      if (path.startsWith('/_next/static')) return 45;
      if (
        path.startsWith('/products') ||
        path.startsWith('/search') ||
        path.startsWith('/ads') ||
        path.startsWith('/services') ||
        path.startsWith('/stores')
      ) return 60;
      return 8;
    } catch {
      return 10;
    }
  }
  return 10;
}

const TRIM_MIN_INTERVAL_MS = 30_000;
const TRIM_MAX_ENTRY_OVERAGE_RATIO = 0.02;
const STORAGE_PRESSURE_CACHE_TTL_MS = 30_000;
const lastTrimAtByCache = new Map();
const trimInFlightByCache = new Map();
let storagePressureSnapshotAt = 0;
let storagePressureSnapshotRatio = null;
let storagePressureSnapshotPromise = null;

async function storagePressureRatio() {
  const now = Date.now();
  if (now - storagePressureSnapshotAt >= 0 &&
      now - storagePressureSnapshotAt < STORAGE_PRESSURE_CACHE_TTL_MS) {
    return storagePressureSnapshotRatio;
  }
  // Several cache writes can reach this helper in the same task. Share the
  // pending estimate as well as its 30-second result to avoid duplicate quota
  // queries and transient null readings while the first query is in flight.
  if (storagePressureSnapshotPromise) return storagePressureSnapshotPromise;

  const pending = (async () => {
    let ratio = null;
    try {
      const estimate = await navigator.storage?.estimate?.();
      if (estimate && typeof estimate.usage === 'number' &&
          typeof estimate.quota === 'number' && estimate.quota > 0) {
        ratio = Math.min(1, Math.max(0, estimate.usage / estimate.quota));
      }
    } catch {
      // Storage estimate is advisory; cache operations must remain available.
    }
    storagePressureSnapshotRatio = ratio;
    storagePressureSnapshotAt = Date.now();
    return ratio;
  })();
  storagePressureSnapshotPromise = pending;
  try {
    return await pending;
  } finally {
    if (storagePressureSnapshotPromise === pending) storagePressureSnapshotPromise = null;
  }
}

function adaptiveCacheLimits(cacheName, maxEntries, maxBytes, ratio) {
  if (ratio == null) return { maxEntries, maxBytes };

  // Under quota pressure, trim disposable data first while preserving the
  // permanent/public shell and explicitly saved ads through the eviction score.
  let factor = 1;
  if (ratio >= 0.97) {
    if (cacheName === API_CACHE || cacheName === IMAGE_CACHE) factor = 0.20;
    else if (cacheName.startsWith(USER_DATA_CACHE_PREFIX)) factor = 0.50;
    else if (cacheName === STATIC_CACHE) factor = 0.70;
    else if (cacheName === PERSONAL_SHELL_CACHE) factor = 0.75;
  } else if (ratio >= 0.95) {
    if (cacheName === API_CACHE || cacheName === IMAGE_CACHE) factor = 0.25;
    else if (cacheName.startsWith(USER_DATA_CACHE_PREFIX)) factor = 0.60;
    else if (cacheName === STATIC_CACHE) factor = 0.80;
    else if (cacheName === PERSONAL_SHELL_CACHE) factor = 0.85;
  } else if (ratio >= 0.90) {
    if (cacheName === API_CACHE || cacheName === IMAGE_CACHE) factor = 0.50;
    else if (cacheName.startsWith(USER_DATA_CACHE_PREFIX)) factor = 0.75;
    else if (cacheName === STATIC_CACHE || cacheName === PERSONAL_SHELL_CACHE) factor = 0.90;
  }

  if (factor === 1) return { maxEntries, maxBytes };
  return {
    maxEntries: Math.max(10, Math.floor(maxEntries * factor)),
    maxBytes: maxBytes ? Math.max(1024 * 1024, Math.floor(maxBytes * factor)) : undefined,
  };
}

async function shouldSkipDisposableCacheWrite(cacheName) {
  const ratio = await storagePressureRatio();
  return ratio != null && ratio >= 0.95 && (cacheName === API_CACHE || cacheName === IMAGE_CACHE);
}

// Deduplicate concurrent trim requests for the same bucket. A small entry
// headroom avoids rescanning the entire cache after every write at the limit.
function trimCache(cacheName, maxEntries, maxBytes) {
  const inFlight = trimInFlightByCache.get(cacheName);
  if (inFlight) {
    // A concurrent quota-pressure request may have a tighter target than the
    // trim already running. Merge it and schedule one bounded follow-up pass.
    const tighterEntries = maxEntries < inFlight.maxEntries;
    const tighterBytes = maxBytes !== undefined &&
      (inFlight.maxBytes === undefined || maxBytes < inFlight.maxBytes);
    if (tighterEntries || tighterBytes) {
      inFlight.maxEntries = Math.min(inFlight.maxEntries, maxEntries);
      if (maxBytes !== undefined) {
        inFlight.maxBytes = inFlight.maxBytes === undefined
          ? maxBytes
          : Math.min(inFlight.maxBytes, maxBytes);
      }
      inFlight.rerun = true;
    }
    return inFlight.promise;
  }

  const record = { maxEntries, maxBytes, rerun: false, promise: null };
  record.promise = (async () => {
    let followUpPass = false;
    do {
      record.rerun = false;
      await trimCacheInternal(cacheName, record.maxEntries, record.maxBytes, followUpPass);
      followUpPass = true;
    } while (record.rerun);
  })().finally(() => {
    if (trimInFlightByCache.get(cacheName) === record) trimInFlightByCache.delete(cacheName);
  });
  trimInFlightByCache.set(cacheName, record);
  return record.promise;
}

// تقليم بحسب الأولوية والعمر والحجم (X-SW-Cached-At).
async function trimCacheInternal(cacheName, maxEntries, maxBytes, force = false) {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  const limits = adaptiveCacheLimits(cacheName, maxEntries, maxBytes, await storagePressureRatio());
  maxEntries = limits.maxEntries;
  maxBytes = limits.maxBytes;

  if (keys.length <= maxEntries && maxBytes === undefined) return;

  const now = Date.now();
  const last = lastTrimAtByCache.get(cacheName) || 0;
  const overflowAllowance = Math.max(2, Math.ceil(maxEntries * TRIM_MAX_ENTRY_OVERAGE_RATIO));
  const overEmergencyLimit = keys.length > maxEntries + overflowAllowance;
  if (!force && now - last < TRIM_MIN_INTERVAL_MS && !overEmergencyLimit) return;
  lastTrimAtByCache.set(cacheName, now);

  const MISSING_LEN_ESTIMATE = 48 * 1024;

  if (maxBytes !== undefined && keys.length <= maxEntries) {
    const sampleSize = Math.min(50, keys.length);
    const samples = await Promise.all(keys.slice(0, sampleSize).map((key) => cache.match(key)));
    let sampleBytes = 0;
    let measured = 0;
    for (const res of samples) {
      const len = res && res.headers.get('content-length');
      const n = len ? Number(len) : 0;
      if (Number.isFinite(n) && n > 0) {
        sampleBytes += n;
        measured += 1;
      } else {
        sampleBytes += MISSING_LEN_ESTIMATE;
      }
    }
    const avg = sampleSize > 0 ? sampleBytes / sampleSize : 0;
    const estimated = avg * keys.length;

    if (estimated < maxBytes * 0.9 && measured >= sampleSize * 0.3) return;
  }

  const permanentAssets = cacheName === STATIC_CACHE ? await collectPermanentShellAssets() : new Set();
  const entries = await Promise.all(
    keys.map(async (key) => {
      const res = await cache.match(key);
      const raw = res && res.headers.get('X-SW-Cached-At');
      const ts = raw ? Number(raw) : 0;

      const lenRaw = res && res.headers.get('content-length');
      const parsed = lenRaw ? Number(lenRaw) : NaN;
      const size = Number.isFinite(parsed) && parsed > 0 ? parsed : MISSING_LEN_ESTIMATE;
      const tier = inferCacheTier(cacheName, key);
      const source = res && res.headers.get('X-SW-Cache-Source');
      const contentType = (res && res.headers.get('content-type') || '').toLowerCase();

      const permanentShell = isPermanentShellKey(key, cacheName);
      const permanentAsset = cacheName === STATIC_CACHE && permanentAssets.has(new URL(key.url).href);
      const permanentBonus = permanentShell ? 1_000_000_000 : permanentAsset ? 900_000_000 : 0;
      const visitBonus = contentType.includes('text/html') && (source === 'visit' || source === 'visit-recovery')
        ? 100000
        : source === 'visit-asset' ? 160000 : 0;
      const ageHours = ts > 0 ? (now - ts) / 3_600_000 : 9999;
      const sizeKB = Number.isFinite(size) && size > 0 ? size / 1024 : 0;

      const score =
        permanentBonus + visitBonus + tier * 1000 - ageHours * ageWeightFor(tier) - sizeKB / 100;
      return { key, ts, size: Number.isFinite(size) ? size : 0, score };
    }),
  );

  const totalBytes = entries.reduce((s, e) => s + e.size, 0);
  const overEntries = entries.length > maxEntries;
  const overBytes = maxBytes !== undefined && totalBytes > maxBytes;
  if (!overEntries && !overBytes) return;

  entries.sort((a, b) => a.score - b.score);

  let remainingEntries = entries.length;
  let remainingBytes = totalBytes;
  for (const e of entries) {
    if (remainingEntries <= maxEntries && (maxBytes === undefined || remainingBytes <= maxBytes)) {
      break;
    }
    await cache.delete(e.key);
    remainingEntries -= 1;
    remainingBytes -= e.size;
  }
}

function cacheControlHasDirective(value, directive) {
  return String(value || '').split(',').some((part) => part.trim().split('=')[0].trim().toLowerCase() === directive.toLowerCase());
}

function cacheControlRequiresValidation(value) {
  const directives = String(value || '').split(',').map((part) => {
    const [rawName, ...rawValue] = part.trim().split('=');
    return {
      name: String(rawName || '').trim().toLowerCase(),
      value: rawValue.join('=').trim().replace(/^"|"$/g, ''),
    };
  });
  return directives.some(({ name, value }) =>
    name === 'no-store' ||
    name === 'no-cache' ||
    name === 'must-revalidate' ||
    name === 'proxy-revalidate' ||
    ((name === 'max-age' || name === 's-maxage') && value === '0'),
  );
}

function responseVariesBy(response, headerName) {
  const vary = (response?.headers?.get('vary') || '').split(',').map((part) => part.trim().toLowerCase());
  return vary.includes('*') || vary.includes(headerName.toLowerCase());
}

function isSafeSharedApiSnapshot(response) {
  if (!response) return false;
  const headers = response.headers;
  const cacheControl = headers.get('cache-control') || '';

  return !cacheControlRequiresValidation(cacheControl) &&
    !cacheControlHasDirective(cacheControl, 'private') &&
    !headers.has('set-cookie') &&
    !responseVariesBy(response, 'cookie') &&
    !responseVariesBy(response, 'authorization');
}

function isSafeUserApiSnapshot(response) {
  if (!response) return false;
  const headers = response.headers;
  const cacheControl = headers.get('cache-control') || '';

  return !cacheControlRequiresValidation(cacheControl) &&
    !headers.has('set-cookie') &&
    !responseVariesBy(response, 'cookie') &&
    !responseVariesBy(response, 'authorization');
}

// حدّ صريح لعمر بيانات API عند العمل دون شبكة. نعتمد hardAfterMs من
// السياسة المشتركة، ولا نسمح ببيانات مجهولة العمر أو بطابع زمني من المستقبل.
function apiSnapshotMaxAgeMs(url) {
  const policy = self.MARKET_CACHE_POLICY || {};
  const path = typeof url === 'string' ? new URL(url, self.location.origin).pathname : url.pathname;
  if (/\/api\/v\d+\/(?:categories|product-categories|service-categories|service-types|store-types)(?:\/|$)/i.test(path)) {
    return Number(policy.reference?.offline?.hardAfterMs) || 48 * 60 * 60 * 1000;
  }
  if (/\/api\/v\d+\/(?:recommendations|suggestions)(?:\/|$)/i.test(path)) {
    return Number(policy.recommendations?.offline?.hardAfterMs) || 24 * 60 * 60 * 1000;
  }
  if (/\/api\/v\d+\/home(?:\/|$)/i.test(path)) {
    return Number(policy.publicHome?.offline?.hardAfterMs) || 24 * 60 * 60 * 1000;
  }
  if (isPublicEntityDetailApiPath({ pathname: path })) {
    return Number(policy.publicDetail?.offline?.hardAfterMs) || 24 * 60 * 60 * 1000;
  }
  return Number(policy.publicLive?.offline?.hardAfterMs) || 24 * 60 * 60 * 1000;
}

function isFreshCachedApiSnapshot(url, response, now = Date.now()) {
  if (!response) return false;
  const raw = response.headers?.get('X-SW-Cached-At');
  const cachedAt = raw ? Number(raw) : NaN;
  if (!Number.isFinite(cachedAt) || cachedAt <= 0 || cachedAt > now + 60_000) return false;
  const maxAge = apiSnapshotMaxAgeMs(url);
  return Number.isFinite(maxAge) && maxAge > 0 && now - cachedAt <= maxAge;
}

const STALE_API_GRACE_MS = 7 * 24 * 60 * 60 * 1000; // hard upper bound, never a universal grace period
const STALE_NOTICE_MIN_GAP_MS = 30_000;
let lastStaleNoticeAt = 0;

function apiSnapshotStaleGraceMs(url) {
  const policy = self.MARKET_CACHE_POLICY || {};
  const path = typeof url === 'string' ? new URL(url, self.location.origin).pathname : url.pathname;
  let domain = 'publicLive';
  if (/\/api\/v\d+\/(?:categories|product-categories|service-categories|service-types|store-types)(?:\/|$)/i.test(path)) domain = 'reference';
  else if (/\/api\/v\d+\/(?:recommendations|suggestions)(?:\/|$)/i.test(path)) domain = 'recommendations';
  else if (/\/api\/v\d+\/home(?:\/|$)/i.test(path)) domain = 'publicHome';
  else if (isPublicEntityDetailApiPath({ pathname: path })) domain = 'publicDetail';

  const configured = policy[domain]?.offline?.staleGraceMs;
  const fallback = domain === 'reference' ? STALE_API_GRACE_MS : 60 * 60 * 1000;
  const value = configured === undefined ? fallback : Number(configured);
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.min(STALE_API_GRACE_MS, value);
}

async function asStaleApiSnapshotIfInGrace(url, response) {
  try {
    const graceMs = apiSnapshotStaleGraceMs(url);
    if (!(STALE_API_GRACE_MS > 0) || !(graceMs > 0) || !response || !isSafeSharedApiSnapshot(response)) return null;
    const raw = response.headers.get('X-SW-Cached-At');
    const cachedAt = raw ? Number(raw) : NaN;
    const now = Date.now();
    if (!Number.isFinite(cachedAt) || cachedAt <= 0 || cachedAt > now + 60_000) return null;
    const age = now - cachedAt;
    if (!(age > apiSnapshotMaxAgeMs(url)) || age - apiSnapshotMaxAgeMs(url) > graceMs) return null;
    if (!(await isValidJsonApiSnapshot(response, true))) return null;
    const headers = new Headers(response.headers);
    headers.set('X-SW-Stale', '1');
    headers.set('X-SW-Stale-For-Ms', String(age));
    if (now - lastStaleNoticeAt > STALE_NOTICE_MIN_GAP_MS) {
      lastStaleNoticeAt = now;
      notifyClients({ type: 'STALE_API_SERVED', cachedAt }).catch(() => {});
    }
    return new Response(await response.clone().blob(), {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  } catch {
    return null;
  }
}

// لا نثق بوجود المفتاح وحده: بعض الخوادم قد تعيد JSON مشوّهًا أو استجابة قديمة غير JSON.
async function isValidJsonApiSnapshot(response, trustServiceWorkerMarker = false) {
  if (!response || !response.ok || response.status === 206) return false;
  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  if (!contentType.includes('application/json')) return false;
  if (trustServiceWorkerMarker && response.headers.get('X-SW-Json-Validated') === '1' &&
      Number(response.headers.get('X-SW-Cached-At')) > 0) return true;
  try {
    JSON.parse(await response.clone().text());
    return true;
  } catch (_) {
    return false;
  }
}

// حالات HTTP العابرة التي نفضّل معها نسخة محفوظة صالحة على شاشة خطأ.
const STALE_ON_ERROR_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);

// GET للـ API: شبكة أولًا ثم كاش آمن حسب الهوية.
async function networkFirstApi(event, request, url) {
  // Start the network request before any asynchronous Cache Storage work.
  // Attach a rejection handler immediately: Cache Storage may take long enough
  // for a fast network failure to otherwise be reported as temporarily unhandled.
  const fetchPromise = fetch(request);
  fetchPromise.catch(() => {});
  const cache = await caches.open(API_CACHE);
  const hadAuth = request.headers.get('authorization') != null;
  const userCacheName = hadAuth ? userDataCacheForRequest(request) : null;
  const publicListOk = isPublicListApiPath(url);
  const publicEntityDetail = isPublicEntityDetailApiPath(url);
  const isAdminApi = url.pathname === '/api/admin' || url.pathname.startsWith('/api/admin/') || /\/api\/v\d+\/admin(?:\/|$)/i.test(url.pathname);
  const isSensitiveApi = isNeverCache(url) || isAdminApi || /\/(?:auth|csrf|sessions?|tokens?|password|payment-intents?|checkout\/confirm)(?:\/|$)/i.test(url.pathname);

  const storeIfAllowed = async (response) => {
    if (!response || isSensitiveApi) return;
    const headers = response.headers;
    const contentType = (headers.get('content-type') || '').toLowerCase();
    const cacheControl = headers.get('cache-control') || '';
    if (!(response.ok && response.status !== 206 && isSameOriginResponse(response) && contentType.includes('application/json'))) return;
    if (!(await isValidJsonApiSnapshot(response))) return;
    if (cacheControlRequiresValidation(cacheControl) || headers.has('set-cookie')) return;

    if (!hadAuth) {
      if (!isSafeSharedApiSnapshot(response)) return;
      if (await shouldSkipDisposableCacheWrite(API_CACHE)) return;
      await putTimestamped(cache, request, response.clone(), undefined, {
        headers: { 'X-SW-Json-Validated': '1' },
      });
      await trimCache(API_CACHE, MAX_API_ENTRIES);
      return;
    }

    if (!userCacheName || (!publicListOk && !publicEntityDetail) || responseVariesBy(response, 'cookie') || responseVariesBy(response, 'authorization')) return;
    const userDataCache = await caches.open(userCacheName);
    await putTimestamped(userDataCache, request, response.clone(), undefined, {
      headers: { 'X-SW-Json-Validated': '1' },
    });
    await trimCache(userCacheName, MAX_USER_DATA_ENTRIES, MAX_USER_DATA_BYTES);
    if (publicListOk) await rememberLastUserId(userIdFromAuthorization(request));
  };

  // Frequently revisited public lists and entity details use short
  // stale-while-revalidate windows. Honor the origin's browser max-age
  // (for example 30s for live lists and details, 300s for reference data);
  // fall back to 30s when it is not supplied.
  // Mutations still invalidate these keys independently.
  if ((publicListOk || publicEntityDetail) && !isSensitiveApi) {
    const fastFresh = (snapshot) => {
      if (!snapshot) return false;
      const cachedAt = Number(snapshot.headers.get('X-SW-Cached-At'));
      const cacheControl = snapshot.headers.get('cache-control') || '';
      const maxAgeMatch = cacheControl.match(/(?:^|,)\s*max-age\s*=\s*"?(\d+)"?/i);
      const configuredMaxAge = maxAgeMatch ? Number(maxAgeMatch[1]) * 1000 : 30_000;
      const upstreamAgeSeconds = Number(snapshot.headers.get('age'));
      const upstreamAgeMs = Number.isFinite(upstreamAgeSeconds) && upstreamAgeSeconds > 0
        ? upstreamAgeSeconds * 1000
        : 0;
      const age = Date.now() - cachedAt + upstreamAgeMs;
      return Number.isFinite(cachedAt)
        && cachedAt > 0
        && Number.isFinite(configuredMaxAge)
        && configuredMaxAge >= 0
        && age >= 0
        && age <= configuredMaxAge;
    };
    const validFastSnapshot = async (snapshot, userScoped) => {
      if (!fastFresh(snapshot)) return false;
      if (userScoped ? !isSafeUserApiSnapshot(snapshot) : !isSafeSharedApiSnapshot(snapshot)) return false;
      return isValidJsonApiSnapshot(snapshot, true);
    };
    const readFastSnapshot = async (targetCache, key, userScoped) => {
      if (!targetCache) return null;
      const snapshot = await targetCache.match(key, { ignoreVary: true });
      return await validFastSnapshot(snapshot, userScoped) ? snapshot : null;
    };

    let fastSnapshot = null;
    try {
      if (hadAuth && userCacheName) {
        const userDataCache = await caches.open(userCacheName);
        fastSnapshot = await readFastSnapshot(userDataCache, request, true);
      }

      // Never serve a last-user partition to a request without an Authorization
      // header while the network is available. That partition remains an
      // offline-only fallback below; the online SWR path uses shared snapshots.
      if (!fastSnapshot) fastSnapshot = await readFastSnapshot(cache, request, false);
      if (!fastSnapshot) {
        const coreCache = await caches.open(CORE_CACHE);
        fastSnapshot = await readFastSnapshot(coreCache, request.url, false);
      }
    } catch {
      // Cache Storage failures fall through to the normal network-first path.
    }

    if (fastSnapshot) {
      event.waitUntil(fetchPromise.then(async (response) => {
        if (!STALE_ON_ERROR_STATUSES.has(response.status)) {
          await storeIfAllowed(response.clone());
        }
      }).catch(() => {}));
      return fastSnapshot;
    }
  }

  try {
    const response = await withNetworkTimeout(fetchPromise, NETWORK_TIMEOUT_MS);

    // FIX WEAK-NET-5XX-01: على شبكة ضعيفة/خادم يستيقظ تعيد البوابة 408/429/5xx
    // كاستجابة "ناجحة" من منظور fetch، فكان الـ SW يمررها للصفحة رغم وجود نسخة
    // محفوظة صالحة. نرمي هنا لنمر على مسار الكاش نفسه، وإن لم توجد نسخة نعيد
    // استجابة الخطأ الأصلية كما هي (لا نخفي الخطأ ولا نخزّنه).
    if (STALE_ON_ERROR_STATUSES.has(response.status) && !isSensitiveApi) {
      throw Object.assign(new Error('SW retryable upstream status'), {
        name: 'SwUpstreamStatusError',
        upstreamResponse: response,
      });
    }

    event.waitUntil(storeIfAllowed(response.clone()).catch(() => {}));
    return response;
  } catch (err) {
    const upstreamResponse = err && err.name === 'SwUpstreamStatusError' ? err.upstreamResponse : null;
    const timedOut = !!(err && err.name === 'SwTimeoutError');
    if (timedOut) event.waitUntil(fetchPromise.then((late) => storeIfAllowed(late.clone())).catch(() => {}));

    if (hadAuth) {
      if (!isSensitiveApi && userCacheName) {
        const userDataCache = await caches.open(userCacheName);
        const cachedUserData = await userDataCache.match(request, { ignoreVary: true });
        if (cachedUserData && isSafeUserApiSnapshot(cachedUserData) && isFreshCachedApiSnapshot(url, cachedUserData) && await isValidJsonApiSnapshot(cachedUserData, true)) return cachedUserData;
        if (cachedUserData && !isFreshCachedApiSnapshot(url, cachedUserData)) await userDataCache.delete(request).catch(() => {});
      }

      if ((publicListOk || publicEntityDetail) && !isSensitiveApi) {
        const cachedApi = await cache.match(request, { ignoreVary: true });
        if (cachedApi && isSafeSharedApiSnapshot(cachedApi) && isFreshCachedApiSnapshot(url, cachedApi) && await isValidJsonApiSnapshot(cachedApi, true)) return cachedApi;
        if (cachedApi) { const staleSnapshot = await asStaleApiSnapshotIfInGrace(url, cachedApi); if (staleSnapshot) return staleSnapshot; }
        if (cachedApi && !isFreshCachedApiSnapshot(url, cachedApi)) await cache.delete(request).catch(() => {});
        const coreCache = await caches.open(CORE_CACHE);
        const cachedCore = await coreCache.match(request.url);
        if (cachedCore && isSafeSharedApiSnapshot(cachedCore) && isFreshCachedApiSnapshot(url, cachedCore) && await isValidJsonApiSnapshot(cachedCore, true)) return cachedCore;
        if (cachedCore) { const staleSnapshot = await asStaleApiSnapshotIfInGrace(url, cachedCore); if (staleSnapshot) return staleSnapshot; }
        if (cachedCore && !isFreshCachedApiSnapshot(url, cachedCore)) await coreCache.delete(request.url).catch(() => {});
      }
    } else {

      if (publicListOk && !isSensitiveApi) {
        const lastUserId = await readLastUserId();
        if (lastUserId) {
          const lastUserCache = await caches.open(userDataCacheName(lastUserId));
          const cachedForUser = await lastUserCache.match(request, { ignoreVary: true });
          if (cachedForUser && isSafeUserApiSnapshot(cachedForUser) && isFreshCachedApiSnapshot(url, cachedForUser) && await isValidJsonApiSnapshot(cachedForUser, true)) return cachedForUser;
          if (cachedForUser && !isFreshCachedApiSnapshot(url, cachedForUser)) await lastUserCache.delete(request).catch(() => {});
        }
      }
      const cachedApi = await cache.match(request, { ignoreVary: true });
      if (cachedApi && isSafeSharedApiSnapshot(cachedApi) && isFreshCachedApiSnapshot(url, cachedApi) && await isValidJsonApiSnapshot(cachedApi, true)) return cachedApi;
      if (cachedApi) { const staleSnapshot = await asStaleApiSnapshotIfInGrace(url, cachedApi); if (staleSnapshot) return staleSnapshot; }
      if (cachedApi && !isFreshCachedApiSnapshot(url, cachedApi)) await cache.delete(request).catch(() => {});
      const coreCache = await caches.open(CORE_CACHE);
      const cachedCore = await coreCache.match(request.url);
      if (cachedCore && isSafeSharedApiSnapshot(cachedCore) && isFreshCachedApiSnapshot(url, cachedCore) && await isValidJsonApiSnapshot(cachedCore, true)) return cachedCore;
      if (cachedCore) { const staleSnapshot = await asStaleApiSnapshotIfInGrace(url, cachedCore); if (staleSnapshot) return staleSnapshot; }
      if (cachedCore && !isFreshCachedApiSnapshot(url, cachedCore)) await coreCache.delete(request.url).catch(() => {});
    }

    if (!isSensitiveApi) {
      const savedCache = await caches.open(SAVED_ADS_CACHE);
      const cachedSaved = await savedCache.match(request.url);
      if (cachedSaved && await isValidJsonApiSnapshot(cachedSaved, true)) return cachedSaved;
    }
    if (upstreamResponse) return upstreamResponse;
    if (timedOut) return fetchPromise.catch(() => Response.error());
    return Response.error();
  }
}

// طابور الأوفلاين (IndexedDB).
function openQueueDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(QUEUE_DB_NAME, QUEUE_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(QUEUE_STORE_NAME)) {
        db.createObjectStore(QUEUE_STORE_NAME, { keyPath: 'id', autoIncrement: true });
      }
    };
    req.onsuccess = () => {
      const db = req.result;

      db.onversionchange = () => { try { db.close(); } catch {   } };
      resolve(db);
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('Offline queue DB upgrade blocked'));
  });
}

function estimateQueueEntryBytes(entry) {
  let bodyBytes = 0;
  const body = entry && entry.body;
  try {
    if (typeof Blob !== 'undefined' && body instanceof Blob) bodyBytes = body.size;
    else if (body instanceof ArrayBuffer) bodyBytes = body.byteLength;
    else if (ArrayBuffer.isView(body)) bodyBytes = body.byteLength;
    else if (typeof body === 'string') bodyBytes = body.length * 2;
    else if (body && typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) bodyBytes = body.toString().length * 2;
    else if (body != null) bodyBytes = JSON.stringify(body).length * 2;
  } catch { bodyBytes = MAX_QUEUE_BODY_BYTES + 1; }
  let metadataBytes = 1024;
  try {
    const metadata = { ...entry, body: undefined };
    metadataBytes = new TextEncoder().encode(JSON.stringify(metadata)).byteLength + 256;
  } catch {   }
  return bodyBytes + metadataBytes;
}

async function queueRequestEntry(entry, lifecycleVersion = queueLifecycleVersion) {
  const db = await openQueueDb();
  try {
    return await queueRequestEntryOnDb(db, entry, lifecycleVersion);
  } finally {

    try { db.close(); } catch {   }
  }
}

function queueRequestEntryOnDb(db, entry, lifecycleVersion) {
  return new Promise((resolve, reject) => {

    if (queueClearInFlight || lifecycleVersion !== queueLifecycleVersion) {
      reject(Object.assign(new Error('Queue lifecycle changed before enqueue'), { code: 'QUEUE_LIFECYCLE_CHANGED' }));
      return;
    }
    const tx = db.transaction(QUEUE_STORE_NAME, 'readwrite');
    const store = tx.objectStore(QUEUE_STORE_NAME);
    const getAll = store.getAll();
    let rejected = false;
    let entryId = null;
    getAll.onsuccess = () => {
      if (queueClearInFlight || lifecycleVersion !== queueLifecycleVersion) {
        rejected = true;
        reject(Object.assign(new Error('Queue lifecycle changed before enqueue'), { code: 'QUEUE_LIFECYCLE_CHANGED' }));
        return;
      }
      const existing = Array.isArray(getAll.result) ? getAll.result : [];
      const operationId = typeof entry.operationId === 'string' ? entry.operationId.trim() : '';
      const ownerUserId = entry.ownerUserId || null;
      const duplicate = operationId
        ? existing.find((row) =>
            String(row.operationId || '') === operationId &&
            (row.ownerUserId || null) === ownerUserId &&
            row.status !== 'cancelled'
          )
        : null;
      if (duplicate) {
        if (queuedEntryUrl(duplicate) !== queuedEntryUrl(entry) || String(duplicate.method || '').toUpperCase() !== String(entry.method || '').toUpperCase()) {
          rejected = true;
          reject(Object.assign(new Error('Offline operation id was reused for a different request'), {
            code: 'QUEUE_OPERATION_ID_CONFLICT',
          }));
          return;
        }
        // Repeated enqueue of the same logical operation returns the existing
        // row rather than storing/replaying a duplicate request.
        entryId = duplicate.id;
        return;
      }

      const incomingBytes = estimateQueueEntryBytes(entry);
      const existingBytes = existing.reduce((sum, row) => sum + estimateQueueEntryBytes(row), 0);
      if (existing.length >= MAX_QUEUE_ENTRIES || existingBytes + incomingBytes > MAX_QUEUE_TOTAL_BYTES) {
        // Never solve capacity by silently deleting a user's failed/pending operation.
        // Reject new work explicitly so existing mutations remain recoverable.
        rejected = true;
        reject(Object.assign(new Error('Offline queue storage limit reached'), {
          code: 'QUEUE_LIMIT_EXCEEDED',
          maxEntries: MAX_QUEUE_ENTRIES,
          maxBytes: MAX_QUEUE_TOTAL_BYTES,
        }));
        return;
      }
      try {
        const addRequest = store.add({ status: 'pending', processing: false, processingStartedAt: null, processingLeaseId: null, ...entry });
        addRequest.onsuccess = () => { entryId = addRequest.result; };
      } catch (err) {
        rejected = true;
        reject(err);
      }
    };
    getAll.onerror = () => {
      rejected = true;
      reject(getAll.error || new Error('Unable to inspect offline queue capacity'));
    };
    tx.oncomplete = () => { if (!rejected) resolve(entryId); };
    tx.onerror = () => { if (!rejected) reject(tx.error || new Error('Offline queue transaction failed')); };
    tx.onabort = () => { if (!rejected) reject(tx.error || new Error('Offline queue transaction aborted')); };
  });
}

async function getAllQueuedEntries() {
  const db = await openQueueDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(QUEUE_STORE_NAME, 'readonly');
      const req = tx.objectStore(QUEUE_STORE_NAME).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
      tx.onabort = () => reject(tx.error || new Error('queue read aborted'));
    });
  } finally {
    try { db.close(); } catch {   }
  }
}

async function getQueuedEntry(id) {
  const db = await openQueueDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(QUEUE_STORE_NAME, 'readonly');
      const req = tx.objectStore(QUEUE_STORE_NAME).get(id);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
      tx.onabort = () => reject(tx.error || new Error('queue read aborted'));
    });
  } finally {
    try { db.close(); } catch {   }
  }
}

async function deleteQueuedEntry(id) {
  const db = await openQueueDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(QUEUE_STORE_NAME, 'readwrite');
      tx.objectStore(QUEUE_STORE_NAME).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('queue delete failed'));

      tx.onabort = () => reject(tx.error || new Error('queue delete aborted'));
    });
  } finally {
    try { db.close(); } catch {   }
  }
}

async function markQueuedEntry(id, patch) {
  const db = await openQueueDb();
  try {
    return await markQueuedEntryOnDb(db, id, patch);
  } finally {
    try { db.close(); } catch {   }
  }
}

function markQueuedEntryOnDb(db, id, patch) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(QUEUE_STORE_NAME, 'readwrite');
    const store = tx.objectStore(QUEUE_STORE_NAME);
    const getReq = store.get(id);
    let settled = false;
    const settle = (fn, value) => {
      if (settled) return;
      settled = true;
      fn(value);
    };
    getReq.onsuccess = () => {
      const current = getReq.result;
      if (!current) {
        settle(resolve, null);
        return;
      }
      const updated = { ...current, ...patch };
      try {
        store.put(updated);
      } catch (putErr) {

        settle(reject, putErr);
        return;
      }
      tx.oncomplete = () => settle(resolve, updated);
    };
    getReq.onerror = () => settle(reject, getReq.error);

    tx.onabort = () => settle(reject, tx.error || new Error('queue tx aborted'));
    tx.onerror = () => settle(reject, tx.error || new Error('queue tx failed'));
  });
}

// IndexedDB serializes readwrite transactions for the same object store. The
// read/check/write below therefore acts as an atomic claim across SW instances,
// unlike a prior getAll snapshot followed by a separate update transaction.
async function claimQueuedEntry(id, leaseId, now = Date.now()) {
  const db = await openQueueDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(QUEUE_STORE_NAME, 'readwrite');
      const store = tx.objectStore(QUEUE_STORE_NAME);
      const request = store.get(id);
      let claimed = false;
      request.onsuccess = () => {
        const current = request.result;
        if (!current || current.status === 'failed' || current.status === 'cancelled') return;
        const startedAt = Number(current.processingStartedAt);
        const leaseIsActive = Boolean(current.processing) && Number.isFinite(startedAt) &&
          startedAt > 0 && now >= startedAt && now - startedAt < QUEUE_PROCESSING_LEASE_MS;
        if (leaseIsActive && current.processingLeaseId !== leaseId) return;
        store.put({
          ...current,
          processing: true,
          processingStartedAt: now,
          processingLeaseId: leaseId,
        });
        claimed = true;
      };
      request.onerror = () => reject(request.error || new Error('Unable to read queue entry for claim'));
      tx.oncomplete = () => resolve(claimed);
      tx.onerror = () => reject(tx.error || new Error('Queue claim transaction failed'));
      tx.onabort = () => reject(tx.error || new Error('Queue claim transaction aborted'));
    });
  } finally {
    try { db.close(); } catch { }
  }
}

async function releaseQueuedEntryLease(id, leaseId) {
  const db = await openQueueDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(QUEUE_STORE_NAME, 'readwrite');
      const store = tx.objectStore(QUEUE_STORE_NAME);
      const request = store.get(id);
      let released = false;
      request.onsuccess = () => {
        const current = request.result;
        if (!current || current.processingLeaseId !== leaseId) return;
        store.put({
          ...current,
          processing: false,
          processingStartedAt: null,
          processingLeaseId: null,
        });
        released = true;
      };
      request.onerror = () => reject(request.error || new Error('Unable to read queue entry for lease release'));
      tx.oncomplete = () => resolve(released);
      tx.onerror = () => reject(tx.error || new Error('Queue lease release failed'));
      tx.onabort = () => reject(tx.error || new Error('Queue lease release aborted'));
    });
  } finally {
    try { db.close(); } catch { }
  }
}

async function notifyClients(message) {
  const clientsList = await self.clients.matchAll();
  clientsList.forEach((client) => client.postMessage(message));
}

const PAGE_QUEUE_REFRESH_TIMEOUT_MS = 8_000;

// Keep the response private to this drain rather than broadcasting credentials
// or holding them across replay attempts. A timeout leaves the queue pending;
// do not race an unfinished page refresh with another cookie rotation.
function refreshQueueSessionViaPage(client) {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const deferred = { ok: false, reason: 'page-priority' };
    const finish = (result) => {
      clearTimeout(timeout);
      channel.port1.close();
      channel.port2.close();
      resolve(result);
    };
    const timeout = setTimeout(() => finish(deferred), PAGE_QUEUE_REFRESH_TIMEOUT_MS);
    channel.port1.onmessage = ({ data }) => {
      if (!data || data.type !== 'SW_QUEUE_REFRESH_RESULT' || !data.ok ||
          typeof data.accessToken !== 'string' || !decodeAccessTokenUserId(data.accessToken) ||
          typeof data.csrfToken !== 'string' || !data.csrfToken) {
        finish(deferred);
        return;
      }
      finish({ ok: true, accessToken: data.accessToken, csrfToken: data.csrfToken });
    };
    try {
      client.postMessage({ type: 'SW_REQUEST_REFRESH' }, [channel.port2]);
    } catch {
      finish(deferred);
    }
  });
}

// Prefer one visible controlled page, so its existing refresh coordinator
// remains the sole writer while a page is in use. Otherwise refresh in-worker.
async function refreshAccessToken(sampleUrl) {
  let visible;
  try {
    const clients = await self.clients.matchAll({ type: 'window' });
    visible = clients.find((client) => client.visibilityState === 'visible');
  } catch { }
  if (visible) return refreshQueueSessionViaPage(visible);

  let origin;
  try {
    const parsed = new URL(sampleUrl);

    origin = isTrustedApiOrigin(parsed) ? parsed.origin : self.location.origin;
  } catch {
    return null;
  }
  let response;
  try {
    response = await fetch(`${origin}${API_PATH_PREFIX}/auth/refresh`, {
      method: 'POST',

      credentials: 'include',
    });
  } catch (err) {
    console.warn('[SW] refreshAccessToken network failure:', err && err.message);
    return { ok: false, reason: 'network' };
  }

  if (response.status === 401 || response.status === 403) {
    return { ok: false, reason: 'auth' };
  }
  if (!response.ok) {
    return { ok: false, reason: 'network' };
  }

  let body;
  try {
    const clonedResponse = response.clone();
    body = await clonedResponse.json();
  } catch {
    return { ok: false, reason: 'network' };
  }
  const accessToken = body?.data?.tokens?.accessToken;
  const csrfToken = body?.data?.csrfToken;
  if (typeof accessToken !== 'string' || !accessToken) {
    return { ok: false, reason: 'network' };
  }

  if (typeof csrfToken === 'string' && csrfToken) {
    void notifyClients({ type: 'SW_TOKEN_REFRESHED', csrfToken }).catch(() => {});
  }

  return { ok: true, accessToken, csrfToken: typeof csrfToken === 'string' ? csrfToken : null };
}

// إرسال عنصر واحد: sent | failed | still-offline | retryable-http | server-error.
async function replayOne(entry, hasRetriedAfterRefresh, freshCreds, refreshReason, lifecycleVersion = queueLifecycleVersion, inheritedLeaseId = null) {
  if (queueClearInFlight || lifecycleVersion !== queueLifecycleVersion) return 'still-offline';

  const leaseId = inheritedLeaseId || (typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const ownsLease = Boolean(inheritedLeaseId) || await claimQueuedEntry(entry.id, leaseId);
  if (!ownsLease) return 'lease-busy';
  const releaseLeaseOnReturn = !inheritedLeaseId;
  try {
    // Keep the lifecycle check inside try/finally so an interrupted replay always
    // attempts to release its processing lease, even if CLEAR_QUEUE races this write.
    if (queueClearInFlight || lifecycleVersion !== queueLifecycleVersion) return 'still-offline';

    if ((entry.needsCsrf || entry.needsAuth) && !freshCreds) {
      if (refreshReason === 'auth') {

        await notifyClients({
          type: 'QUEUE_NEEDS_RELOGIN',
          operationId: entry.operationId || null,
        });
      }
      return 'still-offline';
    }

    let sendHeaders = sanitizeQueueHeaders(entry.headers || {});

    if (typeof entry.operationId === 'string' && entry.operationId.trim()) {
      sendHeaders['x-offline-op-id'] = entry.operationId.trim().slice(0, 128);
    }
    if ((entry.needsCsrf || entry.needsAuth || isUnsafeMethod(entry.method)) && freshCreds) {
      sendHeaders = {
        ...sendHeaders,
        authorization: `Bearer ${freshCreds.accessToken}`,
        ...(freshCreds.csrfToken ? { 'x-csrf-token': freshCreds.csrfToken } : {}),
      };
    } else if (freshCreds && freshCreds.accessToken) {

      sendHeaders = {
        ...sendHeaders,
        authorization: `Bearer ${freshCreds.accessToken}`,
      };
    }
    if (queueClearInFlight || lifecycleVersion !== queueLifecycleVersion) return 'still-offline';
    // Defense-in-depth: re-check immediately before any network side effect.

    const queuedUrl = queuedEntryUrl(entry);
    if (!isTrustedQueueUrl(queuedUrl)) {
      const message = 'عنوان العملية غير مسموح به ولن تُرسل.';
      await markQueuedEntry(entry.id, { status: 'failed', lastError: { status: 400, message } });
      await notifyClients({ type: 'QUEUE_ITEM_FAILED', id: entry.id, url: queuedUrl, status: 400, message, operationId: entry.operationId || null });
      return 'failed';
    }

    const queuedOwner =
      entry.ownerUserId || decodeAccessTokenUserId(entry.headers?.authorization);
    const currentOwner = freshCreds ? decodeAccessTokenUserId(freshCreds.accessToken) : null;

    if (queuedOwner && !currentOwner) {
      if (refreshReason === 'auth') {
        await notifyClients({
          type: 'QUEUE_NEEDS_RELOGIN',
          operationId: entry.operationId || null,
          message: 'سجّل الدخول بالحساب الذي أنشأ العملية لمتابعة مزامنتها.',
        });
      }
      return 'still-offline';
    }

    if (isUnsafeMethod(entry.method) && currentOwner && !queuedOwner) {
      await markQueuedEntry(entry.id, {
        status: 'failed',
        needsRecovery: true,
        lastError: {
          status: 409,
          message: 'تعذّر التحقق من الحساب الذي أنشأ هذه العملية؛ لن تُرسل بجلسة حساب آخر.',
        },
      });
      await notifyClients({
        type: 'QUEUE_ITEM_FAILED',
        id: entry.id,
        url: queuedUrl,
        status: 409,
        message: 'تعذّر التحقق من الحساب الذي أنشأ هذه العملية؛ لن تُرسل بجلسة حساب آخر.',
        operationId: entry.operationId || null,
      });
      return 'failed';
    }
    if (entry.needsAuth && !queuedOwner) {
      await markQueuedEntry(entry.id, {
        status: 'failed',
        needsRecovery: true,
        lastError: {
          status: 409,
          message: 'عملية أوفلاين قديمة لا يمكن التحقق من الحساب الذي أنشأها. أعد تنفيذها من جديد.',
        },
      });
      await notifyClients({
        type: 'QUEUE_ITEM_FAILED',
        id: entry.id,
        url: queuedUrl,
        status: 409,
        message: 'عملية أوفلاين قديمة لا يمكن التحقق من الحساب الذي أنشأها. أعد تنفيذها من جديد.',
        operationId: entry.operationId || null,
      });
      return 'failed';
    }
    if (queuedOwner && currentOwner && queuedOwner !== currentOwner) {
      // Keep this as an explicit recovery case: the row must never be
      // replayed automatically with another user's credentials, but may be
      // retried after the original account signs back in.
      await markQueuedEntry(entry.id, {
        status: 'failed',
        needsRecovery: true,
        lastError: {
          status: 403,
          message: 'هذه العملية مرتبطة بحساب آخر. سجّل الدخول بالحساب الأصلي قبل إعادة المحاولة.',
        },
      });
      await notifyClients({
        type: 'QUEUE_ITEM_FAILED',
        id: entry.id,
        url: queuedUrl,
        status: 403,
        message: 'هذه العملية مرتبطة بحساب آخر. سجّل الدخول بالحساب الأصلي قبل إعادة المحاولة.',
        operationId: entry.operationId || null,
      });
      return 'failed';
    }
    const replayController = new AbortController();
    activeReplayControllers.add(replayController);
    let response;
    let replayTimeoutId;
    try {
      replayTimeoutId = setTimeout(() => {
        try { replayController.abort(new DOMException('Offline queue request timed out', 'TimeoutError')); }
        catch { replayController.abort(); }
      }, replayTimeoutMsFor(entry));
      response = await fetch(queuedUrl, {
        method: entry.method,
        headers: sendHeaders,
        body: entry.body ?? undefined,
        signal: replayController.signal,
        credentials: 'include',
      });
    } finally {
      if (replayTimeoutId !== undefined) clearTimeout(replayTimeoutId);
      activeReplayControllers.delete(replayController);
    }

    // A logout/account switch may have aborted the request; discard stale results.
    if (queueClearInFlight || lifecycleVersion !== queueLifecycleVersion) return 'still-offline';

    if (response.ok) {
      await deleteQueuedEntry(entry.id);
      await notifyClients({
        type: 'QUEUE_ITEM_SENT',
        id: entry.id,
        url: queuedUrl,
        operationId: entry.operationId || null,
      });
      return 'sent';
    }

    let csrfRejected = false;
    if (response.status === 403) {
      try {
        const body403 = await response.clone().json();
        csrfRejected = /csrf/i.test(String(body403?.message ?? ''));
      } catch {
        csrfRejected = false;
      }
    }

    if ((response.status === 401 || csrfRejected) && !hasRetriedAfterRefresh) {
      const fresh = await refreshAccessToken(queuedUrl);
      if (fresh && fresh.ok) {

        const updatedEntry = await getQueuedEntry(entry.id);
        if (updatedEntry) {

          return replayOne(updatedEntry, true, fresh, 'ok', lifecycleVersion, leaseId);
        }
      }

      if (!fresh || fresh.reason === 'network' || fresh.reason === 'page-priority') {
        return 'still-offline';
      }

    }

    if (csrfRejected) {
      return 'still-offline';
    }

    let message;
    try {
      const data = await response.clone().json();
      message = typeof data?.message === 'string' ? data.message : undefined;
    } catch {
      message = undefined;
    }

    const retryableHttp = [408, 425, 429, 502, 503, 504].includes(response.status);
    // These statuses describe unsupported functionality/protocol versions, not
    // temporary overload. Replaying the same mutation cannot fix them.
    const permanentServerError = [501, 505].includes(response.status);
    if (permanentServerError) {
      await markQueuedEntry(entry.id, {
        status: 'failed',
        lastError: { status: response.status, message },
        retryNotBefore: 0,
      });
      await notifyClients({
        type: 'QUEUE_ITEM_FAILED',
        id: entry.id,
        url: queuedUrl,
        status: response.status,
        message: message || 'الخادم لا يدعم هذه العملية أو إصدار البروتوكول؛ أوقفنا إعادة المحاولة التلقائية.',
        operationId: entry.operationId || null,
      });
      return 'failed';
    }

    if (retryableHttp) {
      const retryAfterRaw = response.headers.get('retry-after');
      let retryAfterMs = 0;
      if (retryAfterRaw) {
        const seconds = Number(retryAfterRaw);
        if (Number.isFinite(seconds)) {
          retryAfterMs = Math.max(0, seconds * 1000);
        } else {
          const dateMs = Date.parse(retryAfterRaw);
          if (Number.isFinite(dateMs)) retryAfterMs = Math.max(0, dateMs - Date.now());
        }
      }
      await markQueuedEntry(entry.id, {
        lastError: { status: response.status, message },
        ...(retryAfterMs > 0 ? { retryNotBefore: Date.now() + Math.min(retryAfterMs, 15 * 60_000) } : {}),
      });
      return 'retryable-http';
    }

    if (response.status >= 400 && response.status < 500) {
      await markQueuedEntry(entry.id, {
        status: 'failed',
        lastError: { status: response.status, message },
      });
      await notifyClients({
        type: 'QUEUE_ITEM_FAILED',
        id: entry.id,
        url: queuedUrl,
        status: response.status,
        message,
        operationId: entry.operationId || null,
      });
      return 'failed';
    }

    return 'server-error';
  } catch {

    return 'still-offline';
  } finally {
    if (releaseLeaseOnReturn) {
      try { await releaseQueuedEntryLease(entry.id, leaseId); } catch { /* a later lease expiry recovers the row */ }
    }
  }
}

function inferQueuePriority(url, method) {
  const u = String(url || '').toLowerCase();
  const m = String(method || 'POST').toUpperCase();
  if (
    u.includes('/messages') ||
    u.includes('/conversations') ||
    u.includes('/auth/') ||
    u.includes('/payments') ||
    u.includes('/checkout')
  ) {
    return 'critical';
  }
  if (
    u.includes('/analytics') ||
    u.includes('/views') ||
    u.includes('/presence') ||
    u.includes('/heartbeat') ||
    m === 'GET' ||
    m === 'HEAD'
  ) {
    return 'low';
  }
  return 'normal';
}

function queuePriorityRank(p) {
  if (p === 'critical') return 0;
  if (p === 'normal') return 1;
  return 2;
}

function isBatchableAnalyticsUrl(url) {
  return String(url || '').includes('/analytics/events');
}

async function tryCoalesceAnalyticsEntry(entry) {
  if (!isBatchableAnalyticsUrl(queuedEntryUrl(entry)) || entry.method !== 'POST') return false;
  if (!entry.body) return false;

  let newEvents;
  try {
    const text =
      typeof entry.body === 'string'
        ? entry.body
        : await new Response(entry.body).text();
    const parsed = JSON.parse(text);
    newEvents = Array.isArray(parsed?.events) ? parsed.events : Array.isArray(parsed) ? parsed : null;
    if (!newEvents || newEvents.length === 0) return false;
  } catch {
    return false;
  }

  const all = await getAllQueuedEntries();
  const existing = all.find(
    (e) =>
      e.status !== 'failed' && e.status !== 'cancelled' &&
      e.method === 'POST' &&
      isBatchableAnalyticsUrl(queuedEntryUrl(e)),
  );
  if (!existing) return false;

  try {
    const oldText =
      typeof existing.body === 'string'
        ? existing.body
        : existing.body
          ? await new Response(existing.body).text()
          : '{}';
    const oldParsed = JSON.parse(oldText || '{}');
    const oldEvents = Array.isArray(oldParsed?.events)
      ? oldParsed.events
      : Array.isArray(oldParsed)
        ? oldParsed
        : [];

    const MAX_ANALYTICS_EVENTS = 20;
    if (oldEvents.length + newEvents.length > MAX_ANALYTICS_EVENTS) {
      return false;
    }
    const merged = [...oldEvents, ...newEvents];
    const newBody = JSON.stringify(
      oldParsed && !Array.isArray(oldParsed) && typeof oldParsed === 'object'
        ? { ...oldParsed, events: merged }
        : { events: merged },
    );
    await markQueuedEntry(existing.id, {
      body: newBody,
      queuedAt: existing.queuedAt,

      priority: existing.priority || 'low',
    });
    return true;
  } catch {
    return false;
  }
}

function getQueueConversationId(entry) {
  if (typeof entry?.conversationId === 'string' && entry.conversationId) return entry.conversationId;
  try {
    const path = new URL(queuedEntryUrl(entry), self.location.origin).pathname;
    const match = path.match(/(?:^|\/)conversations\/([^/]+)\/messages(?:\/|$)/i);
    return match ? decodeURIComponent(match[1]) : null;
  } catch {
    return null;
  }
}

function isOrderSensitiveQueueEntry(entry) {
  try {
    const path = new URL(queuedEntryUrl(entry), self.location.origin).pathname;
    return /\/(?:messages|chat)(?:\/|$)/i.test(path);
  } catch {
    return false;
  }
}

function getQueueOrderGroup(entry) {
  if (!isOrderSensitiveQueueEntry(entry)) return null;
  const conversationId = getQueueConversationId(entry);
  return conversationId ? `conversation:${conversationId}` : 'conversation:unscoped';
}

let replayQueueInFlight = false;
let queueClearInFlight = false;
let queueClearDepth = 0;

let queueLifecycleVersion = 0;
const activeReplayControllers = new Set();

const QUEUE_PROCESSING_LEASE_MS = 2 * 60_000;
// Bound each replay request so a half-open mobile connection cannot hold the queue lease indefinitely.
const QUEUE_REQUEST_TIMEOUT_MS = 15_000;
// FIX WEAK-NET-REPLAY-01: المهلة الثابتة 15s كانت تُجهض كل إعادة إرسال لطلب
// فيه صور (حتى 6MB) على اتصال 2G/3G، فيبقى الطلب يُعاد ولا يكتمل أبدًا.
// المهلة الآن = أساس حسب مستوى الشبكة + زمن يتناسب مع حجم الجسم، وسقفها أقل
// من QUEUE_PROCESSING_LEASE_MS حتى لا ينتهي القفل أثناء الإرسال.
const QUEUE_REQUEST_TIMEOUT_MAX_MS = 100_000;
const QUEUE_BASE_TIMEOUT_BY_TIER = {
  'very-slow': 30_000,
  slow: 22_000,
  unknown: QUEUE_REQUEST_TIMEOUT_MS,
  normal: QUEUE_REQUEST_TIMEOUT_MS,
  fast: QUEUE_REQUEST_TIMEOUT_MS,
};
// أدنى معدل رفع نفترضه (بايت/ثانية) لكل مستوى شبكة.
const QUEUE_MIN_UPLOAD_BPS_BY_TIER = {
  'very-slow': 12 * 1024,
  slow: 25 * 1024,
  unknown: 40 * 1024,
  normal: 60 * 1024,
  fast: 120 * 1024,
};
let queueNetworkTier = 'unknown';
function replayTimeoutMsFor(entry) {
  const tier = Object.prototype.hasOwnProperty.call(QUEUE_BASE_TIMEOUT_BY_TIER, queueNetworkTier)
    ? queueNetworkTier
    : 'unknown';
  const base = QUEUE_BASE_TIMEOUT_BY_TIER[tier];
  const bodyBytes = entry && entry.body && Number.isFinite(entry.body.size) ? entry.body.size : 0;
  if (!(bodyBytes > 0)) return base;
  const transferMs = Math.ceil((bodyBytes / QUEUE_MIN_UPLOAD_BPS_BY_TIER[tier]) * 1000);
  return Math.min(QUEUE_REQUEST_TIMEOUT_MAX_MS, Math.max(base, base + transferMs));
}
function hasActiveProcessingLease(entry, now = Date.now()) {
  if (!entry?.processing) return false;
  const startedAt = entry.processingStartedAt;
  return Number.isFinite(startedAt) && startedAt > 0 && now >= startedAt &&
    now - startedAt < QUEUE_PROCESSING_LEASE_MS;
}

async function replayQueue() {
  if (queueClearInFlight || replayQueueInFlight) return;
  replayQueueInFlight = true;
  const lifecycleVersion = queueLifecycleVersion;
  const startedAt = Date.now();
  try {

    try {
      await notifyClients({ type: 'QUEUE_DRAIN_STARTED', startedAt });
    } catch (notifyError) {
      console.warn('[SW] Unable to notify queue drain start:', notifyError);
    }
    const result = await replayQueueImpl(lifecycleVersion);
    try {
      await notifyClients({
        type: 'QUEUE_DRAIN_FINISHED',
        startedAt,
        durationMs: Date.now() - startedAt,
        processed: result?.processed ?? 0,
        sent: result?.sent ?? 0,
        failed: result?.failed ?? 0,
        stillOffline: Boolean(result?.stillOffline),
      });
    } catch (notifyError) {
      console.warn('[SW] Unable to notify queue drain completion:', notifyError);
    }
  } catch (drainError) {

    console.warn('[SW] Queue drain failed; a later sync may retry:', drainError);
    try {
      await notifyClients({ type: 'QUEUE_DRAIN_FAILED', message: 'تعذر إكمال المزامنة؛ ستتم المحاولة لاحقًا.' });
    } catch {   }
  } finally {
    replayQueueInFlight = false;
  }
}

// ترتيب بالأولوية، حد لكل دورة، تراجع تصاعدي، وبقاء ترتيب الرسائل.
async function replayQueueImpl(lifecycleVersion = queueLifecycleVersion) {
  const metrics = { processed: 0, sent: 0, failed: 0, stillOffline: false };

  if (queueClearInFlight || lifecycleVersion !== queueLifecycleVersion) return metrics;

  let entries;
  try {
    entries = await getAllQueuedEntries();
  } catch {
    return metrics;
  }

  if (queueClearInFlight || lifecycleVersion !== queueLifecycleVersion) return metrics;

  let freshCreds = null;

  let refreshReason = null;
  // An entry protected by a live processing lease belongs to another
  // in-flight replay. Do not refresh credentials solely for work this
  // drain must skip; doing so adds network traffic and can race the active
  // replay's own refresh/retry sequence.
  const anyNeedsCsrf = entries.some(
    (e) =>
      e.status !== 'failed' && e.status !== 'cancelled' &&
      !hasActiveProcessingLease(e) &&
      (e.needsCsrf || e.needsAuth || isUnsafeMethod(e.method)),
  );
  if (anyNeedsCsrf && !(typeof navigator !== 'undefined' && navigator.onLine === false)) {
    const refreshSample = entries.find((entry) =>
      entry.status !== 'failed' && entry.status !== 'cancelled' &&
      !hasActiveProcessingLease(entry) &&
      (entry.needsCsrf || entry.needsAuth || isUnsafeMethod(entry.method))
    ) || entries[0];
    const r = await refreshAccessToken(queuedEntryUrl(refreshSample));
    if (queueClearInFlight || lifecycleVersion !== queueLifecycleVersion) return metrics;
    if (r && r.ok) {
      freshCreds = r;
    } else {
      refreshReason = r?.reason ?? 'network';
    }
  }

  const trulyOffline =
    typeof navigator !== 'undefined' && navigator.onLine === false;

  entries = entries.slice().sort((a, b) => {
    const ra = queuePriorityRank(a.priority || inferQueuePriority(queuedEntryUrl(a), a.method));
    const rb = queuePriorityRank(b.priority || inferQueuePriority(queuedEntryUrl(b), b.method));
    if (ra !== rb) return ra - rb;
    return (a.queuedAt || 0) - (b.queuedAt || 0);
  });

  const maxDrainEntries = Math.max(4, Math.min(12, queueConcurrencyHint * 4));
  let processedEntries = 0;

  for (const entry of entries) {
    if (queueClearInFlight || lifecycleVersion !== queueLifecycleVersion) break;
    if (processedEntries >= maxDrainEntries) break;
    if (entry.status === 'failed' || entry.status === 'cancelled') continue;

    // Do not let priority sorting make a later chat/message mutation overtake
    // an earlier outstanding one. This guard also respects an earlier live
    // processing lease owned by another drain/worker.
    const orderGroup = getQueueOrderGroup(entry);
    if (orderGroup) {
      const entryQueuedAt = typeof entry.queuedAt === 'number' ? entry.queuedAt : 0;
      const hasEarlierOutstandingOrderedEntry = entries.some((candidate) => {
        if (candidate.id === entry.id) return false;
        if (candidate.status === 'failed' || candidate.status === 'cancelled') return false;
        if (getQueueOrderGroup(candidate) !== orderGroup) return false;
        const candidateQueuedAt = typeof candidate.queuedAt === 'number' ? candidate.queuedAt : 0;
        return candidateQueuedAt < entryQueuedAt ||
          (candidateQueuedAt === entryQueuedAt && candidate.id < entry.id);
      });
      if (hasEarlierOutstandingOrderedEntry) continue;
    }

    if (hasActiveProcessingLease(entry)) continue;
    // Expired/legacy leases are reclaimed atomically inside replayOne's claim
    // transaction; never clear a lease based on this stale queue snapshot.

    const now = Date.now();
    const lastAttemptAt =
      typeof entry.lastAttemptAt === 'number' ? entry.lastAttemptAt : 0;
    const retries = typeof entry.retryCount === 'number' ? entry.retryCount : 0;
    const minGap = Math.min(
      queueRetryMinGapMs * Math.pow(2, Math.max(0, retries - 1)),
      5 * 60_000,
    );
    const tooSoon = lastAttemptAt > 0 && now - lastAttemptAt < minGap;
    const retryNotBefore = typeof entry.retryNotBefore === 'number' ? entry.retryNotBefore : 0;
    const retryAfterGate = retryNotBefore > now;

    if (tooSoon || retryAfterGate) {
      if (trulyOffline) break;
      continue;
    }

    const result = await replayOne(entry, false, freshCreds, refreshReason, lifecycleVersion);
    if (result === 'lease-busy') continue;
    processedEntries += 1;
    metrics.processed += 1;

    if (result === 'sent' || result === 'failed') {
      if (result === 'sent') metrics.sent += 1;
      else metrics.failed += 1;
      continue;
    }

    const entryOwner =
      entry.ownerUserId || decodeAccessTokenUserId(entry.headers?.authorization);
    const sessionIdentityUnverified =
      Boolean(entryOwner) && (!freshCreds || !decodeAccessTokenUserId(freshCreds.accessToken));
    const deferRetryCount =
      result === 'still-offline' &&
      (refreshReason === 'page-priority' ||
        refreshReason === 'network' ||
        sessionIdentityUnverified ||
        ((entry.needsCsrf || entry.needsAuth) && !freshCreds));

    if (deferRetryCount) {
      await markQueuedEntry(entry.id, {
        lastAttemptAt: now,
        lastSoftError: result,
        processing: false,
      });
      // A failed fetch is evidence that this drain cannot currently reach
      // the origin, even when navigator.onLine still reports true. Stop here
      // instead of issuing more requests that are likely to fail as well.
      if (trulyOffline || result === 'still-offline') metrics.stillOffline = true;
      if (trulyOffline || result === 'still-offline') break;
      continue;
    }

    const nextRetries = retries + 1;
    const isServer = result === 'server-error' || result === 'retryable-http';
    const limit = isServer ? MAX_QUEUE_SERVER_RETRIES : MAX_QUEUE_RETRIES;

    if (nextRetries >= limit) {
      metrics.failed += 1;
      await markQueuedEntry(entry.id, {
        status: 'failed',
        retryCount: nextRetries,
        lastAttemptAt: now,
        lastError: {
          status: isServer ? (entry.lastError?.status ?? 500) : 0,
          message: isServer
            ? 'فشل الطلب بعد عدة محاولات — أعد المحاولة يدويًا أو احذف العملية'
            : 'تعذّر الإرسال بعد عدة محاولات — أعد المحاولة يدويًا أو احذف الطلب',
        },
        retryNotBefore: 0,
      });
      await notifyClients({
        type: 'QUEUE_ITEM_FAILED',
        id: entry.id,
        url: queuedUrl,
        status: isServer ? 500 : 0,
        message: isServer
          ? 'فشل السيرفر بعد عدة محاولات'
          : 'تعذّر الإرسال بعد عدة محاولات',
        operationId: entry.operationId || null,
      });
      continue;
    }

    await markQueuedEntry(entry.id, {
      retryCount: nextRetries,
      lastAttemptAt: now,
      lastSoftError: result,

      ...(result === 'retryable-http' ? {} : { retryNotBefore: 0 }),
    });

    if (trulyOffline || result === 'still-offline') {
      metrics.stillOffline = true;
      break;
    }


  }

  await notifyClients({ type: 'QUEUE_REPLAYED' });
  return metrics;
}

function isAnalyticsBeacon(url) {
  return url.pathname === '/api/v1/analytics/events';
}

// قائمة بيضاء لعمليات الكتابة التي يجوز تأجيلها.
function isOfflineMutationQueueAllowed(request) {
  try {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = String(request.method || 'POST').toUpperCase();
    if (!path.startsWith('/api/v1/')) return false;
    if (/\/(auth|payments|checkout|appointments)(?:\/|$)/i.test(path)) return false;
    if (/\/(analytics|presence|heartbeat|csrf)(?:\/|$)/i.test(path)) return false;

    if (/\/favorites(?:\/|$)/i.test(path)) return false;
    const opId = request.headers.get('x-offline-op-id');
    if (/\/(messages|conversations)\/[^/]+\/messages(?:\/(?:image|file|audio))?$/i.test(path)) return Boolean(opId);
    if (/\/sales$/i.test(path)) return method === 'POST' && Boolean(opId);

    if (/\/(ads|products|service-listings|requests|service-requests)$/i.test(path)) {
      return method === 'POST' && Boolean(opId);
    }
    return false;
  } catch { return false; }
}

// أونلاين: تمرير مباشر. فشل الشبكة: حفظ في الطابور والرد 202.
async function handleMutation(request) {

  if (!isOfflineMutationQueueAllowed(request)) return fetch(request);

  const enqueueLifecycleVersion = queueLifecycleVersion;

  try {
    const beaconUrl = new URL(request.url);
    if (isAnalyticsBeacon(beaconUrl)) {
      try {
        return await fetch(request);
      } catch {
        return Response.error();
      }
    }
  } catch {

  }

  try {
    const presenceUrl = new URL(request.url);
    if (presenceUrl.pathname.endsWith('/users/me/presence')) {

      return fetch(request);
    }
  } catch {

  }

  const isOffline =
    typeof navigator !== 'undefined' && navigator.onLine === false;
  const requestForQueue = request.clone();
  try {
    return await fetch(request);
  } catch {

    let body = null;
    try {
      const blob = await requestForQueue.blob();
      body = blob.size > 0 ? blob : null;
    } catch (blobErr) {
      console.warn('[SW] queue body read failed:', blobErr && blobErr.message);
      body = null;
    }

    if (body && body.size > MAX_QUEUE_BODY_BYTES) {
      console.warn('[SW] body too large for offline queue:', body.size);
      return new Response(
        JSON.stringify({
          queued: false,
          code: 'QUEUE_BODY_TOO_LARGE',
          message:
            'حجم المرفقات يتجاوز حد الحفظ دون اتصال؛ لم تُحفظ هذه العملية. اتصل بالإنترنت وأعد المحاولة.',
        }),
        { status: 503, headers: { 'Content-Type': 'application/json' } },
      );
    }

    const headers = {};
    let ownerUserId = null;

    let needsCsrf = false;

    let needsAuth = false;
    requestForQueue.headers.forEach((value, key) => {
      const lower = key.toLowerCase();
      if (lower === 'x-csrf-token') {
        needsCsrf = true;
        return;
      }
      if (lower === 'authorization') {
        needsAuth = true;
        ownerUserId = decodeAccessTokenUserId(value);
        return;
      }

      if (QUEUE_STRIP_HEADERS.has(lower)) return;
      headers[key] = value;
    });

    const operationId = String(
      headers['x-offline-op-id'] || headers['X-Offline-Op-Id'] || createOfflineOperationId(),
    ).trim().slice(0, 128);

    headers['x-offline-op-id'] = operationId;

    try {
      const priority = inferQueuePriority(requestForQueue.url, requestForQueue.method);
      if (queueClearInFlight || enqueueLifecycleVersion !== queueLifecycleVersion) {
        return new Response(
          JSON.stringify({
            queued: false,
            code: 'QUEUE_SESSION_CHANGED',
            message: 'تغيّرت الجلسة أثناء حفظ العملية؛ لم تُحفظ لإعادة الإرسال بحساب آخر.',
          }),
          { status: 409, headers: { 'Content-Type': 'application/json' } },
        );
      }

      const entry = {
        url: requestForQueue.url,
        method: requestForQueue.method,
        headers,
        body,
        queuedAt: Date.now(),
        operationId,
        conversationId: getQueueConversationId({ url: requestForQueue.url }),
        priority,
        needsCsrf,
        needsAuth,
        ownerUserId,
        retryCount: 0,
      };

      const coalesced = await tryCoalesceAnalyticsEntry(entry);
      if (!coalesced) {
        await queueRequestEntry(entry, enqueueLifecycleVersion);
      }
    } catch (storeErr) {

      const lifecycleChanged =
        storeErr?.code === 'QUEUE_LIFECYCLE_CHANGED' ||
        queueClearInFlight || enqueueLifecycleVersion !== queueLifecycleVersion;
      console.warn('[SW] queueRequestEntry failed:', storeErr && storeErr.message);
      const storageQuotaExceeded = storeErr?.name === 'QuotaExceededError' || storeErr?.name === 'NS_ERROR_DOM_QUOTA_REACHED';
      return new Response(
        JSON.stringify({
          queued: false,
          code: lifecycleChanged ? 'QUEUE_SESSION_CHANGED' : storeErr?.code === 'QUEUE_LIMIT_EXCEEDED' ? 'QUEUE_LIMIT_EXCEEDED' : storeErr?.code === 'QUEUE_OPERATION_ID_CONFLICT' ? 'QUEUE_OPERATION_ID_CONFLICT' : 'QUEUE_STORE_FAILED',
          reason: storageQuotaExceeded ? 'quota' : undefined,
          message: lifecycleChanged
            ? 'تغيّرت الجلسة أثناء حفظ العملية؛ لم تُحفظ لإعادة الإرسال بحساب آخر.'
            : storeErr?.code === 'QUEUE_OPERATION_ID_CONFLICT'
              ? 'معرّف العملية مستخدم لطلب مختلف؛ أعد تنفيذ العملية.'
              : storeErr?.code === 'QUEUE_LIMIT_EXCEEDED'
              ? 'وصل طابور الأوفلاين إلى حد التخزين الآمن. أرسل العمليات المعلّقة أو احذف العناصر الفاشلة قبل إضافة عمليات جديدة.'
              : storageQuotaExceeded
                ? 'مساحة التخزين على الجهاز ممتلئة؛ لم تُحفظ هذه العملية. اتصل بالإنترنت لمزامنة البيانات وحرّر مساحة ثم أعد المحاولة.'
                : 'تعذّر حفظ العملية في طابور الأوفلاين — لم يتم تأكيد حفظها محليًا؛ تحقق من المساحة ثم أعد المحاولة.',
        }),
        { status: lifecycleChanged ? 409 : 503, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (self.registration && self.registration.sync) {
      try {
        await self.registration.sync.register(SYNC_TAG);
      } catch {

      }
    }

    return new Response(
      JSON.stringify({
        queued: true,
        message: isOffline
          ? 'لا يوجد اتصال — سيُعاد إرسال العملية تلقائيًا عند عودة الاتصال.'
          : 'تعذّر إرسال الطلب — سيُعاد المحاولة تلقائيًا.',
      }),
      { status: 202, headers: { 'Content-Type': 'application/json' } },
    );
  }
}

// تخزين /offline وملفاتها مسبقًا.
self.addEventListener('install', (event) => {

  event.waitUntil(
    (async () => {
      try {
        const cache = await caches.open(STATIC_CACHE);
        const response = await withNetworkTimeout(
          fetch(OFFLINE_URL, { credentials: 'same-origin' }),
          NETWORK_TIMEOUT_MS,
        );

        if (!response.ok || !isSameOriginResponse(response)) return;
        await cache.put(OFFLINE_URL, response.clone());

        const html = await response.clone().text();
        const assetUrls = Array.from(
          html.matchAll(/(?:src|href)=["'](\/_next\/static\/[^"']+\.(?:js|css|woff|woff2|ttf|eot))(?:\?[^"']*)?["']/g),
        )
          .map((match) => match[1])
          .filter((_url) => Boolean(_url));

        await Promise.allSettled(
          assetUrls.map(async (assetUrl) => {
            try {
              const assetResponse = await withNetworkTimeout(
                fetch(assetUrl, { credentials: 'same-origin' }),
                NETWORK_TIMEOUT_MS,
              );
              const assetType = (assetResponse.headers.get('content-type') || '').toLowerCase();

              if (assetResponse.ok && isSameOriginResponse(assetResponse) && !assetType.includes('text/html')) {
                await cache.put(assetUrl, assetResponse.clone());
              }
            } catch {

            }
          }),
        );
      } catch {

      }
    })(),
  );

});

// حذف كاشات market-* القديمة بعد ترحيل البيانات.
self.addEventListener('activate', (event) => {
  const currentCaches = [
    STATIC_CACHE,
    IMAGE_CACHE,
    API_CACHE,
    CORE_CACHE,
    SAVED_ADS_CACHE,
    PERSONAL_SHELL_CACHE,

    'market-auto-read-ads',
    SW_META_CACHE,
  ];
  event.waitUntil(
    (async () => {
      const cacheNames = await caches.keys();

      await migrateDataCaches(cacheNames);
      // Preserve recent, safe visited-page shells and their hashed chunks before old versions are deleted.
      await migrateShellCaches(cacheNames);
      await Promise.all(
        cacheNames
          .filter((name) =>
            name.startsWith('market-') &&
            !currentCaches.includes(name) &&
            !name.startsWith(USER_DATA_CACHE_PREFIX),
          )
          .map((name) => caches.delete(name)),
      );

      try {
        const staticCache = await caches.open(STATIC_CACHE);
        const keys = await staticCache.keys();
        const authPathPrefixes = ['/login', '/register', '/forgot-password', '/reset-password'];
        await Promise.all(
          keys
            .filter((req) => {
              try {
                const p = new URL(req.url).pathname;
                return authPathPrefixes.some((prefix) => p === prefix || p.startsWith(`${prefix}/`));
              } catch {
                return false;
              }
            })
            .map((req) => staticCache.delete(req)),
        );
      } catch {

      }

      await Promise.all([
        normalizeExistingHtmlCache(STATIC_CACHE),
        normalizeExistingHtmlCache(PERSONAL_SHELL_CACHE),
      ]);
      await self.clients.claim();
      retryPendingShells().catch(() => {});
    })(),
  );
});

// Save a page only after the App Router confirms that navigation committed.
// This also covers Link prefetch: Next may reuse a prefetched Flight payload and
// make no RSC request at click time, so request interception alone misses visits.
async function cacheVisitedPageFromClient(rawUrl) {
  if (self.navigator?.onLine === false || typeof rawUrl !== 'string' || !rawUrl) return 'skipped';
  let parsed;
  try { parsed = new URL(rawUrl, self.location.origin); } catch { return 'skipped'; }
  if (parsed.origin !== self.location.origin) return 'skipped';
  if (parsed.pathname === '/api' || parsed.pathname.startsWith('/api/') ||
      parsed.pathname.startsWith('/_next/') || isAuthPage(parsed) || isNeverCache(parsed)) return 'skipped';

  const target = canonicalDocumentUrl(parsed);
  const protectedPage = isProtectedPage(target);
  const personal = protectedPage && isPersonalShellRoute(target);
  // Public shells are shared; only explicitly-approved personal shell routes
  // may enter the per-session cache. Admin/edit/private routes are never saved.
  if (protectedPage && !personal) return 'skipped';

  const cacheName = personal ? PERSONAL_SHELL_CACHE : STATIC_CACHE;
  const cache = await caches.open(cacheName);
  const cacheKey = HUB_PATHS.has(target.pathname) ? target.pathname : target.href;
  const existing = await cache.match(cacheKey);
  const source = existing?.headers.get('X-SW-Cache-Source') || '';
  if (existing && (source === 'visit' || source === 'visit-recovery') &&
      await verifyCachedChunks(existing, await caches.open(STATIC_CACHE))) {
    return 'already-saved';
  }
  return cacheVisitedDocumentShell(target, cache, undefined, cacheName);
}

// A new frontend build was detected by the page (build-id.json changed). Cached
// HTML document shells still point at the previous build's chunks and are served
// cache-first, so the old UI keeps showing. Drop ONLY the HTML shells; static
// chunks, images and API data stay, so pages visited before still work offline
// after their next online visit re-saves the shell.
async function dropCachedHtmlShells() {
  let dropped = 0;
  for (const cacheName of [STATIC_CACHE, PERSONAL_SHELL_CACHE]) {
    const cache = await caches.open(cacheName);
    const keys = await cache.keys();
    for (const key of keys) {
      const keyUrl = new URL(key.url);
      if (keyUrl.pathname.startsWith('/_next/')) continue;
      const cached = await cache.match(key);
      const contentType = (cached && cached.headers.get('content-type') || '').toLowerCase();
      if (!contentType.includes('text/html')) continue;
      if (await cache.delete(key)) dropped += 1;
    }
  }
  lastShellRefreshAt.clear();
  return dropped;
}

// أوامر من الصفحة: تحديث، مسح كاش، طابور.
self.addEventListener('message', (event) => {
  const type = event.data && event.data.type;

  if (type === 'RETRY_PENDING_SHELLS') {
    event.waitUntil(retryPendingShells());
    return;
  }

  if (type === 'BUILD_CHANGED_DROP_SHELLS') {
    event.waitUntil(dropCachedHtmlShells().catch(() => 0));
    return;
  }

  if (type === 'CACHE_VISITED_PAGE') {
    event.waitUntil(cacheVisitedPageFromClient(event.data?.url ?? event.data?._url).catch(() => 'failed'));
    return;
  }

  if (type === 'GET_SW_STATUS') {
    const status = {
      type: 'SW_STATUS',
      cacheVersion: CACHE_VERSION,
      state: self.registration?.active ? 'active' : 'running',
      timestamp: Date.now(),
    };

    const replyPort = event.ports && event.ports[0];
    if (replyPort) replyPort.postMessage(status);
    else if (event.source && typeof event.source.postMessage === 'function') {
      event.source.postMessage(status);
    }
    return;
  }

  if (type === 'SKIP_WAITING') {
    self.skipWaiting();
    return;
  }

  if (type === 'INVALIDATE_API_CACHE') {
    const prefixes = Array.isArray(event.data?.prefixes)
      ? event.data.prefixes.filter((value) => typeof value === 'string' && value.startsWith('/'))
      : [];
    const domains = Array.isArray(event.data?.domains)
      ? event.data.domains.filter((value) => typeof value === 'string')
      : [];

    const replyPort = event.ports && event.ports[0];
    const requestId = typeof event.data?.requestId === 'string' ? event.data.requestId : null;
    const acknowledge = (ok, deleted = 0) => {
      if (replyPort) replyPort.postMessage({
        type: ok ? 'INVALIDATE_API_CACHE_DONE' : 'INVALIDATE_API_CACHE_FAILED',
        requestId,
        deleted,
      });
    };
    if (prefixes.length === 0 && domains.length === 0) {
      acknowledge(true, 0);
      return;
    }

    const contractPrefixes = domains.length && self.MARKET_CACHE_CONTRACT?.invalidation
      ? self.MARKET_CACHE_CONTRACT.invalidation
          .filter((rule) => Array.isArray(rule.domains) && rule.domains.some((domain) => domains.includes(domain)))
          .flatMap((rule) => Array.isArray(rule.prefixes) ? rule.prefixes : [])
      : [];
    const effectivePrefixes = [...new Set([...prefixes, ...contractPrefixes])];

    const matchesPrefix = (request) => {
      try {
        const pathname = new URL(request.url).pathname;
        return effectivePrefixes.some((prefix) =>
          pathname === prefix || pathname.startsWith(`${prefix}/`) || pathname.startsWith(`${prefix}?`),
        );
      } catch {
        return false;
      }
    };

    event.waitUntil((async () => {
      try {
        const cacheNames = await caches.keys();
        const targetNames = cacheNames.filter((name) =>
          name === API_CACHE ||
          name.startsWith(USER_DATA_CACHE_PREFIX),
        );
        let deleted = 0;
        await Promise.all(targetNames.map(async (name) => {
          const cache = await caches.open(name);
          const keys = await cache.keys();
          const results = await Promise.all(keys.filter(matchesPrefix).map((request) => cache.delete(request)));
          deleted += results.filter(Boolean).length;
        }));
        acknowledge(true, deleted);
      } catch (error) {
        acknowledge(false, 0);
        throw error;
      }
    })());
    return;
  }

  if (type === 'TRIM_DISPOSABLE_CACHES') {

    event.waitUntil((async () => {
      const ratio = await storagePressureRatio();
      const factor = ratio != null && ratio >= 0.95 ? 0.25 : 0.5;
      await Promise.all([
        trimCache(API_CACHE, Math.max(10, Math.floor(MAX_API_ENTRIES * factor))),
        trimCache(IMAGE_CACHE, Math.max(10, Math.floor(MAX_IMAGE_ENTRIES * factor))),
      ]);

      try { await caches.delete('market-auto-read-ads'); } catch (_) {}
    })());
    return;
  }

  if (type === 'CLEAR_API_CACHE') {

    event.waitUntil(Promise.all([
      caches.delete(API_CACHE),
      caches.delete(PERSONAL_SHELL_CACHE),
      caches.keys().then((names) =>
        Promise.all(names.filter((name) => name.startsWith(USER_DATA_CACHE_PREFIX)).map((name) => caches.delete(name))),
      ),
      forgetLastUserId(),
    ]));
    return;
  }

  if (type === 'NETWORK_POLICY_UPDATE') {
    const tier = String(event.data?.tier || 'unknown');
    const allowed = new Set(['offline', 'very-slow', 'slow', 'normal', 'fast', 'unknown']);
    if (allowed.has(tier)) {
      const gaps = {
        offline: 60_000,
        'very-slow': 60_000,
        slow: 45_000,
        normal: 30_000,
        fast: 15_000,
        unknown: 30_000,
      };
      queueRetryMinGapMs = gaps[tier] || QUEUE_RETRY_MIN_GAP_MS;
      queueNetworkTier = tier;
      const requestedConcurrency = Number(event.data?.queueConcurrency);
      queueConcurrencyHint = Number.isFinite(requestedConcurrency)
        ? Math.max(1, Math.min(3, Math.floor(requestedConcurrency)))
        : 1;
    }
    return;
  }

  if (type === 'REPLAY_QUEUE_NOW') {
    event.waitUntil(replayQueue());
  }

  if (type === 'CLEAR_QUEUE') {
    event.waitUntil(
      (async () => {

        queueClearDepth += 1;
        queueLifecycleVersion += 1;
        queueClearInFlight = true;
        // Abort mutations currently in flight only after fencing all older replay work.

        activeReplayControllers.forEach((controller) => {
          try { controller.abort(); } catch {}
        });
        try {
          const all = await getAllQueuedEntries();
          for (const entry of all) {
            await deleteQueuedEntry(entry.id);
          }
          await notifyClients({ type: 'QUEUE_CLEARED' });
        } catch (err) {
          console.warn('[SW] CLEAR_QUEUE failed:', err);
          await notifyClients({ type: 'QUEUE_CLEAR_FAILED' });
        } finally {

          queueClearDepth = Math.max(0, queueClearDepth - 1);
          if (queueClearDepth === 0) queueClearInFlight = false;
        }
      })(),
    );
  }

  if (type === 'RETRY_QUEUE_ITEM' && event.data.id != null) {
    event.waitUntil(
      (async () => {
        const entry = await getQueuedEntry(event.data.id);
        if (!entry) return;
        if (!entry.ownerUserId || event.data.ownerUserId !== entry.ownerUserId) return;

        if (hasActiveProcessingLease(entry)) return;
        if (entry.processing) {

          await markQueuedEntry(entry.id, { processing: false, processingStartedAt: null });
          entry.processing = false;
          entry.processingStartedAt = null;
        }

        const canRetry = entry.status === 'failed' || entry.status === 'cancelled';
        if (canRetry) {
          await markQueuedEntry(entry.id, { status: 'pending', retryCount: 0, lastAttemptAt: 0, retryNotBefore: 0, lastSoftError: undefined, lastError: undefined });

          await notifyClients({ type: 'QUEUE_REPLAYED', id: entry.id });
        }

        if (replayQueueInFlight) {

          await notifyClients({ type: 'QUEUE_REPLAYED' });
          return;
        }

        await replayQueue();
        await notifyClients({ type: 'QUEUE_REPLAYED' });
      })(),
    );
  }

  if (type === 'CANCEL_QUEUE_ITEM' && event.data.id != null) {
    event.waitUntil(
      (async () => {
        const entry = await getQueuedEntry(event.data.id);
        if (!entry || !entry.ownerUserId || event.data.ownerUserId !== entry.ownerUserId) return;

        if (hasActiveProcessingLease(entry)) {
          await notifyClients({
            type: 'QUEUE_CANCEL_REJECTED',
            id: event.data.id,
            reason: 'processing',
          });
          return;
        }
        if (entry.processing) {

          await markQueuedEntry(entry.id, { processing: false, processingStartedAt: null });
        }
        await markQueuedEntry(event.data.id, { status: 'cancelled' });
        await notifyClients({
          type: 'QUEUE_ITEM_CANCELLED',
          id: event.data.id,
          operationId: entry.operationId || null,
        });
      })(),
    );
  }

  if (type === 'RETRY_QUEUE_OPERATION' && typeof event.data.operationId === 'string') {
    event.waitUntil(
      (async () => {
        const all = await getAllQueuedEntries();
        const ownerUserId = typeof event.data.ownerUserId === 'string' ? event.data.ownerUserId : null;
        const matches = all.filter((entry) => entry.operationId === event.data.operationId && entry.ownerUserId && ownerUserId === entry.ownerUserId);
        for (const entry of matches) {
          await markQueuedEntry(entry.id, { status: 'pending', lastError: undefined });
        }
        event.ports?.[0]?.postMessage({ found: matches.length > 0 });
        if (matches.length > 0) {
          await replayQueue();
          await notifyClients({ type: 'QUEUE_REPLAYED' });
        }
      })(),
    );
  }

  if (type === 'CANCEL_QUEUE_OPERATION' && typeof event.data.operationId === 'string') {
    event.waitUntil(
      (async () => {
        const all = await getAllQueuedEntries();
        const ownerUserId = typeof event.data.ownerUserId === 'string' ? event.data.ownerUserId : null;
        const matches = all.filter((entry) => entry.operationId === event.data.operationId && entry.ownerUserId && ownerUserId === entry.ownerUserId);
        for (const entry of matches) {
          await markQueuedEntry(entry.id, { status: 'cancelled' });
          await notifyClients({ type: 'QUEUE_ITEM_CANCELLED', id: entry.id, operationId: entry.operationId || null });
        }
        event.ports?.[0]?.postMessage({ found: matches.length > 0 });
      })(),
    );
  }

  if (type === 'DISCARD_QUEUE_ITEM' && event.data.id != null) {
    event.waitUntil(
      (async () => {

        const entry = await getQueuedEntry(event.data.id);
        if (!entry || !entry.ownerUserId || event.data.ownerUserId !== entry.ownerUserId) return;
        await deleteQueuedEntry(event.data.id);
        await notifyClients({
          type: 'QUEUE_ITEM_DISCARDED',
          id: event.data.id,
          operationId: entry?.operationId || null,
        });
      })(),
    );
  }

  if (type === 'DISCARD_QUEUE_ITEM_BY_OP_ID' && typeof event.data.operationId === 'string') {
    event.waitUntil(
      (async () => {
        try {
          const opId = event.data.operationId;
          const ownerUserId = typeof event.data.ownerUserId === 'string' ? event.data.ownerUserId : null;
          if (!ownerUserId) return;
          const all = await getAllQueuedEntries();
          const matches = all.filter((e) => e.operationId === opId && e.ownerUserId === ownerUserId);
          for (const m of matches) {
            await deleteQueuedEntry(m.id);
            await notifyClients({
              type: 'QUEUE_ITEM_DISCARDED',
              id: m.id,
              operationId: opId,
            });
          }
        } catch (err) {

          console.warn('[SW] DISCARD_QUEUE_ITEM_BY_OP_ID failed:', err);
        }
      })(),
    );
  }
});

self.addEventListener('sync', (event) => {
  if (event.tag === SYNC_TAG) {
    event.waitUntil(replayQueue());
  }
  if (event.tag === SHELL_RETRY_SYNC_TAG) {
    event.waitUntil(retryPendingShells());
  }
});

function pushActionsFor(data) {
  const tag = typeof data.tag === 'string' ? data.tag : '';
  const type = typeof data.type === 'string' ? data.type : '';
  const dismiss = { action: 'dismiss', title: 'تجاهل' };
  if (type === 'NEW_MESSAGE' || tag.startsWith('conversation-')) {
    return [{ action: 'open', title: 'الرد على الرسالة' }, dismiss];
  }
  if (type === 'NEW_REQUEST_OFFER' || type === 'REQUEST_OFFER_ACCEPTED') {
    return [{ action: 'open', title: 'عرض التفاصيل' }, dismiss];
  }
  if (type === 'FAV_AD_SOLD' || type === 'FAV_AD_PRICE_CHANGED') {
    return [{ action: 'open', title: 'عرض الإعلان' }, dismiss];
  }
  if (type === 'TEST') {
    return [dismiss];
  }
  return [{ action: 'open', title: 'عرض التفاصيل' }, dismiss];
}

// الحمولة: { title, body, url?, tag?, image?, urgent?, type? }
self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) data = {};

  const title = (typeof data.title === 'string' && data.title.trim() ? data.title : 'سوق غزة').slice(0, 120);
  const targetUrl = safeSameOriginUrl(data.url ?? data._url);
  const pushTag = typeof data.tag === 'string' && data.tag ? data.tag.slice(0, 100) : undefined;
  const options = {
    body: typeof data.body === 'string' ? data.body.slice(0, 400) : '',
    tag: pushTag,
    timestamp: Date.now(),
    data: { url: targetUrl, type: typeof data.type === 'string' ? data.type : 'GENERAL' },
    icon: '/icon-192',
    badge: '/icon-192',

    vibrate: data.urgent ? [100, 50, 100] : [50],

    requireInteraction: data.urgent === true,
    renotify: Boolean(pushTag),

    dir: 'rtl',
    lang: 'ar',

    ...(typeof data.image === 'string' && data.image.startsWith('https://')
      ? { image: data.image }
      : {}),
    actions: pushActionsFor(data),
  };

  event.waitUntil(
    (async () => {
      try {
        if (typeof data.tag === 'string' && data.tag.startsWith('conversation-')) {
          const targetPath = new URL(targetUrl, self.location.origin).pathname;
          const windows = await self.clients.matchAll({
            type: 'window',
            includeUncontrolled: true,
          });
          const viewing = windows.some((c) => {
            try {
              return (
                c.visibilityState === 'visible' &&
                c.focused === true &&
                new URL(c.url).pathname === targetPath
              );
            } catch {
              return false;
            }
          });
          if (viewing) return;
        }
      } catch {

      }
      await self.registration.showNotification(title, options);
    })(),
  );
});

self.addEventListener('notificationclick', (event) => {
  const action = event.action;
  event.notification.close();
  if (action === 'dismiss') return;

  const rawUrl = safeSameOriginUrl(event.notification.data && (event.notification.data.url ?? event.notification.data._url));

  const targetUrl = (() => {
    try {
      return new URL(rawUrl, self.location.origin);
    } catch {
      return null;
    }
  })();
  const targetPath = targetUrl ? targetUrl.pathname : '/';
  // Admin sections are tabs of one path (/admin?tab=reports). A window already
  // on /admin?tab=ads must be navigated, not merely focused, so every query
  // param the target carries has to match as well as the pathname.
  const targetQueryMatches = (parsed) => {
    if (!targetUrl) return true;
    for (const [key, value] of targetUrl.searchParams) {
      if (parsed.searchParams.get(key) !== value) return false;
    }
    return true;
  };

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientsList) => {

      let sameOriginFallback = null;
      for (const client of clientsList) {
        try {
          const parsed = new URL(client.url);
          if (parsed.origin !== self.location.origin) continue;
          if (parsed.pathname === targetPath && targetQueryMatches(parsed) && 'focus' in client) {
            return client.focus();
          }
          if (!sameOriginFallback) sameOriginFallback = client;
        } catch {

        }
      }
      if (sameOriginFallback && 'focus' in sameOriginFallback) {
        if ('navigate' in sameOriginFallback) {

          return Promise.resolve(sameOriginFallback.navigate(rawUrl))
            .then((c) => (c && 'focus' in c ? c.focus() : sameOriginFallback.focus()))
            .catch(() => (self.clients.openWindow ? self.clients.openWindow(rawUrl) : undefined));
        }
        return sameOriginFallback.focus();
      }
      if (self.clients.openWindow) return self.clients.openWindow(rawUrl);
      return undefined;
    }),
  );
});

// الموجِّه الرئيسي للطلبات.
self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  if (isReadBatchRequest(url, request)) return;

  if (
    url.origin !== self.location.origin &&
    !(isApiRequest(url) && isTrustedApiOrigin(url)) &&
    !isImageRequest(request, url)
  ) {
    return;
  }

  if (request.headers.has('range')) return;
  if (request.cache === 'only-if-cached' && request.mode !== 'same-origin') return;

  if (request.method !== 'GET' && request.method !== 'OPTIONS') {
    if (isApiRequest(url) && isTrustedApiOrigin(url) && !isNeverCache(url)) {
      event.respondWith(handleMutation(request));
    }
    return;
  }

  if (isNeverCache(url)) {
    return;
  }

  // FIX SW-AUTH-OFFLINE-01: auth pages are never cached (security), but returning
  // without respondWith made an offline navigation to /login (logged-out user, or
  // the protected layout's redirect) show the browser's native error page. Keep the
  // network passthrough, and fall back to the in-app retry page on a real failure.
  if (request.mode === 'navigate' && isAuthPage(url)) {
    event.respondWith(
      withNavigationDeadline(fetch(request), NAVIGATE_TIMEOUT_MS)
        .catch(() => buildOfflineErrorPage()),
    );
    return;
  }

  if (isAuthPage(url)) {
    return;
  }

  if (isImageRequest(request, url)) {
    event.respondWith(cacheFirstImage(event, request, url));
    return;
  }

  if (isImmutableNextStaticAssetUrl(url)) {
    event.respondWith(cacheFirstNextStaticAsset(event, request, url));
    return;
  }

  if (isApiRequest(url) && isTrustedApiOrigin(url)) {
    event.respondWith(networkFirstApi(event, request, url));
    return;
  }

  if (request.mode === 'navigate' || isRscShellRequest(request)) {
    event.respondWith(handlePageRequest(event, request, url));
    return;
  }

  event.respondWith(staleWhileRevalidate(event, request, request));
});
