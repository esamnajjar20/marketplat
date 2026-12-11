// @ts-nocheck
/** Static audit for CACHE-W1..W3 canonical identity, invalidation and HTTP ownership. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';



const frontendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(frontendRoot, '..');
const read = (p: string) => fs.readFileSync(path.join(repoRoot, p), 'utf8');
const exists = (p: string) => fs.existsSync(path.join(repoRoot, p));
const failMessages = [];
const fail = (m: string) => { failMessages.push(m); console.error(`[cache-audit] FAIL: ${m}`); };
const pass = (m: string) => console.log(`[cache-audit] OK: ${m}`);

const policy = JSON.parse(read('shared/cache-policy.json'));
const contract = JSON.parse(read('shared/cache/cache-contract.json'));
if (policy.version !== 2) fail('unsupported cache policy version'); else pass('canonical policy version=2');
if (contract.version !== 3 || contract.keyAlgorithmVersion !== 1) fail('unsupported cache contract/key algorithm version'); else pass('canonical cache contract version=3/keyAlgorithm=1');

for (const target of ['frontend/lib/cache-policy.json', 'apps/api/src/shared/cache/cache-policy.json']) {
  if (read(target) !== JSON.stringify(policy, null, 2) + '\n') fail(`${target} is stale`);
}
for (const target of ['frontend/lib/cache/cache-contract.json', 'apps/api/src/shared/cache/cache-contract.json']) {
  if (read(target) !== JSON.stringify(contract, null, 2) + '\n') fail(`${target} is stale`);
}
if (read('frontend/public/cache-policy.js') !== `/* generated from shared/cache-policy.json — do not edit */\nself.MARKET_CACHE_POLICY = ${JSON.stringify(policy)};\n`) fail('generated SW cache policy is stale');
if (read('frontend/public/cache-contract.js') !== `/* generated from shared/cache/cache-contract.json — do not edit */\nself.MARKET_CACHE_CONTRACT = ${JSON.stringify(contract, null, 2)};\n`) fail('generated SW cache contract is stale');
pass('frontend/API/SW policy and contract copies match canonical sources');

const frontendKey = read('frontend/lib/cache/cacheKey.ts');
const backendKey = read('apps/api/src/shared/cache/cacheKey.ts');
const sharedKey = read('shared/cache/cacheKey.ts');
if (frontendKey !== sharedKey || backendKey !== sharedKey) fail('cache key algorithm copies diverge');
else pass('frontend/API cache-key algorithms are identical');

const mobilePolicy = read('apps/mobile/src/cachePolicy.generated.ts');
if (mobilePolicy !== `/* generated from shared/cache-policy.json — do not edit */\nexport const MOBILE_CACHE_POLICY = ${JSON.stringify(policy, null, 2)} as const;\n`) fail('Mobile cache policy artifact is stale');
const workerPolicy = read('workers/cf-api-proxy/src/cachePolicy.generated.ts');
if (workerPolicy !== `/* generated from shared/cache-policy.json — do not edit */\nexport const GENERATED_CACHE_POLICY = ${JSON.stringify(policy, null, 2)} as const;\n`) fail('Cloudflare Worker cache policy artifact is stale');
else pass('Cloudflare Worker cache policy uses the canonical policy');

if (!Array.isArray(contract.mobileMutationInvalidation) || contract.mobileMutationInvalidation.length < 15) fail('mobile mutation invalidation contract is incomplete');
else pass(`mobile mutation invalidation rules validated: ${contract.mobileMutationInvalidation.length}`);

const invalidation = read('frontend/lib/cache/cacheInvalidationRegistry.ts');
const backendInvalidation = read('apps/api/src/shared/cache/cacheInvalidationRegistry.ts');
if (!invalidation.includes("contract.invalidation") || !backendInvalidation.includes("contract.invalidation")) fail('invalidation registry is not generated from the canonical contract');
else pass('frontend/API invalidation registries use canonical contract');
if (!read('apps/api/src/shared/cache/publicMutationTags.ts').includes('CACHE_CONTRACT.publicMutationTags')) fail('API mutation cache tags are not contract-driven'); else pass('API mutation cache tags use canonical contract');
if (!read('frontend/lib/server/serverCacheTags.ts').includes('contract.publicReadTags')) fail('frontend public read cache tags are not contract-driven'); else pass('frontend public read cache tags use canonical contract');

const contractDomains = Object.keys(contract.domains);
if (new Set(contractDomains).size !== contractDomains.length) fail('duplicate cache domains');
for (const [domain, definition] of Object.entries(contract.domains)) {
  if (!definition.namespace || !definition.scope || !definition.policy) fail(`cache domain ${domain} is incomplete`);
  if (!['public', 'personal', 'private'].includes(definition.scope)) fail(`cache domain ${domain} has invalid scope`);
}
pass(`canonical cache domains validated: ${contractDomains.length}`);

const middleware = read('apps/api/src/middlewares/cacheControl.middleware.ts');
for (const name of ['publicLive', 'publicDetail', 'reference', 'publicHome', 'personal', 'messages', 'security']) {
  if (!middleware.includes(`cachePolicy('${name}')`) && !middleware.includes(`cachePolicyControl('${name}')`)) fail(`HTTP policy ${name} is not owned by cache middleware`);
}
pass('HTTP cache policies are route-middleware owned');

const controllerHeaders: string[] = [];
for (const dir of ['apps/api/src/modules', 'apps/api/src/shared']) {
  const root = path.join(repoRoot, dir);
  if (!fs.existsSync(root)) continue;
  const walk = (d: fs.PathLike) => {
    for (const name of fs.readdirSync(d)) {
      const full = path.join(d, name);
      const st = fs.statSync(full);
      if (st.isDirectory()) walk(full);
      else if (name.endsWith('.ts') && !full.endsWith(path.join('middlewares', 'cacheControl.middleware.ts'))) {
        const text = fs.readFileSync(full, 'utf8');
        const writesCacheControl = /\b(?:setHeader|set|header|append)\s*\(\s*['"]Cache-Control['"]/.test(text) || /\bCache-Control\s*['"]?\s*[:=]/.test(text);
        const explicitPrivateNoStore = full.endsWith(path.join('modules', 'conversations', 'conversations.controller.ts'))
          && /setHeader\(\s*['"]Cache-Control['"]\s*,\s*['"]private,\s*no-store,\s*max-age=0['"]\s*\)/i.test(text);
        const legacyCsvStreamOverride = full.endsWith(path.join('shared', 'go-worker', 'streamCsvWithFallback.ts'));
        // The account data export streams a per-user download straight from the Go worker,
        // so it must set its own private no-store header before piping the body.
        const userExportStreamOverride = full.endsWith(path.join('modules', 'identity', 'users', 'users.controller.ts'))
          && /setHeader\(\s*['"]Cache-Control['"]\s*,\s*['"]no-store,\s*private['"]\s*\)/i.test(text);
        if (writesCacheControl && !explicitPrivateNoStore && !legacyCsvStreamOverride && !userExportStreamOverride) controllerHeaders.push(path.relative(repoRoot, full));
      }
    }
  };
  walk(root);
}
if (controllerHeaders.length) fail(`Cache-Control ownership violation: ${controllerHeaders.join(', ')}`);
else pass('no public Cache-Control writes outside the policy middleware (explicit private/no-store exceptions only)');

const homeFeedRoute = read('apps/api/src/modules/discovery/home/home.routes.ts');
if (!homeFeedRoute.includes("homeRouter.get('/feed', CACHE.PERSONAL")) fail('home feed route has no explicit personal cache policy');
else pass('home feed declares explicit personal HTTP cache policy');

const sw = read('frontend/public/sw.js');
if (!sw.includes("importScripts('/cache-policy.js', '/cache-contract.js')")) fail('Service Worker does not load canonical cache contract');
if (!sw.includes('event.data?.domains') || !sw.includes('MARKET_CACHE_CONTRACT')) fail('Service Worker invalidation does not consume canonical domains');
else pass('Service Worker invalidation consumes canonical cache domains');

const offlineInvalidation = read('frontend/lib/offlineCacheInvalidation.ts');
const queryCacheInvalidation = read('frontend/lib/cache/queryCacheInvalidation.ts');
const apiClient = read('frontend/api/client.ts');
const cacheMetrics = read('apps/api/src/shared/cache/cacheMetrics.ts');
const metricsRegistry = read('apps/api/src/shared/observability/metricsRegistry.ts');
if (!offlineInvalidation.includes('canonicalPathname') || !offlineInvalidation.includes('rule.domains')) fail('offline invalidation bypasses canonical identity/contract');
else pass('offline invalidation uses canonical path identity and domain contract');

// CACHE-W4: every canonical domain must declare the React Query prefixes
// that represent it, and the Axios mutation boundary must consume the
// contract rather than inventing endpoint-specific invalidation rules.
for (const [domain, definition] of Object.entries(contract.domains)) {
  if (!Array.isArray(definition.queryPrefixes)) fail(`domain ${domain} missing queryPrefixes for React Query invalidation`);
}
if (!queryCacheInvalidation.includes("refetchType: 'active'")) fail('W4 invalidation must restrict immediate refetches to active queries');
if (!apiClient.includes('invalidateReactQueryForMutation')) fail('W4 Axios mutation boundary is not wired to canonical invalidation');
else pass('W4 React Query invalidation is contract-driven at the mutation boundary');

// CACHE-W5: canonical generation identity must be used by public list SWR.
const publicListCache = read('apps/api/src/shared/cache/publicListCache.ts');
const backendKeyW5 = read('apps/api/src/shared/cache/cacheKey.ts');
if (!backendKeyW5.includes('canonicalGenerationKey')) fail('W5 canonical generation key helper missing');
if (!publicListCache.includes('canonicalGenerationKey')) fail('W5 public-list generations still use a legacy key builder');
else pass('W5 public-list generation keys use canonical cache identity');

// CACHE-W6: cache telemetry must be registered in the same Prometheus registry
// while keeping cache labels bounded to logical names/events.
if (!cacheMetrics.includes('app_cache_events_total')) fail('W6 Prometheus cache metric missing');
if (!cacheMetrics.includes("labelNames: ['cache', 'event']")) fail('W6 cache metric labels are not bounded');
if (!metricsRegistry.includes('collectDefaultMetrics')) fail('W6 shared Prometheus registry is missing default metrics');
else pass('W6 cache metrics share the application Prometheus registry');

const cacheVersionPath = path.join(repoRoot, 'frontend/lib/cacheVersion.ts');
if (fs.existsSync(cacheVersionPath)) {
  const versions = [
    read('frontend/lib/cacheVersion.ts').match(/SW_CACHE_VERSION[^=]*=\s*(?:process\.env\.NEXT_PUBLIC_SW_CACHE_VERSION\s*\?\?\s*)?['"]([^'"]+)/)?.[1],
    read('frontend/public/sw.js').match(/const CACHE_VERSION = ['"]([^'"]+)/)?.[1],
  ];
  if (versions[0] !== versions[1]) fail(`SW cache version drift: ${versions.join(' vs ')}`);
  else pass(`SW cache version synchronized: ${versions[0]}`);
} else {
  pass('SW cache version check deferred: cacheVersion.ts is outside this focused change set');
}

// CACHE-W7: progressive storage-pressure protection must exist in both the
// browser warming layer and Service Worker disposable-cache writes.
const storagePressure = read('frontend/lib/offlineStoragePressure.ts');
for (const token of ['STORAGE_WARNING_RATIO = 0.8', 'STORAGE_CRITICAL_RATIO = 0.9', 'getBackgroundWarmingBudget', 'shouldPauseBackgroundWarming']) {
  if (!storagePressure.includes(token)) fail(`W7 storage-pressure policy missing ${token}`);
}
if (!sw.includes('storagePressureRatio') || !sw.includes('ratio >= 0.95') || !sw.includes('ratio >= 0.90')) fail('W7 Service Worker progressive quota trimming is missing');
else pass('W7 progressive quota protection is present');
const cacheVersionText = read('frontend/lib/cacheVersion.ts');
const swVersion = sw.match(/const CACHE_VERSION = ['\"]([^'\"]+)/)?.[1];
const tsVersion = cacheVersionText.match(/SW_CACHE_VERSION[^=]*=\s*(?:process\.env\.NEXT_PUBLIC_SW_CACHE_VERSION\s*\?\?\s*)?['"]([^'"]+)/)?.[1];
if (swVersion !== tsVersion) fail(`W7 cache version drift: ${swVersion} vs ${tsVersion}`);
else pass(`W7 cache version synchronized: ${swVersion}`);

// CACHE-W8: the canonical contract is structurally closed and every generated
// copy remains byte-for-byte synchronized.
for (const [domain, definition] of Object.entries(contract.domains)) {
  if (!Array.isArray(definition.queryPrefixes)) fail(`W8 domain ${domain} missing queryPrefixes`);
  if (!['public', 'personal', 'private'].includes(definition.scope)) fail(`W8 domain ${domain} has invalid scope`);
}
for (const rule of contract.invalidation ?? []) {
  for (const prefix of rule.prefixes ?? []) if (typeof prefix !== 'string' || !prefix.startsWith('/')) fail(`W8 invalidation prefix is invalid: ${prefix}`);
  for (const domain of rule.domains ?? []) if (!contract.domains[domain]) fail(`W8 invalidation references unknown domain: ${domain}`);
}
const contractAuditPath = path.join(frontendRoot, 'scripts', 'cache-contract-audit.mts');
if (!fs.existsSync(contractAuditPath)) fail('W8 dedicated contract audit script missing');
else pass('W8 dedicated cache contract audit is present');

// CACHE-W10 — authenticated HTTP boundary and the private profile Redis read-through.
const apiRoutes = read('apps/api/src/routes/index.ts');
const profileCache = read('apps/api/src/shared/cache/userProfileCache.ts');
const userCache = read('apps/api/src/shared/cache/userCache.ts');
const usersService = read('apps/api/src/modules/identity/users/users.service.ts');
const usersRoutes = read('apps/api/src/modules/identity/users/users.routes.ts');
const salesService = read('apps/api/src/modules/commerce/sales/sales.service.ts');
const authService = read('apps/api/src/modules/identity/auth/auth.service.ts');
const adminService = read('apps/api/src/modules/platform/admin/admin.service.ts');
const authQuery = read('frontend/hooks/queries/useAuth.ts');
const offlineFreshness = read('frontend/lib/offlineFreshness.ts');
const appSource = read('apps/api/src/app.ts');
const edgeWorker = read('workers/cf-api-proxy/worker.ts');
if (!apiRoutes.includes('router.use(privateApiCacheDefault)')) fail('API-wide private no-store default is missing');
if (!middleware.includes('app_access_token')) fail('API cache middleware does not recognize the app access-token cookie');
if (!middleware.includes("res.vary('Authorization')") || !middleware.includes("res.vary('Cookie')")) fail('API cache middleware does not preserve auth variance through Response.vary()');
if (!usersRoutes.includes("usersRouter.get('/me', authenticate, CACHE.PRIVATE_REVALIDATE")) fail('GET /users/me is missing the explicit private revalidation policy');
if (!appSource.includes("app.set('etag', 'weak')")) fail('Express weak ETag configuration is not explicit');
if (!usersService.includes('getCachedUserProfileWithStatus(userId')) fail('GET /users/me is not backed by the per-user Redis profile cache/status');
const usersController = read('apps/api/src/modules/identity/users/users.controller.ts');
if (!usersController.includes("res.setHeader('X-Cache', status.toUpperCase())")) fail('GET /users/me does not expose its Redis hit/miss status');
if (!profileCache.includes("cachePolicy('privateUserProfile')") || !profileCache.includes('canonicalCacheKey')) fail('private profile cache is not governed by canonical identity/policy');
if (!userCache.includes('invalidateCachedUserProfile(userId)')) fail('userCache invalidation does not clear the profile response generation');
if (!salesService.includes('await userCache.invalidate(userId)')) fail('sales cost settings do not invalidate the cached user profile');
if (!authService.includes('await userCache.invalidate(linked.id)')) fail('Google account linking does not invalidate the cached user profile');
if (!authService.includes('await userCache.invalidate(record.userId)')) fail('email verification does not invalidate the cached user profile');
if (!/const invalidations: Promise<unknown>\[\] = \[\s*userCache\.invalidate\(userId\)/.test(adminService) || !adminService.includes('await Promise.all(invalidations)')) fail('admin activation/deactivation does not always invalidate cached user state');
if (!authQuery.includes('CACHE_POLICY.privateUserProfile.client.staleTimeMs')) fail('self profile React Query staleTime is not sourced from the canonical private policy');
if (!offlineFreshness.includes('CACHE_POLICY.privateUserProfile.offline.staleAfterMs')) fail('self profile offline freshness is not sourced from the canonical private policy');
if (!contract.domains.userProfile || contract.domains.userProfile.scope !== 'private') fail('private user profile cache domain is absent from the canonical contract');
if (!edgeWorker.includes("request.headers.has('authorization') || request.headers.has('cookie')")) fail('Cloudflare Worker no longer bypasses authenticated/cookie requests');
else pass('authenticated response default, cookie isolation, private profile Redis, ETag and invalidation are registered; Cloudflare bypass remains enabled');

// CACHE-W9: correctness regressions for auth isolation, canonical mutation
// routing, and quota boundaries must stay in the source tree.
for (const [file, needles] of Object.entries({
  'frontend/__tests__/unit/lib/cache/offlineOwnership.test.ts': ['another user', 'getOfflineJson', 'getOfflineList'],
  'frontend/__tests__/unit/lib/cache/storagePressure.test.ts': ['0.8', '0.9', 'unknown'],
  'frontend/__tests__/unit/lib/cache/queryCacheInvalidation.test.ts': ['unmapped', 'API versioned'],
})) {
  const text = read(file);
  for (const needle of needles) if (!text.includes(needle)) fail(`W9 regression coverage missing ${needle} in ${file}`);
}
if (failMessages.length) process.exit(1);
console.log('[cache-audit] CACHE W1-W10 AUDIT PASSED');
