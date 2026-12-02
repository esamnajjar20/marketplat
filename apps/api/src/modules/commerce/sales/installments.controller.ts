import { Request, Response, NextFunction } from 'express';
import { installmentsService } from './installments.service';
import {
  payInstallmentSchema,
  updateInstallmentSchema,
  deleteInstallmentSchema,
} from './installments.validation';
import { requireUser } from '../../../shared/auth/requireUser';
import { successResponse } from '../../../shared/types/api-response.types';
export const installmentsController = {
  overview: async (req: Request, res: Response, next: NextFunction) => {
    try {
      const u = requireUser(req);
      res.json(
        successResponse(
          'Installments overview fetched',
          await installmentsService.overview(u.userId)
        )
      );
    } catch (e) {
      next(e);
    }
  },
  upcoming: async (req: Request, res: Response, next: NextFunction) => {
    try {
      const u = requireUser(req);
      res.json(
        successResponse(
          'Upcoming installments fetched',
          await installmentsService.upcoming(u.userId)
        )
      );
    } catch (e) {
      next(e);
    }
  },
  overdue: async (req: Request, res: Response, next: NextFunction) => {
    try {
      const u = requireUser(req);
      res.json(
        successResponse('Overdue installments fetched', await installmentsService.overdue(u.userId))
      );
    } catch (e) {
      next(e);
    }
  },
  pay: async (req: Request, res: Response, next: NextFunction) => {
    try {
      const u = requireUser(req);
      const p = payInstallmentSchema.parse({ params: req.params, body: req.body });
      res.json(
        successResponse(
          'Installment paid',
          await installmentsService.pay(
            u.userId,
            p.params.id,
            p.body.amount,
            p.body.offlineOperationId,
            p.body.method,
            p.body.transferRef
          )
        )
      );
    } catch (e) {
      next(e);
    }
  },
  update: async (req: Request, res: Response, next: NextFunction) => {
    try {
      const u = requireUser(req);
      const p = updateInstallmentSchema.parse({ params: req.params, body: req.body });
      res.json(
        successResponse(
          'Installment updated',
          await installmentsService.update(u.userId, p.params.id, p.body)
        )
      );
    } catch (e) {
      next(e);
    }
  },
  remove: async (req: Request, res: Response, next: NextFunction) => {
    try {
      const u = requireUser(req);
      const p = deleteInstallmentSchema.parse({ params: req.params, body: req.body });
      await installmentsService.remove(u.userId, p.params.id, p.body.reason);
      res.json(successResponse('Installment deleted'));
    } catch (e) {
      next(e);
    }
  },
};
