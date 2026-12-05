import { NextFunction, Request, Response, Router } from 'express';
import { z } from 'zod';
import { DiscountType, Prisma } from '@prisma/client';
import { positiveMoneySchema, nonNegativeMoneySchema } from '@marketplat/contracts';
import { prisma } from '../../../config/prisma';
import { authenticate } from '../../../middlewares/auth.middleware';
import { BadRequestError } from '../../../shared/errors/BadRequestError';
import { ConflictError } from '../../../shared/errors/ConflictError';
import { NotFoundError } from '../../../shared/errors/NotFoundError';
import { requireUser } from '../../../shared/auth/requireUser';
import { successResponse } from '../../../shared/types/api-response.types';
import { requireStoreAccess } from '../stores/store-members.service';
import {
  assertCouponUsable,
  computeCouponDiscount,
  normalizeCouponCode,
  type CouponRules,
} from './coupons-math';

const MAX_COUPONS_PER_STORE = 100;
const MAX_MONEY = 99_999_999.99;

const codeSchema = z
  .string()
  .trim()
  .min(3)
  .max(32)
  .regex(/^[A-Za-z0-9_-]+$/, 'Only letters, digits, - and _')
  .transform(normalizeCouponCode);

const fields = {
  description: z.string().trim().max(200).nullable().optional(),
  discountType: z.nativeEnum(DiscountType),
  discountValue: positiveMoneySchema.max(MAX_MONEY),
  minPurchase: nonNegativeMoneySchema.max(MAX_MONEY).nullable().optional(),
  startsAt: z.coerce.date().nullable().optional(),
  endsAt: z.coerce.date().nullable().optional(),
  maxUses: z.coerce.number().int().positive().nullable().optional(),
  isActive: z.boolean().optional(),
};

const percentOk = (d: { discountType?: DiscountType; discountValue?: number }) =>
  d.discountType !== 'PERCENTAGE' || d.discountValue === undefined || d.discountValue <= 100;
const windowOk = (d: { startsAt?: Date | null; endsAt?: Date | null }) =>
  !d.startsAt || !d.endsAt || d.endsAt > d.startsAt;

const createSchema = z.object({
  body: z
    .object({ storeId: z.string().min(1), code: codeSchema, ...fields })
    .refine(percentOk, {
      message: 'A percentage discount cannot exceed 100',
      path: ['discountValue'],
    })
    .refine(windowOk, { message: 'endsAt must be after startsAt', path: ['endsAt'] }),
});
const updateSchema = z.object({
  params: z.object({ id: z.string().min(1) }),
  body: z
    .object(fields)
    .partial()
    .refine(v => Object.keys(v).length > 0, { message: 'Nothing to update' })
    .refine(percentOk, {
      message: 'A percentage discount cannot exceed 100',
      path: ['discountValue'],
    })
    .refine(windowOk, { message: 'endsAt must be after startsAt', path: ['endsAt'] }),
});
const idSchema = z.object({ params: z.object({ id: z.string().min(1) }) });
const listSchema = z.object({ query: z.object({ storeId: z.string().min(1) }) });
const previewSchema = z.object({
  body: z.object({
    storeId: z.string().min(1),
    code: codeSchema,
    subtotal: positiveMoneySchema.max(MAX_MONEY),
  }),
});

const toRules = (c: {
  isActive: boolean;
  discountType: DiscountType;
  discountValue: Prisma.Decimal;
  minPurchase: Prisma.Decimal | null;
  startsAt: Date | null;
  endsAt: Date | null;
  maxUses: number | null;
  usageCount: number;
}): CouponRules => ({
  ...c,
  discountValue: Number(c.discountValue),
  minPurchase: c.minPurchase === null ? null : Number(c.minPurchase),
});

const loadOwned = async (userId: string, id: string) => {
  const coupon = await prisma.coupon.findUnique({ where: { id } });
  if (!coupon) throw new NotFoundError('Coupon not found.', 'COUPON_NOT_FOUND');
  await requireStoreAccess(userId, coupon.storeId, 'managePromotions');
  return coupon;
};

