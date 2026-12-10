import { Request, Response, NextFunction } from 'express';
import { adsService } from './ads.service';
import {
  createAdSchema,
  updateAdSchema,
  getAdsSchema,
  getMyAdsSchema,
  adIdSchema,
  removeAdImageSchema,
  reorderAdImagesSchema,
  searchAdsSchema,
} from './ads.validation';
import { successResponse } from '../../../shared/types/api-response.types';
import { requireUser } from '../../../shared/auth/requireUser';
import { BadRequestError } from '../../../shared/errors/BadRequestError';
import { resolveDirectImageUploads } from '../../../shared/media/directImageUpload';
import { viewsBuffer } from '../../../shared/buffers/viewsBuffer';
import { directImagePublicIdsSchema } from '../../../shared/media/directImageValidation';

export const adsController = {
  createAd: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const user = requireUser(req);
      const { body } = createAdSchema.parse({ body: req.body });
      const files = (req.files as Express.Multer.File[]) || [];
      const directImagePublicIds = directImagePublicIdsSchema.parse(body.directImagePublicIds) ?? [];
      if (files.length && directImagePublicIds.length) {
        throw new BadRequestError('Use multipart files or direct image IDs, not both.', 'MIXED_IMAGE_UPLOAD_MODES');
      }
      const directUploads = directImagePublicIds.length
        ? await resolveDirectImageUploads(user.userId, 'ads', directImagePublicIds)
        : undefined;
      // the frontend's AdForm.validate() enforces "at
      // least one image" as a UI-only rule (see AdForm.tsx's
      // e.images = 'أضف صورة واحدة على الأقل' check) — nothing on the
      // backend actually enforced it. addImages (below) already checks
      // files.length === 0, but createAd had no equivalent, so any
      // direct API client (not just a malicious one — a load-testing
      // script hitting this endpoint directly is exactly this kind of
      // client) could publish an ad with zero images, bypassing what
      // every real user going through the UI is required to provide.
      //
      // TRACK-IMG-HOSTING: re-enabled under now that
      // config/env.ts's superRefine fails startup in production when
      // Cloudinary isn't configured — a working upload service is
      // therefore guaranteed by the time this line runs in production.
      // Dev/test can still create ads with zero images (Cloudinary
      // stays optional there), matching the corresponding it.skip
      // cases un-skipped in ads.controller.test.ts (search that file
      // for TRACK-IMG-HOSTING).
      //
      // this threw with no explicit code, so it
      // fell through to error.middleware.ts's generic 400 fallback
      // (VALIDATION_ERROR) — the user saw "البيانات المرسلة غير
      // صحيحة" with no indication the actual problem was a missing
      // photo. Now carries its own code so the frontend (see
      // ar/errors.ts's IMAGE_REQUIRED entry) can show a message that
      // actually names the problem.
      if (files.length === 0 && !directUploads?.length)
        throw new BadRequestError('At least one image is required', 'IMAGE_REQUIRED');
      // forward client offline op id for dedup
      const offlineOpId =
        (req.headers?.['x-offline-op-id'] as string | undefined) ||
        (req.headers['X-Offline-Op-Id'] as string | undefined) ||
        null;
      const ad = await adsService.createAd(user.userId, body, files, offlineOpId, directUploads, directImagePublicIds);
      res.status(201).json(successResponse('Ad created', ad));
    } catch (error) {
      next(error);
    }
  },

  getAds: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { query } = getAdsSchema.parse({ query: req.query });
      const result = await adsService.getAds(query);
      // no Cache-Control override here. The
      // route already applies CACHE.LIVE (30s + 30s swr, Vary: Authorization);
      // this handler used to overwrite it with 30s + 90s swr, silently
      // undoing CACHE-HTTP-STALENESS-01 for the ads list.
      res
        .status(200)
        .json(successResponse('Ads fetched', result.items, { pagination: result.meta }));
    } catch (error) {
      next(error);
    }
  },

  getAdById: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { params } = adIdSchema.parse({ params: req.params });
      const viewerIp = req.ip;
      const ad = await adsService.getAdById(params.id, viewerIp);
      res.status(200).json(successResponse('Ad fetched', ad));
    } catch (error) {
      next(error);
    }
  },

  // Counts one view (per-IP dedup lives in viewsBuffer). No DB read: unknown ids are
  // harmless because the flush only updates existing, non-deleted ads.
  recordView: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { params } = adIdSchema.parse({ params: req.params });
      void viewsBuffer.increment('AD', params.id, req.ip);
      res.status(204).end();
    } catch (error) {
      next(error);
    }
  },

  getMyAds: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const user = requireUser(req);
      // was getAdsSchema (no status field) — now getMyAdsSchema,
      // which accepts a user-supplied status scoped to ACTIVE/SOLD only.
      const { query } = getMyAdsSchema.parse({ query: req.query });
      const result = await adsService.getMyAds(user.userId, query);
      res
        .status(200)
        .json(successResponse('My ads fetched', result.items, { pagination: result.meta }));
    } catch (error) {
      next(error);
    }
  },

  // dedicated aggregate-stats endpoint for
  // DashboardStats.tsx — see ads.service.ts's getMyStats for why this
  // replaces the previous fetch-a-page-and-reduce-client-side approach.
  getMyStats: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const user = requireUser(req);
      const stats = await adsService.getMyStats(user.userId);
      res.status(200).json(successResponse('My stats fetched', stats));
    } catch (error) {
      next(error);
    }
  },

  getRelatedAds: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { params } = adIdSchema.parse({ params: req.params });
      const ads = await adsService.getRelatedAds(params.id);
      res.status(200).json(successResponse('Related ads fetched', ads));
    } catch (error) {
      next(error);
    }
  },

  updateAd: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const user = requireUser(req);
      const { params, body } = updateAdSchema.parse({ params: req.params, body: req.body });
      const ad = await adsService.updateAd(params.id, user.userId, user.role, body);
      res.status(200).json(successResponse('Ad updated', ad));
    } catch (error) {
      next(error);
    }
  },

  addImages: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const user = requireUser(req);
      const { params } = adIdSchema.parse({ params: req.params });
      const files = (req.files as Express.Multer.File[]) || [];
      const directImagePublicIds = directImagePublicIdsSchema.parse(req.body?.directImagePublicIds) ?? [];
      if (files.length && directImagePublicIds.length) {
        throw new BadRequestError('Use multipart files or direct image IDs, not both.', 'MIXED_IMAGE_UPLOAD_MODES');
      }
      const directUploads = directImagePublicIds.length
        ? await resolveDirectImageUploads(user.userId, 'ads', directImagePublicIds)
        : undefined;
      if (files.length === 0 && !directUploads?.length) throw new BadRequestError('No images provided');
      const offlineOpId = (req.headers?.['x-offline-op-id'] as string | undefined) || null;
      const ad = await adsService.addImages(params.id, user.userId, user.role, files, offlineOpId, directUploads, directImagePublicIds);
      res.status(200).json(successResponse('Images added', ad));
    } catch (error) {
      next(error);
    }
  },

  removeImage: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const user = requireUser(req);
      const { params, body } = removeAdImageSchema.parse({
        params: req.params,
        body: req.body,
      });
      const ad = await adsService.removeImage(params.id, user.userId, user.role, body.imageUrl);
      res.status(200).json(successResponse('Image removed', ad));
    } catch (error) {
      next(error);
    }
  },

  // Gap #11: mirrors addImages/removeImage exactly.
  reorderImages: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const user = requireUser(req);
      const { params, body } = reorderAdImagesSchema.parse({
        params: req.params,
        body: req.body,
      });
      const ad = await adsService.reorderImages(params.id, user.userId, user.role, body.images);
      res.status(200).json(successResponse('Images reordered', ad));
    } catch (error) {
      next(error);
    }
  },

  searchAds: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      // A-05: search handler lives here — no separate search module needed
      const { query } = searchAdsSchema.parse({ query: req.query });
      const { q, ...filters } = query;
      const result = await adsService.getAds({ ...filters, search: q }); // reuses same service method
      res
        .status(200)
        .json(successResponse('Search results', result.items, { pagination: result.meta }));
    } catch (error) {
      next(error);
    }
  },

  deleteAd: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const user = requireUser(req);
      const { params } = adIdSchema.parse({ params: req.params });
      const opHeader = req.headers?.['x-offline-op-id'];
      await adsService.deleteAd(params.id, user.userId, user.role, typeof opHeader === 'string' ? opHeader : null);
      res.status(200).json(successResponse('Ad deleted'));
    } catch (error) {
      next(error);
    }
  },
};
