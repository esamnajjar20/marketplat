import { Request, Response, NextFunction } from 'express';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { usersService } from './users.service';
import {
  updateProfileSchema,
  getUserByIdSchema,
  changePasswordSchema,
  deleteMeWithReauthSchema,
  updateNotificationPreferencesSchema,
  getPresenceSchema,
} from './users.validation';
import { successResponse } from '../../../shared/types/api-response.types';
import { requireUser } from '../../../shared/auth/requireUser';
import { getBearerToken } from '../../../middlewares/auth.middleware';
import { paginationQuerySchema } from '../../../shared/http/pagination';
import { BadRequestError } from '../../../shared/errors/BadRequestError';
import { getGoWorkerBaseUrl, getGoWorkerToken } from '../../../shared/go-worker/goWorkerConfig';
import { ServiceUnavailableError } from '../../../shared/errors/ServiceUnavailableError';
import { ErrorCode } from '../../../shared/errors/errorCodes';

export const usersController = {
  exportMyData: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const user = requireUser(req);
      const baseUrl = getGoWorkerBaseUrl();
      const token = getGoWorkerToken();
      if (!baseUrl || !token) {
        throw new ServiceUnavailableError(
          'خدمة تصدير البيانات غير متاحة حاليًا.',
          ErrorCode.USER_EXPORT_UNAVAILABLE
        );
      }
      const response = await fetch(`${baseUrl.replace(/\/$/, '')}/internal/exports/user.json`, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(9 * 60 * 1000),
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: user.userId }),
      });
      if (!response.ok || !response.body) {
        throw new ServiceUnavailableError(
          'تعذر إنشاء نسخة بيانات الحساب.',
          ErrorCode.USER_EXPORT_FAILED
        );
      }
      res.status(200);
      res.setHeader(
        'Content-Type',
        response.headers.get('content-type') ?? 'application/json; charset=utf-8'
      );
      res.setHeader(
        'Content-Disposition',
        response.headers.get('content-disposition') ??
          'attachment; filename="marketplat-my-data.json"'
      );
      res.setHeader('Cache-Control', 'no-store, private');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      await pipeline(Readable.fromWeb(response.body as any), res);
    } catch (error) {
      if (!res.headersSent) next(error);
      else res.destroy(error as Error);
    }
  },

  getMe: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const user = requireUser(req);
      const { value: result, status } = await usersService.getMeWithCacheStatus(user.userId);
      res.setHeader('X-Cache', status.toUpperCase());
      res.status(200).json(successResponse('Profile fetched', result));
    } catch (error) {
      next(error);
    }
  },
  getBootstrap: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const user = requireUser(req);
      const data = await usersService.getBootstrap(user.userId);
      res.status(200).json(successResponse('Bootstrap fetched', data));
    } catch (error) {
      next(error);
    }
  },

  touchPresence: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const user = requireUser(req);
      await usersService.touchPresence(user.userId);
      res.status(204).send();
    } catch (error) {
      next(error);
    }
  },

  getPresence: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const user = requireUser(req);
      const { query } = getPresenceSchema.parse({ query: req.query });
      const result = await usersService.getPresence(user.userId, query.ids);
      res.status(200).json(successResponse('Presence fetched', result));
    } catch (error) {
      next(error);
    }
  },

  getProfileInteractionState: async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const viewer = requireUser(req);
      const { params } = getUserByIdSchema.parse({ params: req.params });
      const result = await usersService.getProfileInteractionState(viewer.userId, params.id);
      res.status(200).json(successResponse('Profile interaction state fetched', result));
    } catch (error) {
      next(error);
    }
  },

  getUserById: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { params } = getUserByIdSchema.parse({ params: req.params });
      const result = await usersService.getUserById(params.id);
      res.status(200).json(successResponse('User fetched', result));
    } catch (error) {
      next(error);
    }
  },

  getUserAds: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { params } = getUserByIdSchema.parse({ params: req.params });
      // A-03: use shared pagination schema instead of inline definition
      const query = paginationQuerySchema.parse(req.query);
      const result = await usersService.getUserAds(params.id, query);
      res
        .status(200)
        .json(successResponse('User ads fetched', result.items, { pagination: result.meta }));
    } catch (error) {
      next(error);
    }
  },

  updateMe: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const user = requireUser(req);
      const { body } = updateProfileSchema.parse({ body: req.body });
      const result = await usersService.updateMe(user.userId, body);
      res.status(200).json(successResponse('Profile updated', result));
    } catch (error) {
      next(error);
    }
  },

  deleteMeWithReauth: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const user = requireUser(req);
      const { body } = deleteMeWithReauthSchema.parse({ body: req.body });
      await usersService.deleteMeWithReauth(user.userId, body.currentPassword);
      res.status(200).json(successResponse('Account deactivated'));
    } catch (error) {
      next(error);
    }
  },

  /**
   * PATCH /users/me/notifications — previously the
   * frontend's save button had no corresponding endpoint to call.
   */
  updateNotificationPreferences: async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const user = requireUser(req);
      const { body } = updateNotificationPreferencesSchema.parse({ body: req.body });
      const result = await usersService.updateNotificationPreferences(user.userId, body);
      res.status(200).json(successResponse('Notification preferences updated', result));
    } catch (error) {
      next(error);
    }
  },

  changePassword: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const user = requireUser(req);
      const { body } = changePasswordSchema.parse({ body: req.body });
      // pass the current access token so changePassword can
      // blacklist it — same extraction pattern as authController.logoutAll.
      // unified with auth.controller.
      const accessToken = getBearerToken(req);
      await usersService.changePassword(
        user.userId,
        body.currentPassword,
        body.newPassword,
        accessToken
      );
      res.status(200).json(successResponse('Password changed successfully'));
    } catch (error) {
      next(error);
    }
  },

  uploadAvatar: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const user = requireUser(req);
      if (!req.file) throw new BadRequestError('No image file was attached', 'NO_FILE_ATTACHED');

      const result = await usersService.uploadAvatar(user.userId, req.file);
      res.status(200).json(successResponse('Profile picture updated', result));
    } catch (error) {
      next(error);
    }
  },
};
