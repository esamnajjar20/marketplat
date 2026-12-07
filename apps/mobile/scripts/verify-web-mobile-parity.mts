#!/usr/bin/env node
// @ts-nocheck
/**
 * Static contract guards for the mobile parity implementation.
 * This intentionally tests real routes, API contracts, security boundaries,
 * and semantic tokens without requiring Expo, a simulator, or a running API.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AssertMessageFunction } from 'node:assert';





const here = dirname(fileURLToPath(import.meta.url));
const mobile = resolve(here, '..');
const repo = resolve(mobile, '../..');
const read = (path: string) => readFile(resolve(repo, path), 'utf8');
const checks: any[] = [];
function check(name: string|Error|AssertMessageFunction|undefined, condition: unknown) {
  assert.ok(condition, name);
  checks.push(name);
}

const [tokens, productDetail, adDetail, storeDetail, search, savedSearchesPage, serviceDetail, serviceList, serviceApi, productApi, adsApi,
  favoritesApi, offlineStorage, settings, sessionsPage, deletePage, deleteApi, followingPage, allAds, sellerDashboard,
  productService, userService, userRoutes, timeline, gallery, productCard, forYouPage, home, config] = await Promise.all([
  read('apps/mobile/src/theme/tokens.ts'),
  read('apps/mobile/app/products/[id].tsx'),
  read('apps/mobile/app/ads/[id].tsx'),
  read('apps/mobile/app/stores/[id].tsx'),
  (await Promise.all([read('apps/mobile/app/search.tsx'), read('apps/mobile/src/features/discovery/search-options.ts')])).join('\n'),
  read('apps/mobile/app/saved-searches.tsx'),
  read('apps/mobile/app/service-requests/[id].tsx'),
  read('apps/mobile/app/service-requests.tsx'),
  read('apps/mobile/src/features/services/services.api.ts'),
  read('apps/mobile/src/features/commerce/commerce.api.ts'),
  read('apps/mobile/src/features/ads/ads.api.ts'),
  read('apps/mobile/src/features/ads/favorites.api.ts'),
  read('apps/mobile/src/storage/saved-offline.ts'),
  Promise.all([read('apps/mobile/app/settings.tsx'), read('apps/mobile/src/features/settings/HelpSection.tsx')]).then((parts) => parts.join('\n')),
  read('apps/mobile/app/sessions.tsx'),
  read('apps/mobile/app/delete-account.tsx'),
  read('apps/mobile/src/features/account/delete-account.api.ts'),
  read('apps/mobile/app/following.tsx'),
  read('apps/mobile/app/ads.tsx'),
  read('apps/mobile/app/seller-dashboard.tsx'),
  read('apps/api/src/modules/commerce/products/products.service.ts'),
  read('apps/api/src/modules/identity/users/users.service.ts'),
  read('apps/api/src/modules/identity/users/users.routes.ts'),
  read('apps/mobile/src/components/ui/ServiceRequestTimeline.tsx'),
  read('apps/mobile/src/components/ui/MediaGallery.tsx'),
  read('apps/mobile/src/components/ui/ProductCard.tsx'),
  read('apps/mobile/app/for-you.tsx'),
  (await Promise.all([read('apps/mobile/app/index.tsx'), read('apps/mobile/src/features/discovery/HomeScreenParts.tsx')])).join('\n'),
  read('apps/mobile/app.json'),
]);

check('semantic colors match the MarketPlat v2 marketplace palette', tokens.includes("brand: '#07784F'") && tokens.includes("canvas: '#F4F6F8'") && tokens.includes("ink: '#0F172A'") && tokens.includes("muted: '#64748B'") && tokens.includes("border: '#E3E7ED'") && tokens.includes("accent: '#E8590C'") && tokens.includes("danger: '#C1443A'") && tokens.includes("success: '#3D7A54'") && tokens.includes("warning: '#D19A3D'"));
check('semantic spacing, radius, and light elevation tokens are present', tokens.includes('x4l: 48') && tokens.includes('x5l: 64') && tokens.includes('card: 20') && tokens.includes('modal: 16') && tokens.includes('shell: 20') && tokens.includes('sm: {') && tokens.includes('warningText'));
check('native appearance follows the system by default with an in-app override', config.includes('"userInterfaceStyle": "automatic"'));
check('product detail uses safe image gallery, favorite, attributes, ratings, and sharing', productDetail.includes('<MediaGallery') && productDetail.includes('<FavoriteButton') && productDetail.includes('<ProductAttributeList') && productDetail.includes('<RatingStars') && productDetail.includes('<ShareButton'));
check('product recommendations are one query per detail and use shared ProductCard', productDetail.includes('fetchMixedRecommendations(8, accessToken)') && productDetail.includes('<ProductCard') && !productDetail.includes('recommendationCard:'));
check('favorite API uses existing polymorphic routes', favoritesApi.includes('/api/v1/favorites/${entityType}/${encodeURIComponent(entityId)}/check') && favoritesApi.includes('/api/v1/favorites/${entityType}/${encodeURIComponent(entityId)}'));
check('ads expose view count and explicit offline save control', adDetail.includes('ad.views') && adDetail.includes('<SaveOfflineButton') && adDetail.includes('نصائح السلامة'));
check('offline bookmarks use separate encrypted SQLite table', offlineStorage.includes('openEncryptedDatabaseAsync') && offlineStorage.includes('saved_offline_resources') && offlineStorage.includes('PRIMARY KEY (kind, id)'));
check('search supports save-search, dynamic content types, and backend condition filter', search.includes("pathname: '/saved-searches'") && savedSearchesPage.includes('createSavedSearch') && search.includes("value: 'stores'") && search.includes("value: 'REFURBISHED'") && /condition:[\s\S]*?submittedFilters\.type === 'ads'[\s\S]*?submittedFilters\.condition/.test(search));
check('storefront exposes products, reviews, and about tabs with separate collections navigation and sharing', /key:\s*'products'/.test(storeDetail) && /key:\s*'reviews'/.test(storeDetail) && /key:\s*'about'/.test(storeDetail) && storeDetail.includes("pathname: '/collections/[id]'") && storeDetail.includes('fetchPublicCollections') && storeDetail.includes('<ShareButton'));
check('service request has standalone details, images, appointment, timeline, and role-gated actions', serviceDetail.includes('<MediaGallery') && serviceDetail.includes('<ServiceRequestTimeline') && serviceDetail.includes('role.provider') && serviceDetail.includes('request.appointment'));
check('service request list navigates to detail instead of bypassing quote flow', serviceList.includes("/service-requests/[id]") || serviceList.includes("pathname: '/service-requests/[id]'"));
check('service API fetches protected detail and carries price/dispute data', serviceApi.includes('fetchServiceRequest') && serviceApi.includes('agreedPrice') && serviceApi.includes('quotedPrice'));
check('active sessions support listing and revoking non-current sessions', sessionsPage.includes('fetchActiveSessions') && sessionsPage.includes('revokeActiveSession') && sessionsPage.includes('session.isCurrent'));
check('account deletion supports password and native Google step-up re-auth', deletePage.includes('deleteAccountAfterReauthentication') && deletePage.includes('beginNativeGoogleDeletion') && deletePage.includes('كلمة المرور الحالية') && deleteApi.includes('/api/v1/users/me/delete-confirmed'));
check('server verifies password and fails closed for OAuth-only profiles', userService.includes('comparePassword(currentPassword, user.passwordHash)') && userService.includes('OAUTH_REAUTH_REQUIRED'));
check('server route is authenticated and rate limited', /usersRouter\.post\(\s*['"]\/me\/delete-confirmed['"],\s*authenticate,\s*changePasswordRateLimit,/.test(userRoutes));
check('public product APIs redact account numbers and account holder names', productService.includes('sanitizePublicProductPaymentMethods') && productService.includes('paymentMethods: methods') && productService.includes('Redact after cache retrieval too'));
check('following list and all-ads listing routes exist', followingPage.includes('fetchUserFollowList') && allAds.includes('fetchPublicAds') && allAds.includes('page <='));
check('seller dashboard fetches store/seller/analytics in bounded requests', sellerDashboard.includes('fetchMyStore') && sellerDashboard.includes('fetchMySellerProfile') && sellerDashboard.includes('fetchMyStoreAnalytics'));
check('shared gallery has a fullscreen paged viewer and image counter', gallery.includes('<Modal') && gallery.includes('pagingEnabled') && gallery.includes('validImages.length'));
check('shared timeline is status-driven and avoids fabricated timestamps', timeline.includes('createdAt') && timeline.includes('respondedAt') && !timeline.includes('updatedAt'));
check('For You route exists and is reachable from the mobile homepage', forYouPage.includes('<DiscoveryFeedScreen forYou') && home.includes("pushOnce('/for-you')"));
check('shared ProductCard has grid and row variants', productCard.includes("layout?: 'row' | 'grid'") && productCard.includes('accessibilityLabel'));
check('legal/privacy/support links are available from settings', ['privacy', 'terms', 'contact', 'about'].every((path) => settings.includes(`/${path}`)));

console.log(`✅ Mobile web-parity static contract checks: ${checks.length}/${checks.length} passed.`);
for (const name of checks) console.log(`  ✓ ${name}`);
