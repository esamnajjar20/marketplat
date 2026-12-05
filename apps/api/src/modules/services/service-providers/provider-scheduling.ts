import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { prisma } from '../../../config/prisma';
import { BadRequestError } from '../../../shared/errors/BadRequestError';
import { NotFoundError } from '../../../shared/errors/NotFoundError';
import { ForbiddenError } from '../../../shared/errors/ForbiddenError';
import { sellersRepository } from '../../identity/sellers/sellers.repository';
import { serviceProvidersRepository } from './service-providers.repository';
import { addDaysToDateStr, getZonedParts, zonedTimeToUtc } from '../../../shared/utils/marketTime';

const MAX_ACTIVE_TIME_OFF = 60;
const MAX_RANGE_DAYS = 365;

const dateStrSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD')
  .refine(value => new Date(`${value}T00:00:00.000Z`).toISOString().slice(0, 10) === value, {
    message: 'Invalid calendar date',
  });

export const createTimeOffSchema = z.object({
  body: z
    .object({
      startDate: dateStrSchema,
      endDate: dateStrSchema,
      reason: z.string().trim().max(200).optional(),
    })
    .refine(v => v.endDate >= v.startDate, {
      message: 'endDate must not be before startDate',
      path: ['endDate'],
    }),
});

export const timeOffIdSchema = z.object({ params: z.object({ id: z.string().min(1) }) });

const toDbDate = (dateStr: string): Date => new Date(`${dateStr}T00:00:00.000Z`);

const requireOwnProviderForScheduling = async (userId: string) => {
  const sellerProfile = await sellersRepository.findByUserId(userId);
  if (!sellerProfile) throw new NotFoundError('Seller profile not found', 'SELLER_NOT_FOUND');
  if (sellerProfile.suspended) {
    throw new ForbiddenError('Your seller account has been suspended.', 'SELLER_SUSPENDED');
  }
  const provider = await serviceProvidersRepository.findBySellerProfileId(sellerProfile.id);
  if (!provider) {
    throw new NotFoundError('Service provider profile not found', 'SERVICE_PROVIDER_NOT_FOUND');
  }
  return provider;
};

export const providerSchedulingService = {
  listMyTimeOff: async (userId: string) => {
    const provider = await requireOwnProviderForScheduling(userId);
    const today = toDbDate(getZonedParts(new Date()).dateStr);
    return prisma.providerTimeOff.findMany({
      where: { providerId: provider.id, endDate: { gte: today } },
      orderBy: [{ startDate: 'asc' }, { id: 'asc' }],
      take: MAX_ACTIVE_TIME_OFF,
    });
  },

  addMyTimeOff: async (
    userId: string,
    input: z.infer<typeof createTimeOffSchema>['body']
  ) => {
    const provider = await requireOwnProviderForScheduling(userId);
    const todayStr = getZonedParts(new Date()).dateStr;
    if (input.endDate < todayStr) {
      throw new BadRequestError('Time off must not end in the past.', 'TIME_OFF_IN_PAST');
    }
    const spanDays =
      (toDbDate(input.endDate).getTime() - toDbDate(input.startDate).getTime()) / 86_400_000;
    if (spanDays > MAX_RANGE_DAYS) {
      throw new BadRequestError('Time off range is too long.', 'TIME_OFF_RANGE_TOO_LONG');
    }
    const activeCount = await prisma.providerTimeOff.count({
      where: { providerId: provider.id, endDate: { gte: toDbDate(todayStr) } },
    });
    if (activeCount >= MAX_ACTIVE_TIME_OFF) {
      throw new BadRequestError('Too many time-off entries.', 'TIME_OFF_LIMIT_REACHED');
    }
    return prisma.providerTimeOff.create({
      data: {
        providerId: provider.id,
        startDate: toDbDate(input.startDate),
        endDate: toDbDate(input.endDate),
        reason: input.reason || null,
      },
    });
  },

  removeMyTimeOff: async (userId: string, id: string): Promise<void> => {
    const provider = await requireOwnProviderForScheduling(userId);
    const result = await prisma.providerTimeOff.deleteMany({
      where: { id, providerId: provider.id },
    });
    if (result.count !== 1) throw new NotFoundError('Time off not found', 'TIME_OFF_NOT_FOUND');
  },

  /** True when the Gaza-local calendar day falls inside a time-off range. */
  isDayOff: async (
    providerId: string,
    dateStr: string,
    db: Prisma.TransactionClient | typeof prisma = prisma
  ): Promise<boolean> => {
    const day = toDbDate(dateStr);
    const count = await db.providerTimeOff.count({
      where: { providerId, startDate: { lte: day }, endDate: { gte: day } },
    });
    return count > 0;
  },

  /** Appointments that occupy capacity on a Gaza-local day (cancelled/no-show free the slot). */
  countDayBookings: async (
    providerId: string,
    dateStr: string,
    db: Prisma.TransactionClient | typeof prisma = prisma
  ): Promise<number> => {
    const dayStart = zonedTimeToUtc(dateStr, '00:00');
    const dayEnd = zonedTimeToUtc(addDaysToDateStr(dateStr, 1), '00:00');
    return db.appointment.count({
      where: {
        providerId,
        status: { in: ['SCHEDULED', 'COMPLETED'] },
        scheduledStart: { gte: dayStart, lt: dayEnd },
      },
    });
  },
};
