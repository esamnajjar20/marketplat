import { z } from 'zod';
import { positiveMoneySchema, nonNegativeMoneySchema } from '@marketplat/contracts';
import {
  SaleEntityType,
  SalePaymentStatus,
  SaleTransferMethod,
  InstallmentStatus,
  ReturnReason,
} from '@prisma/client';
import { paginationQuerySchema } from '../../../shared/http/pagination';

const MAX_MONEY = 99_999_999.99; // Prisma Decimal(10,2) storage limit
const money = nonNegativeMoneySchema.max(MAX_MONEY);
const positiveMoney = positiveMoneySchema.max(MAX_MONEY);

export const createSaleSchema = z.object({
  body: z
    .object({
      manualItems: z
        .array(
          z.object({
            title: z.string().trim().min(1).max(300),
            quantity: z.coerce.number().int().positive().max(1_000_000),
            unitPrice: money,
          })
        )
        .min(2)
        .max(200)
        .optional(),
      items: z
        .array(
          z.object({
            productId: z.string().min(1),
            quantity: z.coerce.number().int().positive().max(1_000_000),
            unitPrice: money,
            costPrice: money.optional().nullable(),
            discount: money.default(0),
          })
        )
        .min(1)
        .max(200)
        .optional(),
      storeId: z.string().min(1).optional(),
      entityType: z.nativeEnum(SaleEntityType),
      entityId: z.string().min(1).optional(),
      entityTitle: z.string().trim().min(1).max(300),
      entityImageUrl: z.string().url().max(2000).optional().nullable(),
      quantity: z.coerce.number().int().positive().max(1_000_000).default(1),
      unitPrice: money,
      costPrice: money.optional().nullable(),
      currency: z.string().trim().min(3).max(8).default('ILS'),
      customerId: z.string().min(1).optional(),
      couponCode: z.string().trim().min(3).max(32).optional(),
      redeemPoints: z.coerce.number().int().positive().max(1_000_000).optional(),
      buyerName: z.string().trim().min(1).max(160),
      buyerPhone: z.string().trim().max(40).optional().nullable(),
      paymentStatus: z.nativeEnum(SalePaymentStatus).optional(),
      paidAmount: money.default(0),
      dueDate: z.coerce.date().optional().nullable(),
      note: z.string().trim().max(1000).optional().nullable(),
      internalNote: z.string().trim().max(2000).optional().nullable(),
      soldAt: z.coerce.date().optional(),
      serviceRequestId: z.string().min(1).optional(),
      payment: z
        .object({
          amount: positiveMoney,
          method: z.nativeEnum(SaleTransferMethod),
          transferRef: z.string().trim().max(160).optional(),
          note: z.string().trim().max(500).optional(),
        })
        .optional(),
      payments: z
        .array(
          z.object({
            amount: positiveMoney,
            method: z.nativeEnum(SaleTransferMethod),
            transferRef: z.string().trim().max(160).optional(),
            note: z.string().trim().max(500).optional(),
          })
        )
        .min(1)
        .max(10)
        .optional(),
      installments: z
        .array(
          z.object({
            installmentNo: z.coerce.number().int().positive(),
            amount: positiveMoney,
            dueDate: z.coerce.date(),
            note: z.string().trim().max(500).optional(),
          })
        )
        .max(60)
        .optional(),
    })
    .superRefine((data, ctx) => {
      if (data.entityType === 'FREE' && data.entityId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['entityId'],
          message: 'FREE sales cannot have entityId.',
        });
      }
      if (data.entityType === 'SERVICE' && !data.serviceRequestId && !data.entityId) {
        // A manually recorded service may use entityId; a linked service request is optional.
      }
      const legacyTotal = Math.round(data.unitPrice * data.quantity * 100) / 100;
      const itemsTotal = data.items?.reduce(
        (sum, item) => sum + Math.max(0, item.unitPrice - item.discount) * item.quantity,
        0
      );
      const manualItemsTotal = data.manualItems?.reduce(
        (sum, item) => sum + item.unitPrice * item.quantity,
        0
      );
      const total = Math.round((manualItemsTotal ?? itemsTotal ?? legacyTotal) * 100) / 100;
      if (!Number.isFinite(total) || total > MAX_MONEY) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['unitPrice'],
          message: 'Sale total exceeds the supported currency range.',
        });
      }
      if (data.manualItems && data.entityType !== 'FREE')
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['manualItems'],
          message: 'Manual line items are only supported for FREE sales.',
        });
      if (data.manualItems && data.items)
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['manualItems'],
          message: 'Use either manualItems or POS items, not both.',
        });
      if (data.items) {
        if (data.entityType !== 'PRODUCT')
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['items'],
            message: 'items are only supported for PRODUCT sales.',
          });
        if (data.items.some(item => item.discount > item.unitPrice))
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['items'],
            message: 'Item discount cannot exceed unit price.',
          });
      }
      if (data.paidAmount > total) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['paidAmount'],
          message: 'paidAmount cannot exceed total.',
        });
      }
      if (
        data.installments &&
        Math.round(data.installments.reduce((s, x) => s + x.amount, 0) * 100) / 100 >
          Math.round((total - (data.payment?.amount ?? data.paidAmount)) * 100) / 100
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['installments'],
          message: 'Installments cannot exceed the remaining due amount.',
        });
      }
      if (
        data.payment &&
        data.paidAmount > 0 &&
        Math.round(data.payment.amount * 100) !== Math.round(data.paidAmount * 100)
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['payment', 'amount'],
          message: 'payment.amount must match paidAmount when both are provided.',
        });
      }
      if (data.payment && data.payment.amount > total) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['payment', 'amount'],
          message: 'Payment cannot exceed total.',
        });
      }
      if (data.payments) {
        const sum = Math.round(data.payments.reduce((s, p) => s + p.amount, 0) * 100) / 100;
        if (sum !== Math.round(data.paidAmount * 100) / 100)
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['payments'],
            message: 'payments total must equal paidAmount.',
          });
        if (sum > total)
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['payments'],
            message: 'Payments cannot exceed total.',
          });
      }
    }),
});

