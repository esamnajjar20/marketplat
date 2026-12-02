import { z } from 'zod';
import { positiveMoneySchema } from '@marketplat/contracts';
import { SaleTransferMethod } from '@prisma/client';
export const installmentIdSchema = z.object({ params: z.object({ id: z.string().min(1) }) });
export const payInstallmentSchema = installmentIdSchema.extend({
  body: z.object({
    amount: positiveMoneySchema.max(99_999_999.99),
    offlineOperationId: z.string().trim().min(8).max(128).optional(),
    method: z.nativeEnum(SaleTransferMethod).default('OTHER'),
    transferRef: z.string().trim().max(160).optional(),
  }),
});

const reasonSchema = z.string().trim().min(3).max(500);
export const updateInstallmentSchema = installmentIdSchema.extend({
  body: z
    .object({
      amount: positiveMoneySchema.max(99_999_999.99).optional(),
      dueDate: z.coerce.date().optional(),
      note: z.string().trim().max(500).nullable().optional(),
      reason: reasonSchema,
    })
    .strict()
    .refine(b => b.amount !== undefined || b.dueDate !== undefined || b.note !== undefined, {
      message: 'Provide at least one field to change.',
    }),
});
export const deleteInstallmentSchema = installmentIdSchema.extend({
  body: z.object({ reason: reasonSchema }).strict(),
});
export type UpdateInstallmentInput = z.infer<typeof updateInstallmentSchema>['body'];
