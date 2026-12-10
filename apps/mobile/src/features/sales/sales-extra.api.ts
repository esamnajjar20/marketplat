import type { ApiEnvelope as SharedApiEnvelope } from '@/api/contracts';
import { buildFilterParams } from '../../../../../shared/filters';
import type { SalePaymentStatus } from './sales.api';
import type { InstallmentStatus, SaleTransferMethod, ReturnReason } from '@marketplat/contracts';
export type { SaleTransferMethod } from '@marketplat/contracts';
import { apiRequest } from '@/api/client';
import type { SaleRecord } from './sales.api';

type Envelope<T> = SharedApiEnvelope<T>;
function unwrap<T>(r: Envelope<T>, fallback: string): T {
  if (r?.success !== true || r.data === undefined) throw new Error(r?.message || fallback);
  return r.data;
}

/**
 * يستخرج رقم الفاتورة من استجابة الإيصال دون افتراض وجود `sale`:
 * استجابة ناجحة بلا `invoiceNumber` وبلا `sale` يجب أن تُعيد null لا أن تسقط بخطأ TypeError خام.
 */
export function receiptInvoiceNumber(r: { invoiceNumber?: string | null; sale?: { invoiceNumber?: string | null } | null } | null | undefined): string | null {
  if (!r) return null;
  return r.invoiceNumber || r.sale?.invoiceNumber || null;
}
export async function addSalePayment(id: string, input: { amount: number; method: SaleTransferMethod; transferRef?: string; offlineOperationId: string }, token: string, csrfToken?: string | null, ownerId?: string | null): Promise<unknown> { return unwrap(await apiRequest<Envelope<unknown>>(`/api/v1/sales/${encodeURIComponent(id)}/payments`, { method: 'POST', token, cacheOwnerId: ownerId ?? undefined, headers: { ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}), 'X-Offline-Op-Id': input.offlineOperationId }, body: JSON.stringify(input) }), 'تعذر تسجيل الدفعة.'); }
export async function addSaleReturn(id: string, input: { itemId?: string; quantity: number; refundAmount: number; reason: SaleReturnReason; reasonNote?: string; restockedToInventory: boolean; offlineOperationId: string }, token: string, csrfToken?: string | null, ownerId?: string | null): Promise<unknown> { return unwrap(await apiRequest<Envelope<unknown>>(`/api/v1/sales/${encodeURIComponent(id)}/return`, { method: 'POST', token, cacheOwnerId: ownerId ?? undefined, headers: { ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}), 'X-Offline-Op-Id': input.offlineOperationId }, body: JSON.stringify(input) }), 'تعذر تسجيل المرتجع.'); }
export type DebtSummary = { totalDue: number; overdueDue: number; dueToday: number; debtorCount: number };
export type DebtPage = { rows: SaleRecord[]; totalCount: number; page: number; limit: number; totalPages: number; hasNextPage: boolean; hasPrevPage: boolean };
export type InstallmentRow = { id: string; installmentNo: number; amount: number | string; paidAmount: number | string; dueDate: string; status: InstallmentStatus; sale: SaleRecord & { customer?: { name?: string; phone?: string | null } | null } };
export type CustomerRow = { id: string; name: string; phone?: string | null; email?: string | null; address?: string | null; note?: string | null; tags?: string[]; isVip?: boolean; isBlacklisted?: boolean; totalSpent?: number | string; totalDue?: number | string; purchaseCount?: number; lastPurchaseAt?: string | null };
export type SaleReturnReason = ReturnReason;
export type CustomerSummary = { totalCustomers: number; vipCustomers: number; debtors: number; inactiveCustomers: number; totalSpent: number; averageCustomerSpend: number };
export type ActivityRow = { id: string; type: string; title: string; description?: string | null; entityType?: string | null; entityId?: string | null; createdAt: string };
export async function fetchSaleDetail(id: string, token: string, ownerId?: string | null): Promise<SaleRecord & Record<string, unknown>> { return unwrap(await apiRequest<Envelope<SaleRecord & Record<string, unknown>>>(`/api/v1/sales/${encodeURIComponent(id)}`, { token, cacheOwnerId: ownerId ?? undefined }), 'تعذر تحميل تفاصيل البيع.'); }
export async function fetchSaleReceipt(id: string, token: string, ownerId?: string | null): Promise<{ invoiceNumber?: string | null; sale: SaleRecord & Record<string, unknown> }> { return unwrap(await apiRequest<Envelope<{ invoiceNumber?: string | null; sale: SaleRecord & Record<string, unknown> }>>(`/api/v1/sales/${encodeURIComponent(id)}/receipt`, { token, cacheOwnerId: ownerId ?? undefined }), 'تعذر تحميل الفاتورة.'); }
export async function fetchDebtSummary(token: string, signal?: AbortSignal, ownerId?: string | null): Promise<DebtSummary> { return unwrap(await apiRequest<Envelope<DebtSummary>>('/api/v1/sales/debts/summary', { token, signal, cacheOwnerId: ownerId ?? undefined }), 'تعذر تحميل ملخص الديون.'); }
export async function fetchDebts(page: number, token: string, signal?: AbortSignal, ownerId?: string | null): Promise<DebtPage> { const data = unwrap(await apiRequest<Envelope<DebtPage>>(`/api/v1/sales/debts?${buildFilterParams({ page, limit: 20 }, { profile: 'salesDebts' })}`, { token, signal, cacheOwnerId: ownerId ?? undefined }), 'تعذر تحميل الديون.'); if (!data || !Array.isArray(data.rows)) throw new Error('استجابة الديون غير صالحة.'); return data; }
export async function fetchInstallments(kind: 'upcoming' | 'overdue', token: string, ownerId?: string | null, signal?: AbortSignal): Promise<InstallmentRow[]> { const data = unwrap(await apiRequest<Envelope<InstallmentRow[]>>(`/api/v1/sales/installments/${kind}`, { token, signal, cacheOwnerId: ownerId ?? undefined }), 'تعذر تحميل الأقساط.'); if (!Array.isArray(data)) throw new Error('استجابة الأقساط غير صالحة.'); return data; }
export async function payInstallment(id: string, amount: number, token: string, csrfToken?: string | null, offlineOperationId?: string, ownerId?: string | null, method: SaleTransferMethod = 'CASH', transferRef?: string): Promise<unknown> { return unwrap(await apiRequest<Envelope<unknown>>(`/api/v1/sales/installments/${encodeURIComponent(id)}/pay`, { method: 'POST', token, cacheOwnerId: ownerId ?? undefined, headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : undefined, body: JSON.stringify({ amount, method, ...(transferRef?.trim() ? { transferRef: transferRef.trim() } : {}), ...(offlineOperationId ? { offlineOperationId } : {}) }) }), 'تعذر تسجيل دفعة القسط.'); }
export async function fetchCustomers(token: string, q = '', page = 1, signal?: AbortSignal, ownerId?: string | null): Promise<{ items: CustomerRow[]; meta: { total: number; page: number; totalPages: number; hasNextPage: boolean } }> { const p = buildFilterParams({ page, limit: 20, q }, { profile: 'customers' }); const data = unwrap(await apiRequest<Envelope<{ items: CustomerRow[]; meta: { total: number; page: number; totalPages: number; hasNextPage: boolean } }>>(`/api/v1/customers?${p}`, { token, signal, cacheOwnerId: ownerId ?? undefined }), 'تعذر تحميل العملاء.'); if (!data || !Array.isArray(data.items)) throw new Error('استجابة العملاء غير صالحة.'); return data; }
export async function fetchCustomerSummary(token: string, signal?: AbortSignal, ownerId?: string | null): Promise<CustomerSummary> { return unwrap(await apiRequest<Envelope<CustomerSummary>>('/api/v1/customers/summary', { token, signal, cacheOwnerId: ownerId ?? undefined }), 'تعذر تحميل ملخص العملاء.'); }
export async function createCustomer(input: { name: string; phone?: string; email?: string; address?: string; note?: string }, token: string, csrfToken?: string | null, ownerId?: string | null): Promise<CustomerRow> { return unwrap(await apiRequest<Envelope<CustomerRow>>('/api/v1/customers', { method: 'POST', token, cacheOwnerId: ownerId ?? undefined, headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : undefined, body: JSON.stringify(input) }), 'تعذر إضافة العميل.'); }
export async function updateCustomer(id: string, input: Partial<Pick<CustomerRow, 'name' | 'phone' | 'email' | 'address' | 'note' | 'tags' | 'isVip' | 'isBlacklisted'>>, token: string, csrfToken?: string | null, ownerId?: string | null): Promise<CustomerRow> { return unwrap(await apiRequest<Envelope<CustomerRow>>(`/api/v1/customers/${encodeURIComponent(id)}`, { method: 'PATCH', token, cacheOwnerId: ownerId ?? undefined, headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : undefined, body: JSON.stringify(input) }), 'تعذر تحديث بيانات العميل.'); }
export async function fetchMyActivity(token: string, group = 'ALL', q = '', page = 1): Promise<{ items: ActivityRow[]; meta: { total: number; page: number; totalPages: number; hasNextPage: boolean } }> { const p = buildFilterParams({ page, limit: 20, group, q }, { profile: 'activity' }); const r = await apiRequest<Envelope<ActivityRow[]>>(`/api/v1/activity?${p}`, { token }); if (r?.success !== true || !Array.isArray(r.data)) throw new Error(r?.message || 'تعذر تحميل سجل النشاط.'); const meta = r.meta?.pagination; return { items: r.data, meta: { total: Number(meta?.total ?? r.data.length), page: Number(meta?.page ?? page), totalPages: Number(meta?.totalPages ?? 1), hasNextPage: Boolean(meta?.hasNextPage) } }; }