export const updateSaleSchema = z.object({
  params: z.object({ id: z.string().min(1) }),
  body: z
    .object({
      buyerName: z.string().trim().min(1).max(160).optional(),
      buyerPhone: z.string().trim().max(40).nullable().optional(),
      note: z.string().trim().max(1000).nullable().optional(),
      internalNote: z.string().trim().max(2000).nullable().optional(),
      dueDate: z.coerce.date().nullable().optional(),
      soldAt: z.coerce.date().optional(),
      customerId: z.string().min(1).nullable().optional(),
      unitPrice: money.optional(),
      quantity: z.coerce.number().int().positive().max(1_000_000).optional(),
      // Mandatory when money, quantity or the linked customer changes (checked below).
      reason: z.string().trim().min(3).max(500).optional(),
    })
    .strict()
    .refine(
      b =>
        !(b.unitPrice !== undefined || b.quantity !== undefined || b.customerId !== undefined) ||
        !!b.reason,
      { message: 'reason is required when price, quantity or customer changes.', path: ['reason'] }
    ),
});

export const saleIdSchema = z.object({ params: z.object({ id: z.string().min(1) }) });

export const listSalesSchema = z.object({
  query: paginationQuerySchema
    .extend({
      status: z.nativeEnum(SalePaymentStatus).optional(),
      entityType: z.nativeEnum(SaleEntityType).optional(),
      customerId: z.string().optional(),
      storeId: z.string().optional(),
      q: z.string().trim().max(100).optional(),
      from: z.coerce.date().optional(),
      to: z.coerce.date().optional(),
    })
    .refine(q => !q.from || !q.to || q.to >= q.from, { message: 'to must be after from' }),
});

export const addPaymentSchema = z.object({
  params: z.object({ id: z.string().min(1) }),
  body: z.object({
    offlineOperationId: z.string().trim().min(1).max(128).optional(),
    amount: positiveMoney,
    method: z.nativeEnum(SaleTransferMethod),
    transferRef: z.string().trim().max(160).optional(),
    paidAt: z.coerce.date().optional(),
    note: z.string().trim().max(500).optional(),
  }),
});

const auditReasonSchema = z.string().trim().min(3).max(500);

export const updatePaymentSchema = z.object({
  params: z.object({ id: z.string().min(1), paymentId: z.string().min(1) }),
  body: z
    .object({
      amount: positiveMoney.optional(),
      method: z.nativeEnum(SaleTransferMethod).optional(),
      transferRef: z.string().trim().max(160).nullable().optional(),
      paidAt: z.coerce.date().optional(),
      // Mandatory: every correction to money already collected must be justified in the audit log.
      reason: auditReasonSchema,
    })
    .strict()
    .refine(
      b =>
        b.amount !== undefined ||
        b.method !== undefined ||
        b.transferRef !== undefined ||
        b.paidAt !== undefined,
      { message: 'Provide at least one field to change.' }
    ),
});

export const voidPaymentSchema = z.object({
  params: z.object({ id: z.string().min(1), paymentId: z.string().min(1) }),
  body: z.object({ reason: auditReasonSchema }).strict(),
});

