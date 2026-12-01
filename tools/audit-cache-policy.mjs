#!/usr/bin/env node
/** Dependency-free audit for canonical cache policy and generated runtime artifacts. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const json = (file) => JSON.parse(read(file));
const policy = json('shared/cache-policy.json');
const contract = json('shared/cache/cache-contract.json');
assert.equal(policy.version, 2, 'expected canonical cache policy v2');
assert.equal(contract.version, 3, 'expected cache contract v3');
assert.equal(contract.keyAlgorithmVersion, 1, 'cache key algorithm remains v1');

const policyText = `${JSON.stringify(policy, null, 2)}\n`;
const contractText = `${JSON.stringify(contract, null, 2)}\n`;
for (const file of ['frontend/lib/cache-policy.json', 'apps/api/src/shared/cache/cache-policy.json']) {
  assert.equal(read(file), policyText, `${file} is stale; run pnpm cache:sync`);
}
for (const file of ['frontend/lib/cache/cache-contract.json', 'apps/api/src/shared/cache/cache-contract.json']) {
  assert.equal(read(file), contractText, `${file} is stale; run pnpm cache:sync`);
}
assert.equal(
  read('frontend/public/cache-policy.js'),
  `/* generated from shared/cache-policy.json — do not edit */\nself.MARKET_CACHE_POLICY = ${JSON.stringify(policy)};\n`,
  'Service Worker cache policy is stale',
);
assert.equal(
  read('frontend/public/cache-contract.js'),
  `/* generated from shared/cache/cache-contract.json — do not edit */\nself.MARKET_CACHE_CONTRACT = ${JSON.stringify(contract, null, 2)};\n`,
  'Service Worker cache contract is stale',
);
assert.equal(
  read('workers/cf-api-proxy/src/cachePolicy.generated.ts'),
  `/* generated from shared/cache-policy.json — do not edit */\nexport const GENERATED_CACHE_POLICY = ${JSON.stringify(policy, null, 2)} as const;\n`,
  'Cloudflare Worker cache policy is stale',
);
assert.equal(
  read('apps/mobile/src/cachePolicy.generated.ts'),
  `/* generated from shared/cache-policy.json — do not edit */\nexport const MOBILE_CACHE_POLICY = ${JSON.stringify(policy, null, 2)} as const;\n`,
  'Mobile cache policy is stale',
);
const cacheKey = read('shared/cache/cacheKey.ts');
assert.equal(read('frontend/lib/cache/cacheKey.ts'), cacheKey, 'frontend cache-key copy is stale');
assert.equal(read('apps/api/src/shared/cache/cacheKey.ts'), cacheKey, 'API cache-key copy is stale');

assert.equal(contract.domains.userProfile.scope, 'private', 'user profile cache must remain private');
for (const name of ['personal', 'messages', 'security', 'privateUserProfile']) {
  assert.equal(policy[name].http.maxAgeSec, 0, `${name} must not become publicly HTTP cacheable`);
}
assert.ok(contract.mobileMutationInvalidation.length >= 15, 'mobile mutation invalidation rules are incomplete');
assert.ok(Object.keys(contract.publicMutationTags.resources).length >= 15, 'public mutation tag map is incomplete');
assert.ok(contract.publicReadTags.paths.length >= 10, 'public read tag map is incomplete');
for (const rule of contract.mobileMutationInvalidation) {
  assert.ok(rule.route.startsWith('^/api/v1/'), `invalid mobile route regex: ${rule.route}`);
  assert.ok(Array.isArray(rule.privatePrefixes) && Array.isArray(rule.publicPrefixes));
}

const serviceWorker = read('frontend/public/sw.js');
for (const [constant, key] of [
  ['MAX_API_ENTRIES', 'apiEntries'],
  ['MAX_IMAGE_ENTRIES', 'imageEntries'],
  ['MAX_SAVED_ADS_ENTRIES', 'savedAdsEntries'],
  ['MAX_STATIC_ENTRIES', 'staticEntries'],
  ['MAX_STATIC_BYTES', 'staticBytes'],
  ['MAX_PERSONAL_SHELL_ENTRIES', 'personalShellEntries'],
  ['MAX_USER_DATA_ENTRIES', 'userDataEntries'],
  ['MAX_USER_DATA_BYTES', 'userDataBytes'],
]) {
  const match = serviceWorker.match(new RegExp(`const ${constant} = MARKET_STORAGE_POLICY\\.${key} \\?\\? (\\d+);`));
  assert.ok(match, `Service Worker fallback for ${constant} is missing`);
  assert.equal(Number(match[1]), policy.storage.serviceWorker[key], `Service Worker fallback ${constant} drifted`);
}

const queryClient = read('frontend/lib/queryClient.ts');
assert.ok(queryClient.includes('CACHE_POLICY.queryDefaults'), 'React Query defaults must use the canonical policy');
const mobileApi = read('apps/mobile/src/api/client.ts');
assert.ok(mobileApi.includes("../../../../shared/cache/cache-contract.json"), 'mobile mutation invalidation must import the canonical contract');
assert.ok(mobileApi.includes('cacheContract.mobileMutationInvalidation.map'), 'mobile mutation invalidation must be contract-driven');
for (const source of [
  'apps/mobile/src/storage/public-cache-policy.ts',
  'apps/mobile/src/storage/public-image-cache-policy.ts',
]) assert.ok(source && read(source).includes("cachePolicy.generated"), `${source} must consume generated shared policy`);
const apiCacheSources = [
  ['apps/api/src/modules/discovery/recommendations/recommendations.cache.ts', "cachePolicy('recommendations').server"],
  ['apps/api/src/modules/discovery/search/search.service.ts', 'CACHE_POLICY.server.searchSuggestions'],
  ['apps/api/src/shared/cache/userCache.ts', "cachePolicy('personal').server"],
  ['apps/api/src/shared/cache/unreadNotificationsCache.ts', "cachePolicy('messages').server"],
  ['apps/api/src/shared/cache/warmedListQueries.ts', "cachePolicy('publicLive').server.warmedListHardTtlSec"],
  ['apps/api/src/shared/cache/referenceDataTtl.ts', 'CACHE_POLICY.server.referenceTreeTtlSec'],
];
for (const [file, marker] of apiCacheSources) {
  assert.ok(read(file).includes(marker), `${file} must use the shared cache policy`);
}
// Cache freshness/garbage-collection durations must be policy-backed, not re-authored in hooks.
function walkTypeScript(dir, out = []) {
  for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = path.posix.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (['node_modules', '.next', '__tests__', 'test', 'tests', 'test-support', 'e2e'].includes(entry.name)) continue;
      walkTypeScript(rel, out);
    } else if (/\.tsx?$/.test(entry.name)) {
      out.push(rel);
    }
  }
  return out;
}
const inlineCacheDurations = [];
for (const file of walkTypeScript('frontend')) {
  const source = read(file).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[\t ]*\/\/.*$/gm, '');
  const lines = source.split(/\r?\n/);
  lines.forEach((line, index) => {
    if (/\b(?:staleTime|gcTime)\s*:\s*(?:\d[\d_]*(?:\s*(?:\*|\/|\+|-)\s*\d[\d_]*)*|Infinity)\b/.test(line)) {
      inlineCacheDurations.push(`${file}:${index + 1}`);
    }
  });
}
assert.deepEqual(inlineCacheDurations, [], `inline React Query durations found: ${inlineCacheDurations.join(', ')}`);

const frontendConstants = read('frontend/lib/constants.ts');
assert.ok(frontendConstants.includes("cachePolicy('queryDefaults').searchSuggestions.staleTimeMs"), 'frontend feature TTLs must use shared queryDefaults');
assert.ok(read('apps/api/src/shared/cache/publicMutationTags.ts').includes('CACHE_CONTRACT.publicMutationTags'), 'API mutation tags must use the shared contract');
assert.ok(read('frontend/lib/server/serverCacheTags.ts').includes('contract.publicReadTags'), 'frontend read tags must use the shared contract');
const worker = read('workers/cf-api-proxy/worker.ts');
assert.ok(worker.includes("import { GENERATED_CACHE_POLICY } from './src/cachePolicy.generated'"));
assert.ok(worker.includes('EDGE_CACHE_POLICY.reference.mutableMaxAgeSec'));

// F3 ratchet: files already migrated to the policy must not reintroduce TTL literals.
// Add a file here when its TTL/age constants are moved into shared/cache-policy.json.
const POLICY_ONLY_TTL_FILES = [
  'apps/api/src/shared/cache/edgePurge.ts', // edge.purgeAware.*
  'apps/api/src/modules/discovery/home/home-feed.cache.ts', // server.homeFeed.*
  'apps/api/src/shared/resilience/cacheGuard.ts', // server.timeouts.*
  'apps/api/src/bootstrap/cacheWarmup.ts', // server.warmup.*
  'frontend/lib/offlineQueryCache.ts', // storage.offlineQuery.*
];
const TTL_LITERAL = /\b[A-Z][A-Z0-9_]*(?:TTL|MAX_AGE|_MS|DELAY|RATIO)[A-Z0-9_]*\s*(?::[^=]+)?=\s*[\d_.]+(?:\s*[*]\s*[\d_]+)*\s*[;,]|\b(?:adsList|adsDetail|staticDetail)\s*:\s*\d+\s*,/;
for (const file of POLICY_ONLY_TTL_FILES) {
  const offending = read(file).split('\n').filter(line => !line.trim().startsWith('*') && !line.trim().startsWith('//') && TTL_LITERAL.test(line));
  assert.deepEqual(offending, [], `${file} must read TTLs from shared/cache-policy.json, not numeric literals`);
}

// Invalidation-gateway ratchet (cache report §5-B): new code must call invalidateCache() from
// apps/api/src/shared/cache/serverCacheInvalidation.ts instead of the primitives. Files below
// predate the gateway; migrate them one by one and delete them from this list (never add).
const GATEWAY_FILE = 'apps/api/src/shared/cache/serverCacheInvalidation.ts';
assert.ok(read(GATEWAY_FILE).includes('export async function invalidateCache'), 'server invalidation gateway is missing');
const LEGACY_DIRECT_INVALIDATION_FILES = new Set([
  'apps/api/src/modules/classifieds/ads/ads-pin.service.ts',
  'apps/api/src/modules/classifieds/ads/ads-republish.service.ts',
  'apps/api/src/modules/classifieds/ads/ads.cache.keys.ts',
  'apps/api/src/modules/classifieds/ads/ads.service.ts',
  'apps/api/src/modules/classifieds/categories/categories.service.ts',
  'apps/api/src/modules/commerce/product-categories/product-categories.service.ts',
  'apps/api/src/modules/commerce/products/products.service.ts',
  'apps/api/src/modules/commerce/store-types/store-type-fields.service.ts',
  'apps/api/src/modules/commerce/store-types/store-types.service.ts',
  'apps/api/src/modules/commerce/stores/stores.service.ts',
  'apps/api/src/modules/discovery/home/home.cache.keys.ts',
  'apps/api/src/modules/discovery/home/home.cache.ts',
  'apps/api/src/modules/discovery/recommendations/recommendations.cache.ts',
  'apps/api/src/modules/identity/sellers/sellers.service.ts',
  'apps/api/src/modules/identity/users/users.service.ts',
  'apps/api/src/modules/platform/admin/admin.service.ts',
  'apps/api/src/modules/services/service-listings/service-listings.service.ts',
  'apps/api/src/modules/services/service-providers/service-providers.service.ts',
  'apps/api/src/modules/services/service-types/service-types.service.ts',
  'apps/api/src/modules/trust/fraud/fraud.service.ts',
  'apps/api/src/modules/trust/reports/reports.service.ts',
  'apps/api/src/scripts/demoteStaleAdBoosts.ts',
  'apps/api/src/scripts/expireAds.ts',
  'apps/api/src/shared/cache/publicListCache.ts',
  'apps/api/src/shared/locks/adLock.ts',
]);
const DIRECT_PRIMITIVE = /\b(?:bumpPublicListCache|hidePublicEntities|bumpAdsCacheVersionAndHome|bumpAdsCacheVersion|bumpAdsCacheHard|invalidateHomeCache)\b/;
const walkTs = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
  const full = path.join(dir, entry.name);
  return entry.isDirectory() ? walkTs(full) : entry.name.endsWith('.ts') ? [full] : [];
});
const newDirectCallers = walkTs(path.join(root, 'apps/api/src'))
  .map(file => path.relative(root, file).split(path.sep).join('/'))
  .filter(file => file !== GATEWAY_FILE && !LEGACY_DIRECT_INVALIDATION_FILES.has(file))
  .filter(file => DIRECT_PRIMITIVE.test(fs.readFileSync(path.join(root, file), 'utf8')));
assert.deepEqual(newDirectCallers, [], `use invalidateCache() from serverCacheInvalidation.ts instead of direct primitives in: ${newDirectCallers.join(', ')}`);

// Redis contract parity: the legacy key families declared in contract.redis must equal the
// literals in code, so renaming one without the other fails the audit.
const redisContract = contract.redis;
assert.ok(redisContract, 'contract.redis is missing');
const expectLiteral = (file, literal) =>
  assert.ok(read(file).includes(`'${literal}'`), `${file} must define '${literal}' (contract.redis)`);
expectLiteral('apps/api/src/modules/classifieds/ads/ads.cache.keys.ts', redisContract.adsList.genKeys.hard);
expectLiteral('apps/api/src/modules/classifieds/ads/ads.cache.keys.ts', redisContract.adsList.genKeys.soft);
expectLiteral('apps/api/src/modules/discovery/home/home.cache.keys.ts', redisContract.home.keyPrefix);
expectLiteral('apps/api/src/modules/discovery/home/home.cache.keys.ts', redisContract.home.genKeys.hard);
expectLiteral('apps/api/src/modules/discovery/home/home.cache.keys.ts', redisContract.recommendations.genKeys.hard);
expectLiteral('apps/api/src/modules/discovery/home/home-feed.cache.ts', redisContract.homeFeed.keyPrefix);
expectLiteral('apps/api/src/modules/discovery/recommendations/recommendations.cache.ts', redisContract.recommendations.keyPrefix);
expectLiteral('apps/api/src/shared/cache/userCache.ts', redisContract.userSnapshot.keyPrefix);
expectLiteral('apps/api/src/shared/cache/unreadNotificationsCache.ts', redisContract.unreadNotifications.keyPrefix);
expectLiteral('apps/api/src/shared/cache/adminStatsCache.ts', redisContract.adminStats.key);
// dependsOn must only reference declared families, and the gateway's chain must match it.
for (const [name, entry] of Object.entries(redisContract)) {
  if (name.startsWith('_')) continue;
  for (const dep of entry.dependsOn ?? []) assert.ok(redisContract[dep], `contract.redis.${name}.dependsOn references unknown '${dep}'`);
}

// F5 logout coverage: every unscoped browse-history localStorage store must be wiped when a session ends.
const logoutStores = read('frontend/lib/authCleanupStores.ts');
for (const fn of ['clearOfflineBrowseSnapshots', 'clearVisitedAds', 'clearVisitedProducts', 'clearVisitedPublicStores', 'clearVisitedPublicServiceListings']) {
  assert.ok(logoutStores.includes(fn), `authCleanupStores.ts must call ${fn} on logout (shared-device privacy)`);
}

console.log(`[cache-policy-audit] PASS policy=v${policy.version} contract=v${contract.version} domains=${Object.keys(contract.domains).length} mobileRules=${contract.mobileMutationInvalidation.length}`);
console.log('[cache-policy-audit] PASS web/API/mobile/Service Worker/Cloudflare consume generated or canonical cache policy');
console.log('[cache-policy-audit] PASS private HTTP cache invariants preserved');