export type SalesCostSettings = { enabled: boolean };
export type SalesCostProduct = { id: string; storeId: string; name: string; price: string | number; costPrice: string | number | null; stockQuantity: number | null; availability: string; store: { id: string; name: string } };
export async function fetchSalesCostSettings(token: string, signal?: AbortSignal, ownerId?: string | null): Promise<SalesCostSettings> { return unwrap(await apiRequest<Envelope<SalesCostSettings>>('/api/v1/sales/cost-settings', { token, signal, cacheOwnerId: ownerId ?? undefined }), 'تعذر تحميل إعدادات التكلفة.'); }
export async function updateSalesCostSettings(enabled: boolean, token: string, csrfToken?: string | null, ownerId?: string | null): Promise<SalesCostSettings> { return unwrap(await apiRequest<Envelope<SalesCostSettings>>('/api/v1/sales/cost-settings', { method: 'PATCH', token, cacheOwnerId: ownerId ?? undefined, headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : undefined, body: JSON.stringify({ enabled }) }), 'تعذر تحديث إعدادات التكلفة.'); }
export async function fetchSalesCostProducts(token: string, signal?: AbortSignal, ownerId?: string | null, page = 1, q = ''): Promise<{ items: SalesCostProduct[]; meta: NonNullable<Envelope<SalesCostProduct[]>['meta']>['pagination'] }> { const params = buildFilterParams({ page: Math.max(1, Math.trunc(page)), limit: 50, q }, { profile: 'salesCostProducts' }); const response = await apiRequest<Envelope<SalesCostProduct[]>>(`/api/v1/sales/cost-products?${params}`, { token, signal, cacheOwnerId: ownerId ?? undefined }); const data = unwrap(response, 'تعذر تحميل تكاليف المنتجات.'); const pagination = response.meta?.pagination; if (!Array.isArray(data) || !pagination) throw new Error('استجابة تكاليف المنتجات غير صالحة.'); return { items: data, meta: pagination }; }
export async function updateSalesProductCost(productId: string, costPrice: number | null, token: string, csrfToken?: string | null, ownerId?: string | null): Promise<unknown> { return unwrap(await apiRequest<Envelope<unknown>>(`/api/v1/sales/cost-products/${encodeURIComponent(productId)}`, { method: 'PATCH', token, cacheOwnerId: ownerId ?? undefined, headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : undefined, body: JSON.stringify({ costPrice }) }), 'تعذر حفظ تكلفة المنتج.'); }