export const couponsService = {
  list: async (userId: string, storeId: string) => {
    await requireStoreAccess(userId, storeId, 'managePromotions');
    return prisma.coupon.findMany({
      where: { storeId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: MAX_COUPONS_PER_STORE,
    });
  },

  create: async (userId: string, input: z.infer<typeof createSchema>['body']) => {
    await requireStoreAccess(userId, input.storeId, 'managePromotions');
    const count = await prisma.coupon.count({ where: { storeId: input.storeId } });
    if (count >= MAX_COUPONS_PER_STORE)
      throw new BadRequestError('Coupon limit reached.', 'COUPON_LIMIT_REACHED');
    try {
      return await prisma.coupon.create({ data: input });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
        throw new ConflictError('This coupon code already exists.', 'COUPON_CODE_EXISTS');
      throw error;
    }
  },

  update: async (userId: string, id: string, input: z.infer<typeof updateSchema>['body']) => {
    const existing = await loadOwned(userId, id);
    // The cross-field rules must hold against the stored values too.
    const type = input.discountType ?? existing.discountType;
    const value = input.discountValue ?? Number(existing.discountValue);
    if (type === 'PERCENTAGE' && value > 100)
      throw new BadRequestError('A percentage discount cannot exceed 100.', 'INVALID_DISCOUNT');
    const startsAt = input.startsAt === undefined ? existing.startsAt : input.startsAt;
    const endsAt = input.endsAt === undefined ? existing.endsAt : input.endsAt;
    if (startsAt && endsAt && endsAt <= startsAt)
      throw new BadRequestError('endsAt must be after startsAt.', 'INVALID_WINDOW');
    return prisma.coupon.update({ where: { id }, data: input });
  },

  remove: async (userId: string, id: string) => {
    await loadOwned(userId, id);
    // Past sales keep couponCode/couponDiscount; the FK is SET NULL.
    await prisma.coupon.delete({ where: { id } });
  },

  /** Looks the code up and checks it against a subtotal. Read-only: does not consume a use. */
  resolve: async (storeId: string, code: string, subtotal: number) => {
    const coupon = await prisma.coupon.findUnique({
      where: { storeId_code: { storeId, code: normalizeCouponCode(code) } },
    });
    if (!coupon) throw new NotFoundError('Coupon not found.', 'COUPON_NOT_FOUND');
    assertCouponUsable(toRules(coupon), subtotal);
    return { coupon, discount: computeCouponDiscount(toRules(coupon), subtotal) };
  },

  preview: async (userId: string, input: z.infer<typeof previewSchema>['body']) => {
    await requireStoreAccess(userId, input.storeId, 'manageProducts');
    const { coupon, discount } = await couponsService.resolve(
      input.storeId,
      input.code,
      input.subtotal
    );
    return {
      couponId: coupon.id,
      code: coupon.code,
      discount,
      total: Math.round((input.subtotal - discount) * 100) / 100,
    };
  },

  /**
   * Consume one use inside the caller's sale transaction. The guarded UPDATE is atomic,
   * so two concurrent checkouts cannot both take the last use.
   */
  consume: async (tx: Prisma.TransactionClient, couponId: string) => {
    const updated = await tx.$executeRaw(
      Prisma.sql`UPDATE "coupons" SET "usageCount" = "usageCount" + 1
        WHERE "id" = ${couponId} AND "isActive" = true
          AND ("maxUses" IS NULL OR "usageCount" < "maxUses")`
    );
    if (updated !== 1) throw new ConflictError('Coupon usage limit reached.', 'COUPON_EXHAUSTED');
  },

  release: (tx: Prisma.TransactionClient, couponId: string) =>
    tx.$executeRaw(
      Prisma.sql`UPDATE "coupons" SET "usageCount" = "usageCount" - 1
        WHERE "id" = ${couponId} AND "usageCount" > 0`
    ),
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

export const couponsRouter = Router();
couponsRouter.use(authenticate);

couponsRouter.get(
  '/',
  handler(async (req, res) => {
    const { query } = listSchema.parse({ query: req.query });
    const items = await couponsService.list(requireUser(req).userId, query.storeId);
    res.status(200).json(successResponse('Coupons fetched', items));
  })
);
couponsRouter.post(
  '/preview',
  handler(async (req, res) => {
    const { body } = previewSchema.parse({ body: req.body });
    res
      .status(200)
      .json(
        successResponse(
          'Coupon checked',
          await couponsService.preview(requireUser(req).userId, body)
        )
      );
  })
);
couponsRouter.post(
  '/',
  handler(async (req, res) => {
    const { body } = createSchema.parse({ body: req.body });
    res
      .status(201)
      .json(
        successResponse(
          'Coupon created',
          await couponsService.create(requireUser(req).userId, body)
        )
      );
  })
);
couponsRouter.patch(
  '/:id',
  handler(async (req, res) => {
    const { params, body } = updateSchema.parse({ params: req.params, body: req.body });
    res
      .status(200)
      .json(
        successResponse(
          'Coupon updated',
          await couponsService.update(requireUser(req).userId, params.id, body)
        )
      );
  })
);
couponsRouter.delete(
  '/:id',
  handler(async (req, res) => {
    const { params } = idSchema.parse({ params: req.params });
    await couponsService.remove(requireUser(req).userId, params.id);
    res.status(200).json(successResponse('Coupon deleted'));
  })
);
