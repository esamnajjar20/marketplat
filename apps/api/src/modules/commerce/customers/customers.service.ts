import { Prisma, Customer } from '@prisma/client';
import { prisma } from '../../../config/prisma';
import { salesAuditService } from '../sales/sales-audit.service';
import { customersRepository } from './customers.repository';
import { CreateCustomerInput, UpdateCustomerInput } from './customers.validation';
import { ConflictError } from '../../../shared/errors/ConflictError';
import { NotFoundError } from '../../../shared/errors/NotFoundError';

const ARABIC_INDIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';

/** Folds Arabic-Indic digits (٠-٩) to Western so typed input meets stored data. */
const normalizeDigits = (value: string): string =>
  value.replace(/[٠-٩]/g, d => String(ARABIC_INDIC_DIGITS.indexOf(d)));

const normalizePhone = (phone?: string | null): string | null => {
  if (!phone) return null;
  return normalizeDigits(phone).replace(/[^\d+]/g, '') || null;
};

const phoneExists = (): ConflictError =>
  new ConflictError('A customer with this phone already exists.', 'CUSTOMER_PHONE_EXISTS');

async function withPhoneConflict<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      const target = error.meta?.target;
      if (
        Array.isArray(target) &&
        target.length === 2 &&
        target.includes('sellerId') &&
        target.includes('phone')
      ) {
        throw phoneExists();
      }
    }
    throw error;
  }
}

export const customersService = {
  normalizePhone,
  list: (
    sellerId: string,
    query: { page?: number; limit?: number; q?: string; dueOnly?: boolean }
  ) =>
    customersRepository.list(sellerId, query.q ? { ...query, q: normalizeDigits(query.q) } : query),
  summary: (sellerId: string) => customersRepository.summary(sellerId),
  overview: async (
    sellerId: string,
    query: { page?: number; limit?: number; q?: string; dueOnly?: boolean }
  ) => {
    const [summaryResult, customersResult] = await Promise.allSettled([
      customersRepository.summary(sellerId),
      customersService.list(sellerId, query),
    ]);
    return {
      summary: summaryResult.status === 'fulfilled' ? summaryResult.value : null,
      customers: customersResult.status === 'fulfilled' ? customersResult.value : null,
      failures: {
        summary: summaryResult.status === 'rejected',
        customers: customersResult.status === 'rejected',
      },
    };
  },
  search: (sellerId: string, q: string) => customersRepository.search(sellerId, normalizeDigits(q)),
  getById: async (sellerId: string, id: string) => {
    const customer = await customersRepository.findBySellerAndId(sellerId, id);
    if (!customer) throw new NotFoundError('Customer not found.', 'CUSTOMER_NOT_FOUND');
    return customer;
  },
  create: async (sellerId: string, input: CreateCustomerInput) => {
    const phone = normalizePhone(input.phone);
    if (phone) {
      const existing = await customersRepository.findByPhone(sellerId, phone);
      if (existing) throw phoneExists();
    }
    return withPhoneConflict(() =>
      customersRepository.create({
        seller: { connect: { id: sellerId } },
        name: input.name,
        phone,
        email: input.email ?? null,
        address: input.address ?? null,
        note: input.note ?? null,
        tags: input.tags,
      })
    );
  },
  update: async (sellerId: string, id: string, input: UpdateCustomerInput) => {
    const phone = input.phone === undefined ? undefined : normalizePhone(input.phone);
    if (phone) {
      const existing = await customersRepository.findByPhone(sellerId, phone);
      if (existing && existing.id !== id) throw phoneExists();
    }
    const data: Prisma.CustomerUpdateInput = {
      ...input,
      ...(input.phone !== undefined ? { phone } : {}),
    };
    const changedKeys = Object.keys(data) as Array<keyof Customer>;
    return withPhoneConflict(() =>
      prisma.$transaction(async tx => {
        // Lock, then read: the audit "before" must be what is really stored, not a pre-transaction snapshot.
        const locked = await tx.$queryRaw<Array<{ id: string }>>(
          Prisma.sql`SELECT "id" FROM "sales_customers" WHERE "id" = ${id} AND "sellerId" = ${sellerId} FOR UPDATE`
        );
        if (!locked.length) throw new NotFoundError('Customer not found.', 'CUSTOMER_NOT_FOUND');
        const before = await tx.customer.findUnique({ where: { id } });
        if (!before) throw new NotFoundError('Customer not found.', 'CUSTOMER_NOT_FOUND');
        const updated = await tx.customer.update({ where: { id }, data });
        await salesAuditService.record(tx, {
          sellerId,
          actorId: sellerId,
          action: 'CUSTOMER_UPDATED',
          entityType: 'CUSTOMER',
          entityId: id,
          customerId: id,
          before: Object.fromEntries(changedKeys.map(k => [k, before[k]])),
          after: Object.fromEntries(changedKeys.map(k => [k, updated[k]])),
        });
        return updated;
      })
    );
  },
  remove: async (sellerId: string, id: string, reason?: string) => {
    const customer = await customersRepository.findBySellerAndId(sellerId, id);
    if (!customer) throw new NotFoundError('Customer not found.', 'CUSTOMER_NOT_FOUND');
    await prisma.$transaction(async tx => {
      // Re-check under a row lock: a payment settling the last debt (or a new credit sale)
      // must not interleave with the delete.
      const locked = await tx.$queryRaw<Array<{ id: string; totalDue: unknown }>>(
        Prisma.sql`SELECT "id", "totalDue" FROM "sales_customers" WHERE "id" = ${id} AND "sellerId" = ${sellerId} FOR UPDATE`
      );
      if (!locked.length) throw new NotFoundError('Customer not found.', 'CUSTOMER_NOT_FOUND');
      if (Number(locked[0]?.totalDue ?? 0) > 0) {
        throw new ConflictError(
          'This customer still owes money. Settle or correct the debt before deleting.',
          'CUSTOMER_HAS_DUE'
        );
      }
      const { sales, ...profile } = customer;
      await salesAuditService.record(tx, {
        sellerId,
        actorId: sellerId,
        action: 'CUSTOMER_DELETED',
        entityType: 'CUSTOMER',
        entityId: id,
        customerId: id,
        reason: reason ?? null,
        before: { ...profile, linkedSalesCount: sales.length },
      });
      // Sales keep their history: SaleRecord.customerId is ON DELETE SET NULL and buyerName/phone are copied on the sale.
      await tx.customer.delete({ where: { id } });
    });
  },
};