export type SalesDashboardData = {
  summary: { salesCount: number; quantity: number; totalRevenue: number; totalCost: number; netProfit: number; totalPaid: number; totalRefunded: number; totalDue: number };
  compare: { period: string; current: { totalRevenue: number }; previous: { totalRevenue: number }; revenueChangePercentage: number | null };
  debt: { totalDue: number; overdueDue: number; dueToday: number; debtorCount: number };
  topProducts: Array<{ productId: string | null; title: string; quantity: number; revenue: number; profit: number }>;
  topCustomers: Array<{ customerId: string | null; buyerName: string; _sum: { totalPrice: unknown }; _count: { id: number } }>;
  lowStock: Array<{ id: string; name: string; stockQuantity: number | null; price: string; store: { id: string; name: string } | null }>;
};
export type SalesReportData = {
  rows: Array<{ id: string; invoiceNumber: string | null; soldAt: string; buyerName: string; title: string; quantity: number; revenue: number; cost: number; profit: number; paid: number; due: number; refunded: number; status: SalePaymentStatus; currency: string }>;
  count: number; totalCount?: number; hasMore?: boolean; page?: number; limit?: number;
  totals: { revenue: number; cost: number; profit: number; paid: number; due: number; refunded: number };
};
export type SalesSmartInsightsData = {
  generatedAt: string; periodDays: number;
  kpis: { revenue: number; previousRevenue: number; revenueChange: number; orders: number; averageTicket: number; overdueAmount: number; lowStockProducts: number };
  forecast: { next30DaysRevenue: number; method: string };
  topProducts: Array<{ title: string; revenue: number; cost: number; quantity: number; profit: number; margin: number }>;
  insights: Array<{ id: string; severity: 'info' | 'warning' | 'critical'; category: string; title: string; body: string; metric: number; unit: string }>;
};
export async function fetchSalesDashboard(token: string, signal?: AbortSignal, ownerId?: string | null): Promise<SalesDashboardData> {
  const data = unwrap(await apiRequest<Envelope<SalesDashboardData>>('/api/v1/sales/dashboard', { token, signal, cacheOwnerId: ownerId ?? undefined }), 'تعذر تحميل لوحة المبيعات.');
  if (!data || !data.summary || !data.compare?.current || !data.compare?.previous || !data.debt || !Array.isArray(data.topProducts) || !Array.isArray(data.lowStock)) throw new Error('استجابة لوحة المبيعات غير صالحة.');
  return data;
}
export async function fetchSalesReport(token: string, filters: { from?: string; to?: string; status?: SalePaymentStatus; page?: number; limit?: number } = {}, signal?: AbortSignal, ownerId?: string | null): Promise<SalesReportData> {
  const params = buildFilterParams({
    page: Math.max(1, Math.trunc(filters.page ?? 1)),
    limit: Math.min(Math.max(filters.limit ?? 100, 1), 500),
    from: filters.from,
    to: filters.to,
    status: filters.status,
  }, { profile: 'salesReports' });
  const data = unwrap(await apiRequest<Envelope<SalesReportData>>(`/api/v1/sales/reports?${params}`, { token, signal, cacheOwnerId: ownerId ?? undefined }), 'تعذر تحميل تقرير المبيعات.');
  if (!data || !Array.isArray(data.rows) || !data.totals) throw new Error('استجابة تقرير المبيعات غير صالحة.');
  return data;
}
export async function fetchSalesSmartInsights(token: string, signal?: AbortSignal, ownerId?: string | null): Promise<SalesSmartInsightsData> {
  const data = unwrap(await apiRequest<Envelope<SalesSmartInsightsData>>('/api/v1/sales/smart-insights', { token, signal, cacheOwnerId: ownerId ?? undefined }), 'تعذر تحميل التحليلات الذكية.');
  if (!data || !data.kpis || !data.forecast || !Array.isArray(data.topProducts) || !Array.isArray(data.insights)) throw new Error('استجابة التحليلات الذكية غير صالحة.');
  return data;
}

