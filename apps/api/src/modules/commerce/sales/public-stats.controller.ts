import { Request, Response, NextFunction } from 'express';
import { prisma } from '../../../config/prisma';
import { NotFoundError } from '../../../shared/errors/NotFoundError';
import { ForbiddenError } from '../../../shared/errors/ForbiddenError';
import { successResponse } from '../../../shared/types/api-response.types';

export const publicSalesStatsController = {
  getStoreStats: async (req: Request, res: Response, next: NextFunction) => {
    try {
      const slug = String(req.params.slug ?? '').trim();
      const store = await prisma.storeDetails.findUnique({
        where: { slug },
        include: {
          sellerProfile: {
            select: {
              verified: true,
              averageRating: true,
              totalRatings: true,
              suspended: true,
              user: { select: { isActive: true } },
            },
          },
        },
      });
      if (!store || store.status !== 'ACTIVE')
        throw new NotFoundError('Store not found.', 'STORE_NOT_FOUND');
      if (store.sellerProfile.suspended || !store.sellerProfile.user.isActive) {
        throw new ForbiddenError(
          'This account is blocked or unavailable.',
          'PUBLIC_ACCOUNT_BLOCKED'
        );
      }
      // Sales counts are a read projection maintained by the Go aggregate
      // worker. Keep the original query as a cold-start fallback only, so a
      // newly migrated store still renders correctly before its first flush.
      const cachedStats = await prisma.salesStatsCache.findUnique({
        where: { storeId: store.id },
        select: { totalSales: true, lastSaleAt: true, updatedAt: true },
      });
      // Treat a cache older than five minutes as unavailable. This protects
      // correctness during worker downtime while the normal rebuild cadence
      // is 20 seconds; it also makes a legacy pre-migration row a cold miss.
      const cacheIsFresh = Boolean(
        cachedStats && Date.now() - cachedStats.updatedAt.getTime() <= 5 * 60 * 1000
      );
      let aggregate: { totalSales: number | bigint; lastSaleAt: Date | null } | null =
        cacheIsFresh && cachedStats
          ? { totalSales: cachedStats.totalSales, lastSaleAt: cachedStats.lastSaleAt }
          : null;
      if (!aggregate) {
        const [fallback] = await prisma.$queryRaw<
          Array<{ totalSales: bigint; lastSaleAt: Date | null }>
        >`
          SELECT COUNT(*)::bigint AS "totalSales", MAX("soldAt") AS "lastSaleAt"
          FROM "sale_records"
          WHERE "storeId" = ${store.id}
            AND ("refundedAmount" < "totalPrice" OR ("totalPrice" = 0 AND "refundedAmount" = 0))
        `;
        aggregate = fallback ?? { totalSales: 0n, lastSaleAt: null };
      }
      res.json(
        successResponse('Public store sales stats fetched', {
          storeId: store.id,
          storeName: store.name,
          storeSlug: store.slug,
          totalSales: Number(aggregate.totalSales),
          averageRating: Number(store.sellerProfile.averageRating),
          reviewCount: store.sellerProfile.totalRatings,
          verifiedSeller: store.sellerProfile.verified,
          lastSaleAt: aggregate.lastSaleAt,
        })
      );
    } catch (e) {
      next(e);
    }
  },
};
