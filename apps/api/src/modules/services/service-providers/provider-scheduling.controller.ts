import { NextFunction, Request, Response } from 'express';
import { requireUser } from '../../../shared/auth/requireUser';
import { successResponse } from '../../../shared/types/api-response.types';
import {
  createTimeOffSchema,
  providerSchedulingService,
  timeOffIdSchema,
} from './provider-scheduling';

export const providerSchedulingController = {
  list: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const user = requireUser(req);
      const items = await providerSchedulingService.listMyTimeOff(user.userId);
      res.status(200).json(successResponse('Time off fetched', items));
    } catch (error) {
      next(error);
    }
  },

  create: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const user = requireUser(req);
      const { body } = createTimeOffSchema.parse({ body: req.body });
      const created = await providerSchedulingService.addMyTimeOff(user.userId, body);
      res.status(201).json(successResponse('Time off created', created));
    } catch (error) {
      next(error);
    }
  },

  remove: async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const user = requireUser(req);
      const { params } = timeOffIdSchema.parse({ params: req.params });
      await providerSchedulingService.removeMyTimeOff(user.userId, params.id);
      res.status(200).json(successResponse('Time off removed', null));
    } catch (error) {
      next(error);
    }
  },
};