// ── Corrections with a mandatory audit reason (server writes an append-only log) ──
const csrfHeaders = (csrfToken?: string | null) => (csrfToken ? { 'X-CSRF-Token': csrfToken } : undefined);
export type SalesAuditEntryRow = {
  id: string;
  action: 'PAYMENT_UPDATED' | 'PAYMENT_VOIDED' | 'INSTALLMENT_UPDATED' | 'INSTALLMENT_DELETED' | 'INSTALLMENTS_SCHEDULED' | 'SALE_UPDATED' | 'SALE_DELETED' | 'RETURN_VOIDED' | 'CUSTOMER_UPDATED' | 'CUSTOMER_DELETED';
  entityType: string;
  entityId: string;
  reason?: string | null;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  createdAt: string;
};
export async function updateSalePayment(saleId: string, paymentId: string, input: { amount?: number; method?: SaleTransferMethod; transferRef?: string | null; reason: string }, token: string, csrfToken?: string | null, ownerId?: string | null): Promise<unknown> { return unwrap(await apiRequest<Envelope<unknown>>(`/api/v1/sales/${encodeURIComponent(saleId)}/payments/${encodeURIComponent(paymentId)}`, { method: 'PATCH', token, cacheOwnerId: ownerId ?? undefined, headers: csrfHeaders(csrfToken), body: JSON.stringify(input) }), 'تعذر تعديل الدفعة.'); }
export async function voidSalePayment(saleId: string, paymentId: string, reason: string, token: string, csrfToken?: string | null, ownerId?: string | null): Promise<unknown> { return unwrap(await apiRequest<Envelope<unknown>>(`/api/v1/sales/${encodeURIComponent(saleId)}/payments/${encodeURIComponent(paymentId)}`, { method: 'DELETE', token, cacheOwnerId: ownerId ?? undefined, headers: csrfHeaders(csrfToken), body: JSON.stringify({ reason }) }), 'تعذر إلغاء الدفعة.'); }
export async function updateInstallment(id: string, input: { amount?: number; dueDate?: string; note?: string | null; reason: string }, token: string, csrfToken?: string | null, ownerId?: string | null): Promise<unknown> { return unwrap(await apiRequest<Envelope<unknown>>(`/api/v1/sales/installments/${encodeURIComponent(id)}`, { method: 'PATCH', token, cacheOwnerId: ownerId ?? undefined, headers: csrfHeaders(csrfToken), body: JSON.stringify(input) }), 'تعذر تعديل القسط.'); }
export async function deleteInstallment(id: string, reason: string, token: string, csrfToken?: string | null, ownerId?: string | null): Promise<unknown> { const r = await apiRequest<Envelope<unknown>>(`/api/v1/sales/installments/${encodeURIComponent(id)}`, { method: 'DELETE', token, cacheOwnerId: ownerId ?? undefined, headers: csrfHeaders(csrfToken), body: JSON.stringify({ reason }) }); if (r?.success !== true) throw new Error(r?.message || 'تعذر حذف القسط.'); return r; }
export type UpdateSaleInput = { buyerName?: string; buyerPhone?: string | null; note?: string | null; dueDate?: string | null; customerId?: string | null; unitPrice?: number; quantity?: number; reason?: string };
export async function updateSale(id: string, input: UpdateSaleInput, token: string, csrfToken?: string | null, ownerId?: string | null): Promise<unknown> { return unwrap(await apiRequest<Envelope<unknown>>(`/api/v1/sales/${encodeURIComponent(id)}`, { method: 'PATCH', token, cacheOwnerId: ownerId ?? undefined, headers: csrfHeaders(csrfToken), body: JSON.stringify(input) }), 'تعذر تعديل البيع.'); }
export async function deleteSale(id: string, reason: string, token: string, csrfToken?: string | null, ownerId?: string | null): Promise<unknown> { const r = await apiRequest<Envelope<unknown>>(`/api/v1/sales/${encodeURIComponent(id)}`, { method: 'DELETE', token, cacheOwnerId: ownerId ?? undefined, headers: csrfHeaders(csrfToken), body: JSON.stringify({ reason }) }); if (r?.success !== true) throw new Error(r?.message || 'تعذر حذف البيع.'); return r; }
export async function deleteCustomer(id: string, reason: string | undefined, token: string, csrfToken?: string | null, ownerId?: string | null): Promise<unknown> { const r = await apiRequest<Envelope<unknown>>(`/api/v1/customers/${encodeURIComponent(id)}`, { method: 'DELETE', token, cacheOwnerId: ownerId ?? undefined, headers: csrfHeaders(csrfToken), body: JSON.stringify(reason ? { reason } : {}) }); if (r?.success !== true) throw new Error(r?.message || 'تعذر حذف العميل.'); return r; }
export async function fetchSalesAuditLog(filter: { saleId?: string; customerId?: string }, token: string, ownerId?: string | null, signal?: AbortSignal): Promise<SalesAuditEntryRow[]> { const params = new URLSearchParams({ limit: '50', ...(filter.saleId ? { saleId: filter.saleId } : {}), ...(filter.customerId ? { customerId: filter.customerId } : {}) }); const data = unwrap(await apiRequest<Envelope<{ items: SalesAuditEntryRow[] }>>(`/api/v1/sales/audit-log?${params}`, { token, signal, cacheOwnerId: ownerId ?? undefined }), 'تعذر تحميل سجل التعديلات.'); if (!data || !Array.isArray(data.items)) throw new Error('استجابة السجل غير صالحة.'); return data.items; }
export async function removeSaleReturn(saleId: string, returnId: string, reason: string, token: string, csrfToken?: string | null, ownerId?: string | null): Promise<unknown> { return unwrap(await apiRequest<Envelope<unknown>>(`/api/v1/sales/${encodeURIComponent(saleId)}/returns/${encodeURIComponent(returnId)}`, { method: 'DELETE', token, cacheOwnerId: ownerId ?? undefined, headers: csrfHeaders(csrfToken), body: JSON.stringify({ reason }) }), 'تعذر إلغاء المرتجع.'); }
export async function scheduleSaleInstallments(saleId: string, installments: Array<{ amount: number; dueDate: string; note?: string }>, token: string, csrfToken?: string | null, ownerId?: string | null): Promise<unknown> { return unwrap(await apiRequest<Envelope<unknown>>(`/api/v1/sales/${encodeURIComponent(saleId)}/installments`, { method: 'POST', token, cacheOwnerId: ownerId ?? undefined, headers: csrfHeaders(csrfToken), body: JSON.stringify({ installments }) }), 'تعذر جدولة الأقساط.'); }
