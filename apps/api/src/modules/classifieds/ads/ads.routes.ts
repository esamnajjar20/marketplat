import { Router } from 'express';
import { adsController } from './ads.controller';
import { adsPinController } from './ads-pin.controller';
import { adsRepublishController } from './ads-republish.controller';
import { authenticate } from '../../../middlewares/auth.middleware';
import { requireVerifiedEmail } from '../../../middlewares/requireVerifiedEmail.middleware';
import { uploadMultipleMiddleware } from '../../../middlewares/upload.middleware';
import { createAdRateLimit, addAdImagesRateLimit } from '../../../middlewares/rateLimit.middleware';
import { CACHE } from '../../../middlewares/cacheControl.middleware';

export const adsRouter = Router();

// Public (with Cache-Control headers)
adsRouter.get('/', CACHE.ADS_LIST, adsController.getAds); // 30s + 30s swr (edge: purge-aware)
adsRouter.get('/me', authenticate, CACHE.NONE, adsController.getMyAds);
// Must stay ahead of GET /:id — Express matches routes in registration
// order, and while '/me/stats' wouldn't actually collide with the
// single-segment '/:id' pattern, keeping every '/me/*' route grouped
// together here avoids relying on that distinction being obvious later.
adsRouter.get('/me/stats', authenticate, CACHE.NONE, adsController.getMyStats);
adsRouter.get('/search', CACHE.ADS_LIST, adsController.searchAds); // A-05: replaces /search module
adsRouter.get('/:id', CACHE.ADS_DETAIL, adsController.getAdById); // 30s + 30s swr (edge: purge-aware)
adsRouter.get('/:id/related', CACHE.ADS_LIST, adsController.getRelatedAds);
// View count write for the Workers read path (workers/cf-hot-api): that Worker serves GET /:id from
// Postgres and calls this after responding, so the Redis-deduped counter stays in Express.
adsRouter.post('/:id/view', CACHE.NONE, adsController.recordView);

// Protected
adsRouter.post(
  '/',
  authenticate,
  requireVerifiedEmail,
  createAdRateLimit,
  uploadMultipleMiddleware,
  adsController.createAd
);
adsRouter.patch('/:id', authenticate, adsController.updateAd);
adsRouter.post(
  '/:id/images',
  authenticate,
  requireVerifiedEmail,
  addAdImagesRateLimit,
  uploadMultipleMiddleware,
  adsController.addImages
);
adsRouter.delete('/:id/images', authenticate, adsController.removeImage);
// Gap #11: JSON body only (no files), so no multer/upload rate limit —
// just auth, same as PATCH /:id above.
adsRouter.put('/:id/images/reorder', authenticate, adsController.reorderImages);
adsRouter.delete('/:id', authenticate, adsController.deleteAd);

// TRACK-SELLER-PIN — body: { isPinned: boolean }
adsRouter.patch('/:id/pin', authenticate, adsPinController.setPinned);

// TRACK-REPUBLISH — clone SOLD/DELETED into a new ACTIVE ad
adsRouter.post(
  '/:id/republish',
  authenticate,
  requireVerifiedEmail,
  createAdRateLimit,
  adsRepublishController.republish
);
