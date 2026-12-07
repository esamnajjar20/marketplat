import { SaleEntityType, SaleTransferMethod, SalePaymentStatus, ReturnReason } from '@prisma/client';
import {
  createSaleSchema, updateSaleSchema, saleIdSchema, listSalesSchema, addPaymentSchema,
  updatePaymentSchema, voidPaymentSchema, removeSaleSchema, auditLogQuerySchema, removeReturnSchema,
  scheduleInstallmentsSchema, returnSaleSchema, statsPeriodSchema, compareSchema, topSchema,
  updateCostSettingsSchema, updateProductCostSchema, reportQuerySchema, costProductsQuerySchema,
} from '../../src/modules/commerce/sales/sales.validation';

const method = Object.values(SaleTransferMethod)[0];
const status = Object.values(SalePaymentStatus)[0];
const reason = Object.values(ReturnReason)[0];

const ok = (schema: { safeParse: (v: unknown) => { success: boolean } }, value: unknown) => schema.safeParse(value).success;
const messages = (schema: { safeParse: (v: unknown) => { success: boolean; error?: { issues: Array<{ message: string }> } } }, value: unknown) =>
  (schema.safeParse(value).error?.issues ?? []).map((i) => i.message);

const base = { entityType: 'FREE', entityTitle: 'Item', unitPrice: 100, buyerName: 'Ali' };
const create = (body: Record<string, unknown>) => ({ body: { ...base, ...body } });

describe('createSaleSchema', () => {
  it('accepts a minimal FREE sale and applies defaults', () => {
    const r = createSaleSchema.safeParse(create({}));
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.body.quantity).toBe(1);
      expect(r.data.body.currency).toBe('ILS');
      expect(r.data.body.paidAmount).toBe(0);
    }
  });
  it('rejects FREE sales with an entityId', () => {
    expect(messages(createSaleSchema, create({ entityId: 'e1' }))).toContain('FREE sales cannot have entityId.');
  });
  it('rejects missing buyer/title and a bad entity type', () => {
    expect(ok(createSaleSchema, { body: { ...base, buyerName: '' } })).toBe(false);
    expect(ok(createSaleSchema, { body: { ...base, entityTitle: '  ' } })).toBe(false);
    expect(ok(createSaleSchema, { body: { ...base, entityType: 'NOPE' } })).toBe(false);
  });
  it('rejects paidAmount above the total', () => {
    expect(messages(createSaleSchema, create({ quantity: 2, paidAmount: 250 }))).toContain('paidAmount cannot exceed total.');
    expect(ok(createSaleSchema, create({ quantity: 2, paidAmount: 200 }))).toBe(true);
  });
  it('rejects a total above the currency range', () => {
    expect(ok(createSaleSchema, create({ unitPrice: 99_999_999, quantity: 5 }))).toBe(false);
  });
  it('manual items are FREE-only, need 2+, and cannot be mixed with POS items', () => {
    const manual = [{ title: 'a', quantity: 1, unitPrice: 5 }, { title: 'b', quantity: 2, unitPrice: 5 }];
    expect(ok(createSaleSchema, create({ manualItems: manual }))).toBe(true);
    expect(ok(createSaleSchema, create({ manualItems: manual.slice(0, 1) }))).toBe(false);
    expect(messages(createSaleSchema, create({ entityType: 'PRODUCT', entityId: 'p', manualItems: manual })))
      .toContain('Manual line items are only supported for FREE sales.');
    expect(messages(createSaleSchema, create({ manualItems: manual, items: [{ productId: 'p', quantity: 1, unitPrice: 5 }] })))
      .toContain('Use either manualItems or POS items, not both.');
  });
  it('POS items are PRODUCT-only and a discount cannot exceed the unit price', () => {
    const items = [{ productId: 'p', quantity: 1, unitPrice: 10, discount: 0 }];
    expect(messages(createSaleSchema, create({ items }))).toContain('items are only supported for PRODUCT sales.');
    expect(ok(createSaleSchema, create({ entityType: 'PRODUCT', entityId: 'p', items }))).toBe(true);
    expect(messages(createSaleSchema, create({ entityType: 'PRODUCT', entityId: 'p', items: [{ ...items[0], discount: 11 }] })))
      .toContain('Item discount cannot exceed unit price.');
  });
  it('payment must match paidAmount and not exceed the total', () => {
    expect(messages(createSaleSchema, create({ paidAmount: 50, payment: { amount: 40, method } })))
      .toContain('payment.amount must match paidAmount when both are provided.');
    expect(messages(createSaleSchema, create({ payment: { amount: 150, method } })))
      .toContain('Payment cannot exceed total.');
    expect(ok(createSaleSchema, create({ paidAmount: 40, payment: { amount: 40, method } }))).toBe(true);
  });
  it('payments must add up to paidAmount and the total', () => {
    expect(messages(createSaleSchema, create({ paidAmount: 50, payments: [{ amount: 30, method }] })))
      .toContain('payments total must equal paidAmount.');
    expect(ok(createSaleSchema, create({ paidAmount: 50, payments: [{ amount: 30, method }, { amount: 20, method }] }))).toBe(true);
    expect(messages(createSaleSchema, create({ paidAmount: 150, payments: [{ amount: 150, method }] })).length).toBeGreaterThan(0);
  });
  it('installments cannot exceed the remaining due amount', () => {
    const due = new Date('2030-01-01').toISOString();
    expect(messages(createSaleSchema, create({ paidAmount: 40, installments: [{ installmentNo: 1, amount: 70, dueDate: due }] })))
      .toContain('Installments cannot exceed the remaining due amount.');
    expect(ok(createSaleSchema, create({ paidAmount: 40, installments: [{ installmentNo: 1, amount: 60, dueDate: due }] }))).toBe(true);
  });
});

