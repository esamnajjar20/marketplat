import { Prisma } from '@prisma/client';
import { prisma } from '../../../config/prisma';
import { getPaginationParams, buildPaginationMeta } from '../../../shared/http/pagination';

export type SalesAuditAction =
  | 'PAYMENT_UPDATED'
  | 'PAYMENT_VOIDED'
  | 'INSTALLMENT_UPDATED'
  | 'INSTALLMENT_DELETED'
  | 'SALE_UPDATED'
  | 'SALE_DELETED'
  | 'RETURN_VOIDED'
  | 'INSTALLMENTS_SCHEDULED'
  | 'CUSTOMER_UPDATED'
  | 'CUSTOMER_DELETED';

export type SalesAuditEntity = 'PAYMENT' | 'INSTALLMENT' | 'SALE' | 'CUSTOMER' | 'RETURN';

type AuditClient = Prisma.TransactionClient | typeof prisma;

export interface SalesAuditInput {
  sellerId: string;
  actorId: string;
  action: SalesAuditAction;
  entityType: SalesAuditEntity;
  entityId: string;
  saleId?: string | null;
  customerId?: string | null;
  reason?: string | null;
  before?: unknown;
  after?: unknown;
}

/** Decimal/Date aware snapshot so the JSON column stores plain numbers and ISO strings. */
const snapshot = (value: unknown): Prisma.InputJsonValue | typeof Prisma.JsonNull =>
  value === undefined || value === null
    ? Prisma.JsonNull
    : (JSON.parse(
        JSON.stringify(value, (_key, v) =>
          v !== null &&
          typeof v === 'object' &&
          typeof (v as { toFixed?: unknown }).toFixed === 'function'
            ? Number(v)
            : v
        )
      ) as Prisma.InputJsonValue);

export const salesAuditService = {
  /**
   * Always call with the surrounding transaction client: the audit row must commit
   * or roll back together with the change it describes.
   */
  record: (client: AuditClient, input: SalesAuditInput) =>
    client.salesAuditEntry.create({
      data: {
        sellerId: input.sellerId,
        actorId: input.actorId,
        action: input.action,
        entityType: input.entityType,
        entityId: input.entityId,
        saleId: input.saleId ?? null,
        customerId: input.customerId ?? null,
        reason: input.reason ?? null,
        before: snapshot(input.before),
        after: snapshot(input.after),
      },
    }),

  list: async (
    sellerId: string,
    filter: { saleId?: string; customerId?: string; page?: number; limit?: number }
  ) => {
    const { page, limit, skip, take } = getPaginationParams(filter);
    const where: Prisma.SalesAuditEntryWhereInput = {
      sellerId,
      ...(filter.saleId ? { saleId: filter.saleId } : {}),
      ...(filter.customerId ? { customerId: filter.customerId } : {}),
    };
    const [items, total] = await prisma.$transaction([
      prisma.salesAuditEntry.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip,
        take,
      }),
      prisma.salesAuditEntry.count({ where }),
    ]);
    return { items, meta: buildPaginationMeta(total, page, limit) };
  },
};
