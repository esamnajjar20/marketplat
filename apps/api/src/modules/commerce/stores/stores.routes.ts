import { Router } from 'express';
import { storesController } from './stores.controller';
import {
  authenticate,
  optionalAuthenticateWithUserLookup,
} from '../../../middlewares/auth.middleware';
import { requireVerifiedEmail } from '../../../middlewares/requireVerifiedEmail.middleware';
import { requireAdmin } from '../../../middlewares/admin.middleware';
import { CACHE } from '../../../middlewares/cacheControl.middleware';
import { uploadMiddleware } from '../../../middlewares/upload.middleware';
import { storeMembersController } from './store-members.controller';
import {
  createStoreRateLimit,
  storeFollowRateLimit,
  storeReviewRateLimit,
  storeImagesRateLimit,
  // reuse the store-images limiter (30/hr)
  // as a bound on member invite/update/remove — same "small number of
  // legitimate changes while the owner dials in their store" shape as
  // logos/covers, and no new limiter definition needed for two small
  // mutations. A dedicated storeMembersRateLimit would be marginally
  // cleaner but the shape is identical.
  storeImagesRateLimit as storeMembersRateLimit,
} from '../../../middlewares/rateLimit.middleware';

export const storesRouter = Router();

// Public directory
storesRouter.get('/', CACHE.PUBLIC_LIST, storesController.getStores);

// Registered before /:id so "me"/"followed" are never swallowed as an
// :id param — same convention as service-listings.routes.ts's /me.
storesRouter.get('/me', authenticate, CACHE.NONE, storesController.getMyStore);
storesRouter.patch('/me', authenticate, storesController.updateMyStore);
storesRouter.get('/me/followed', authenticate, CACHE.NONE, storesController.getMyFollowedStores);

// STORE-ANALYTICS (Foundation v1): owner-only, same registration-order
// reasoning as /me/followed above.
storesRouter.get('/me/analytics', authenticate, CACHE.NONE, storesController.getMyStoreAnalytics);
storesRouter.post(
  '/me/feature-request',
  authenticate,
  requireVerifiedEmail,
  CACHE.NONE,
  storesController.requestFeature
);

// Logo/cover upload — same single-image pattern as POST /users/me/avatar.
// Registered alongside the other /me routes for the same "never
// swallowed as :id" reason.
storesRouter.post(
  '/me/logo',
  authenticate,
  requireVerifiedEmail,
  storeImagesRateLimit,
  uploadMiddleware,
  storesController.uploadLogo
);
storesRouter.post(
  '/me/cover',
  authenticate,
  requireVerifiedEmail,
  storeImagesRateLimit,
  uploadMiddleware,
  storesController.uploadCover
);

// ─── Store members (staff permissions) ───────────────────────────────────────
// Before /:id so "me/member-invites" is never swallowed as an :id.
storesRouter.get(
  '/me/memberships',
  authenticate,
  CACHE.NONE,
  storeMembersController.listMyActiveMemberships
);
storesRouter.get(
  '/me/member-invites',
  authenticate,
  CACHE.NONE,
  storeMembersController.listMyPendingInvites
);
storesRouter.post(
  '/me/member-invites/:memberId/accept',
  authenticate,
  storeMembersController.acceptInvite
);

storesRouter.post(
  '/',
  authenticate,
  requireVerifiedEmail,
  createStoreRateLimit,
  storesController.createStore
);

// Delegated store settings — MANAGER capability is enforced by the service.
// Keep these multi-segment routes before the generic /:id route for clarity.
storesRouter.get(
  '/:id/settings',
  authenticate,
  CACHE.NONE,
  storesController.getManagedStoreSettings
);
storesRouter.patch('/:id/settings', authenticate, storesController.updateManagedStoreSettings);
storesRouter.post(
  '/:id/logo',
  authenticate,
  requireVerifiedEmail,
  storeImagesRateLimit,
  uploadMiddleware,
  storesController.uploadManagedLogo
);
storesRouter.post(
  '/:id/cover',
  authenticate,
  requireVerifiedEmail,
  storeImagesRateLimit,
  uploadMiddleware,
  storesController.uploadManagedCover
);

// Members of a store — before generic /:id sub-routes that might conflict is fine;
// path is /:id/members so must stay after /me/* only.
storesRouter.get('/:id/members', authenticate, CACHE.NONE, storeMembersController.listMembers);
storesRouter.post(
  '/:id/members',
  authenticate,
  // these three mutations had no rate
  // limit at all — an owner or manager could loop any of them
  // arbitrarily (email spam via invite, role-flip spam, remove-then-
  // re-add churn). Reused the store-images limiter as the closest
  // fitting bucket (30 per hour per user).
  storeMembersRateLimit,
  storeMembersController.inviteMember
);
storesRouter.patch(
  '/:id/members/:memberId',
  authenticate,
  storeMembersRateLimit,
  storeMembersController.updateMemberRole
);
storesRouter.delete(
  '/:id/members/:memberId',
  authenticate,
  storeMembersRateLimit,
  storeMembersController.removeMember
);

// Combined public store-page payload. Soft auth adds viewer-only flags
// when a valid session is available; CACHE.NONE prevents cross-user cache leaks.
storesRouter.get(
  '/:id/page-data',
  optionalAuthenticateWithUserLookup,
  CACHE.NONE,
  storesController.getPublicStorePageData
);

// Public store page (legacy/detail consumers)
storesRouter.get('/:id', CACHE.STATIC_DETAIL, storesController.getPublicStore);

// Admin-only approval/blocking
// Admin store-type assignment lives under /admin/stores/:id/type; this
// public router intentionally exposes no admin mutation.
storesRouter.patch('/:id/status', authenticate, requireAdmin, storesController.updateStoreStatus);

// Follow / unfollow
storesRouter.post('/:id/follow', authenticate, storeFollowRateLimit, storesController.toggleFollow);

// Reviews
storesRouter.get('/:id/reviews', CACHE.SHORT, storesController.getStoreReviews);
storesRouter.post(
  '/:id/reviews',
  authenticate,
  requireVerifiedEmail,
  storeReviewRateLimit,
  storesController.createReview
);
