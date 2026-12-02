import type { ApiEnvelope as SharedApiEnvelope } from '@/api/contracts';
import type { SaleEntityType, SalePaymentStatus } from '@marketplat/contracts';
import { buildFilterParams } from '../../../../../shared/filters';
import { apiRequest } from '@/api/client';

export type { SaleEntityType, SalePaymentStatus } from '@marketplat/contracts';
export type SalesPeriod = 'day' | 'week' | 'month' | 'year';
export type SaleItem = {
  id: string;
  title: string;
  quantity: number;
  unitPrice: number | string;
  lineTotal: number | string;
  returnedQuantity?: number;
  imageUrl?: string | null;
};
export type SaleRecord = {
  id: string;
  entityType: SaleEntityType;
  entityTitle: string;
  entityImageUrl?: string | null;
  quantity: number;
  unitPrice: number | string;
  totalPrice: number | string;
  currency: string;
  invoiceNumber?: string | null;
  buyerName: string;
  buyerPhone?: string | null;
  paymentStatus: SalePaymentStatus;
  paidAmount: number | string;
  dueAmount: number | string;
  refundedAmount: number | string;
  soldAt: string;
  dueDate?: string | null;
  note?: string | null;
  customer?: { id: string; name: string; phone?: string | null } | null;
  store?: { id: string; name: string; slug?: string; logoUrl?: string | null } | null;
  items?: SaleItem[];
};
export type SalesSummary = {
  salesCount: number;
  quantity: number;
  totalRevenue: number;
  totalCost: number;
  netProfit: number;
  totalPaid: number;
  totalRefunded: number;
  totalDue: number;
};
export type SalesPage = {
  items: SaleRecord[];
  meta: { total: number; page: number; limit: number; totalPages: number; hasNextPage: boolean; hasPrevPage: boolean };
};
type Envelope<T> = SharedApiEnvelope<T>;
function unwrap<T>(response: Envelope<T>, fallback: string): T {
  if (response?.success !== true || response.data === undefined) throw new Error(response?.message || fallback);
  return response.data;
}
export async function fetchSales(token: string, page = 1, status?: SalePaymentStatus, ownerId?: string | null, signal?: AbortSignal, q = ''): Promise<SalesPage> {
  const params = buildFilterParams({ page, limit: 15, status, q: q.trim() || undefined }, { profile: 'salesBrowse' });
  const data = unwrap(await apiRequest<Envelope<SalesPage>>(`/api/v1/sales?${params}`, { token, signal, cacheOwnerId: ownerId ?? undefined }), 'تعذر تحميل المبيعات.');
  if (!Array.isArray(data.items) || !data.meta) throw new Error('استجابة المبيعات غير صالحة.');
  return data;
}
export async function fetchSalesSummary(period: SalesPeriod, token: string, ownerId?: string | null, signal?: AbortSignal): Promise<SalesSummary> {
  return unwrap(await apiRequest<Envelope<SalesSummary>>(`/api/v1/sales/summary?${buildFilterParams({ period }, { profile: 'salesSummary' })}`, { token, signal, cacheOwnerId: ownerId ?? undefined }), 'تعذر تحميل ملخص المبيعات.');
}

export async function createSale(input: Record<string, unknown>, token: string, csrfToken?: string | null, offlineOperationId?: string, ownerId?: string | null) {
  const response = await apiRequest<Envelope<SaleRecord>>('/api/v1/sales', {
    method: 'POST', token, cacheOwnerId: ownerId ?? undefined, body: JSON.stringify(input),
    headers: { ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}), ...(offlineOperationId ? { 'X-Offline-Op-Id': offlineOperationId } : {}) },
    timeoutMs: 12_000,
  });
  return unwrap(response, 'تعذر تسجيل عملية البيع.');
}