export const removeSaleSchema = z.object({
  params: z.object({ id: z.string().min(1) }),
  body: z.object({ reason: auditReasonSchema.optional() }).strict().default({}),
});

// saleId / customerId are optional: without a filter the seller gets their latest changes.
export const auditLogQuerySchema = z.object({
  query: paginationQuerySchema.extend({
    saleId: z.string().min(1).optional(),
    customerId: z.string().min(1).optional(),
  }),
});

export const removeReturnSchema = z.object({
  params: z.object({ id: z.string().min(1), returnId: z.string().min(1) }),
  body: z.object({ reason: auditReasonSchema }).strict(),
});

export const scheduleInstallmentsSchema = z.object({
  params: z.object({ id: z.string().min(1) }),
  body: z
    .object({
      installments: z
        .array(
          z.object({
            amount: positiveMoney,
            dueDate: z.coerce.date(),
            note: z.string().trim().max(500).optional(),
          })
        )
        .min(1)
        .max(60),
    })
    .strict(),
});

export const returnSaleSchema = z.object({
  params: z.object({ id: z.string().min(1) }),
  body: z.object({
    offlineOperationId: z.string().trim().min(1).max(128).optional(),
    itemId: z.string().min(1).optional(),
    quantity: z.coerce.number().int().positive(),
    refundAmount: money,
    reason: z.nativeEnum(ReturnReason),
    reasonNote: z.string().trim().max(500).optional(),
    restockedToInventory: z.boolean().default(true),
  }),
});

export const statsPeriodSchema = z.object({
  query: z.object({
    from: z.coerce.date().optional(),
    to: z.coerce.date().optional(),
    period: z.enum(['day', 'week', 'month', 'year']).default('month'),
  }),
});

export const compareSchema = z.object({
  query: z.object({
    period: z.enum(['week', 'month', 'year']).default('month'),
  }),
});

export const topSchema = z.object({
  query: z.object({
    limit: z.coerce.number().int().min(1).max(50).default(10),
  }),
});

export type CreateSaleInput = z.infer<typeof createSaleSchema>['body'];
export type UpdateSaleInput = z.infer<typeof updateSaleSchema>['body'];
export type ListSalesQuery = z.infer<typeof listSalesSchema>['query'];
export type AddPaymentInput = z.infer<typeof addPaymentSchema>['body'];
export type UpdatePaymentInput = z.infer<typeof updatePaymentSchema>['body'];
export type VoidPaymentInput = z.infer<typeof voidPaymentSchema>['body'];
export type ReturnSaleInput = z.infer<typeof returnSaleSchema>['body'];
export type RemoveReturnInput = z.infer<typeof removeReturnSchema>['body'];
export type ScheduleInstallmentsInput = z.infer<typeof scheduleInstallmentsSchema>['body'];

export const updateCostSettingsSchema = z.object({
  body: z.object({ enabled: z.boolean() }),
});

export const updateProductCostSchema = z.object({
  params: z.object({ productId: z.string().min(1) }),
  body: z.object({ costPrice: money.nullable() }),
});

export type UpdateCostSettingsInput = z.infer<typeof updateCostSettingsSchema>['body'];
export type UpdateProductCostInput = z.infer<typeof updateProductCostSchema>['body'];

/**
 * Max rows the JSON report endpoint (GET /sales/reports) returns per request.
 * CSV reuses the filter fields but pages through the complete matching result
 * set in bounded batches; this JSON row limit does not cap CSV exports. Report
 * totals are computed over all matching sales in SQL.
 */
export const SALES_REPORT_JSON_MAX_LIMIT = 500;

export const reportQuerySchema = z.object({
  query: z
    .object({
      from: z.coerce.date().optional(),
      to: z.coerce.date().optional(),
      storeId: z.string().min(1).optional(),
      status: z.nativeEnum(SalePaymentStatus).optional(),
      page: z.coerce.number().int().min(1).max(10000).default(1),
      limit: z.coerce.number().int().min(1).max(5000).default(1000),
    })
    .refine(q => !q.from || !q.to || q.to >= q.from, { message: 'to must be after from' }),
});
export type ReportQuery = z.infer<typeof reportQuerySchema>['query'];

// Phase 10-11 endpoints intentionally require no client parameters: all data is
// scoped to the authenticated seller and the service owns the thresholds.

export const costProductsQuerySchema = z.object({
  query: z.object({
    page: z.coerce.number().int().min(1).max(1000).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    q: z.string().trim().max(100).optional(),
  }),
});
export type CostProductsQuery = z.infer<typeof costProductsQuerySchema>['query'];
