import { NextFunction, Request, Response, Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../../config/prisma';
import { authenticate } from '../../../middlewares/auth.middleware';
import { CACHE } from '../../../middlewares/cacheControl.middleware';
import { BadRequestError } from '../../../shared/errors/BadRequestError';
import { NotFoundError } from '../../../shared/errors/NotFoundError';
import { requireUser } from '../../../shared/auth/requireUser';
import { successResponse } from '../../../shared/types/api-response.types';

const MAX_QUICK_REPLIES = 20;

const bodySchema = z.object({
  title: z.string().trim().min(1).max(60),
  body: z.string().trim().min(1).max(500),
});
const createSchema = z.object({ body: bodySchema });
const updateSchema = z.object({
  params: z.object({ id: z.string().min(1) }),
  body: bodySchema
    .partial()
    .refine(v => Object.keys(v).length > 0, { message: 'Nothing to update' }),
});
const idSchema = z.object({ params: z.object({ id: z.string().min(1) }) });

export const quickRepliesService = {
  list: (userId: string) =>
    prisma.quickReply.findMany({
      where: { userId },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      take: MAX_QUICK_REPLIES,
    }),

  create: async (userId: string, input: z.infer<typeof bodySchema>) => {
    const count = await prisma.quickReply.count({ where: { userId } });
    if (count >= MAX_QUICK_REPLIES) {
      throw new BadRequestError('Quick reply limit reached.', 'QUICK_REPLY_LIMIT_REACHED');
    }
    return prisma.quickReply.create({ data: { userId, ...input, sortOrder: count } });
  },

  update: async (userId: string, id: string, input: Partial<z.infer<typeof bodySchema>>) => {
    const result = await prisma.quickReply.updateMany({ where: { id, userId }, data: input });
    if (result.count !== 1)
      throw new NotFoundError('Quick reply not found', 'QUICK_REPLY_NOT_FOUND');
    return prisma.quickReply.findUniqueOrThrow({ where: { id } });
  },

  remove: async (userId: string, id: string) => {
    const result = await prisma.quickReply.deleteMany({ where: { id, userId } });
    if (result.count !== 1)
      throw new NotFoundError('Quick reply not found', 'QUICK_REPLY_NOT_FOUND');
  },
};

const handler =
  (fn: (req: Request, res: Response) => Promise<void>) =>
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      await fn(req, res);
    } catch (error) {
      next(error);
    }
  };

export const quickRepliesRouter = Router();

quickRepliesRouter.get(
  '/',
  authenticate,
  CACHE.NONE,
  handler(async (req, res) => {
    const items = await quickRepliesService.list(requireUser(req).userId);
    res.status(200).json(successResponse('Quick replies fetched', items));
  })
);
quickRepliesRouter.post(
  '/',
  authenticate,
  CACHE.NONE,
  handler(async (req, res) => {
    const { body } = createSchema.parse({ body: req.body });
    const created = await quickRepliesService.create(requireUser(req).userId, body);
    res.status(201).json(successResponse('Quick reply created', created));
  })
);
quickRepliesRouter.patch(
  '/:id',
  authenticate,
  CACHE.NONE,
  handler(async (req, res) => {
    const { params, body } = updateSchema.parse({ params: req.params, body: req.body });
    const updated = await quickRepliesService.update(requireUser(req).userId, params.id, body);
    res.status(200).json(successResponse('Quick reply updated', updated));
  })
);
quickRepliesRouter.delete(
  '/:id',
  authenticate,
  CACHE.NONE,
  handler(async (req, res) => {
    const { params } = idSchema.parse({ params: req.params });
    await quickRepliesService.remove(requireUser(req).userId, params.id);
    res.status(200).json(successResponse('Quick reply deleted', null));
  })
);
