import { describe, expect, it } from 'vitest';
import { receiptInvoiceNumber } from '../sales-extra.api';

describe('receiptInvoiceNumber', () => {
  it('يفضّل رقم الفاتورة الصريح', () => {
    expect(receiptInvoiceNumber({ invoiceNumber: 'INV-1', sale: { invoiceNumber: 'INV-2' } })).toBe('INV-1');
  });

  it('يسقط إلى رقم فاتورة البيع عند غياب الرقم الصريح', () => {
    expect(receiptInvoiceNumber({ sale: { invoiceNumber: 'INV-9' } })).toBe('INV-9');
  });

  it('يعيد null عندما تنجح الاستجابة دون sale ودون invoiceNumber بدل إسقاط TypeError خام', () => {
    expect(receiptInvoiceNumber({ invoiceNumber: null })).toBeNull();
    expect(receiptInvoiceNumber({})).toBeNull();
  });

  it('يعيد null لاستجابة فارغة أو غير موجودة', () => {
    expect(receiptInvoiceNumber(null)).toBeNull();
    expect(receiptInvoiceNumber(undefined)).toBeNull();
  });
});