describe('updateSaleSchema', () => {
  it('needs a reason when price, quantity or customer change', () => {
    expect(messages(updateSaleSchema, { params: { id: 's' }, body: { unitPrice: 5 } }))
      .toContain('reason is required when price, quantity or customer changes.');
    expect(ok(updateSaleSchema, { params: { id: 's' }, body: { unitPrice: 5, reason: 'typo fix' } })).toBe(true);
    expect(ok(updateSaleSchema, { params: { id: 's' }, body: { note: 'x' } })).toBe(true);
  });
  it('is strict about unknown keys and short reasons', () => {
    expect(ok(updateSaleSchema, { params: { id: 's' }, body: { nope: 1 } })).toBe(false);
    expect(ok(updateSaleSchema, { params: { id: 's' }, body: { reason: 'x' } })).toBe(false);
  });
});

describe('id/list/payment schemas', () => {
  it('saleIdSchema needs a non-empty id', () => {
    expect(ok(saleIdSchema, { params: { id: 'a' } })).toBe(true);
    expect(ok(saleIdSchema, { params: { id: '' } })).toBe(false);
  });
  it('listSalesSchema validates the date range and enums', () => {
    expect(ok(listSalesSchema, { query: { from: '2026-01-01', to: '2026-02-01', status } })).toBe(true);
    expect(messages(listSalesSchema, { query: { from: '2026-02-01', to: '2026-01-01' } })).toContain('to must be after from');
    expect(ok(listSalesSchema, { query: { status: 'BOGUS' } })).toBe(false);
  });
  it('addPaymentSchema needs a positive amount and a method', () => {
    expect(ok(addPaymentSchema, { params: { id: 's' }, body: { amount: 10, method } })).toBe(true);
    expect(ok(addPaymentSchema, { params: { id: 's' }, body: { amount: 0, method } })).toBe(false);
    expect(ok(addPaymentSchema, { params: { id: 's' }, body: { amount: 10 } })).toBe(false);
  });
  it('updatePaymentSchema needs a reason and at least one change', () => {
    const params = { id: 's', paymentId: 'p' };
    expect(messages(updatePaymentSchema, { params, body: { reason: 'correction' } })).toContain('Provide at least one field to change.');
    expect(ok(updatePaymentSchema, { params, body: { reason: 'correction', amount: 5 } })).toBe(true);
    expect(ok(updatePaymentSchema, { params, body: { amount: 5 } })).toBe(false);
  });
  it('void/remove/removeReturn require an audit reason where defined', () => {
    expect(ok(voidPaymentSchema, { params: { id: 's', paymentId: 'p' }, body: { reason: 'dup' } })).toBe(true);
    expect(ok(voidPaymentSchema, { params: { id: 's', paymentId: 'p' }, body: { reason: 'ab' } })).toBe(false);
    expect(ok(removeSaleSchema, { params: { id: 's' } })).toBe(true);
    expect(ok(removeSaleSchema, { params: { id: 's' }, body: { reason: 'mistake' } })).toBe(true);
    expect(ok(removeReturnSchema, { params: { id: 's', returnId: 'r' }, body: { reason: 'wrong entry' } })).toBe(true);
    expect(ok(removeReturnSchema, { params: { id: 's', returnId: 'r' }, body: {} })).toBe(false);
  });
  it('auditLogQuerySchema accepts optional filters', () => {
    expect(ok(auditLogQuerySchema, { query: { saleId: 's', customerId: 'c' } })).toBe(true);
    expect(ok(auditLogQuerySchema, { query: { saleId: '' } })).toBe(false);
  });
});

describe('installments, returns and stats schemas', () => {
  it('scheduleInstallmentsSchema needs 1 to 60 installments', () => {
    const one = { amount: 5, dueDate: '2030-01-01' };
    expect(ok(scheduleInstallmentsSchema, { params: { id: 's' }, body: { installments: [one] } })).toBe(true);
    expect(ok(scheduleInstallmentsSchema, { params: { id: 's' }, body: { installments: [] } })).toBe(false);
    expect(ok(scheduleInstallmentsSchema, { params: { id: 's' }, body: { installments: Array(61).fill(one) } })).toBe(false);
  });
  it('returnSaleSchema defaults restock to true and validates the reason', () => {
    const r = returnSaleSchema.safeParse({ params: { id: 's' }, body: { quantity: 1, refundAmount: 0, reason } });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.body.restockedToInventory).toBe(true);
    expect(ok(returnSaleSchema, { params: { id: 's' }, body: { quantity: 1, refundAmount: 0, reason: 'x' } })).toBe(false);
    expect(ok(returnSaleSchema, { params: { id: 's' }, body: { quantity: 0, refundAmount: 0, reason } })).toBe(false);
  });
  it('stats, compare and top queries apply defaults and bounds', () => {
    const p = statsPeriodSchema.parse({ query: {} });
    expect(p.query.period).toBe('month');
    expect(ok(statsPeriodSchema, { query: { period: 'decade' } })).toBe(false);
    expect(compareSchema.parse({ query: {} }).query.period).toBe('month');
    expect(ok(compareSchema, { query: { period: 'day' } })).toBe(false);
    expect(topSchema.parse({ query: {} }).query.limit).toBe(10);
    expect(ok(topSchema, { query: { limit: '51' } })).toBe(false);
    expect(topSchema.parse({ query: { limit: '5' } }).query.limit).toBe(5);
  });
});

describe('cost and report schemas', () => {
  it('cost settings and product cost', () => {
    expect(ok(updateCostSettingsSchema, { body: { enabled: true } })).toBe(true);
    expect(ok(updateCostSettingsSchema, { body: { enabled: 'yes' } })).toBe(false);
    expect(ok(updateProductCostSchema, { params: { productId: 'p' }, body: { costPrice: null } })).toBe(true);
    expect(ok(updateProductCostSchema, { params: { productId: 'p' }, body: { costPrice: -1 } })).toBe(false);
  });
  it('reportQuerySchema defaults paging and checks the date range', () => {
    const r = reportQuerySchema.parse({ query: {} });
    expect(r.query.page).toBe(1);
    expect(r.query.limit).toBe(1000);
    expect(messages(reportQuerySchema, { query: { from: '2026-02-01', to: '2026-01-01' } })).toContain('to must be after from');
    expect(ok(reportQuerySchema, { query: { limit: 5001 } })).toBe(false);
  });
  it('costProductsQuerySchema defaults and bounds', () => {
    const r = costProductsQuerySchema.parse({ query: {} });
    expect(r.query).toMatchObject({ page: 1, limit: 50 });
    expect(ok(costProductsQuerySchema, { query: { limit: 101 } })).toBe(false);
  });
});
