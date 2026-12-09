import type { ApiEnvelope as SharedApiEnvelope } from '@/api/contracts';
import type { MarketplaceOrderStatus } from '@marketplat/contracts';
import { buildFilterParams } from '../../../../../shared/filters';
import { apiRequest } from '@/api/client';
import { criticalOrderEnvelopeResponseSchema, criticalOrderListEnvelopeResponseSchema, lenientOrderListEnvelopeResponseSchema } from '@/api/response-schemas';
import type { PageResult } from './commerce.api';

export type { MarketplaceOrderStatus } from '@marketplat/contracts';
export type MarketplaceOrderItem = { id: string; productId?: string | null; productName: string; productImage?: string | null; quantity: number; unitPrice: number | string; lineTotal: number | string };
export type MarketplaceOrder = {
  id: string; buyerId: string; sellerId: string; storeId: string; status: MarketplaceOrderStatus;
  currency: string; subtotal: number | string; shippingFee: number | string; total: number | string;
  paymentMethod: string; paymentStatus: string; recipientName: string; recipientPhone: string;
  shippingCity: string; shippingAddress: string; buyerNote?: string | null; sellerNote?: string | null;
  createdAt: string; updatedAt: string; items: MarketplaceOrderItem[];
  store?: { id: string; name: string; logoUrl?: string | null; city?: string | null; phone?: string | null };
  buyer?: { id: string; name: string; phone?: string | null }; seller?: { id: string; name: string; phone?: string | null };
};
type Envelope<T> = SharedApiEnvelope<T>;
function unwrap<T>(response: Envelope<T>, fallback: string): T {
  if (response?.success !== true || response.data === undefined) throw new Error(response?.message || fallback);
  return response.data;
}
function page<T>(response: Envelope<T[]>, fallback: string, requestedPage: number): PageResult<T> {
  const items = unwrap(response, fallback);
  if (!Array.isArray(items)) throw new Error('استجابة الطلبات غير صالحة.');
  const meta = response.meta?.pagination;
  return { items, page: meta?.page ?? requestedPage, totalPages: meta?.totalPages ?? requestedPage, total: meta?.total ?? items.length };
}
export async function createMarketplaceOrder(input: { items: { productId: string; quantity: number }[]; recipientName: string; recipientPhone: string; shippingCity: string; shippingAddress: string; buyerNote?: string; idempotencyKey: string }, token: string, csrfToken?: string | null) {
  return unwrap(await apiRequest<Envelope<MarketplaceOrder>>('/api/v1/orders', { method: 'POST', token, headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : undefined, body: JSON.stringify(input), responseSchema: criticalOrderEnvelopeResponseSchema as unknown as import('zod').ZodType<Envelope<MarketplaceOrder>> }), 'تعذر إنشاء الطلب.');
}
export async function fetchMyOrders(token: string, pageNo = 1, status?: MarketplaceOrderStatus, ownerId?: string | null, signal?: AbortSignal) {
  const params = buildFilterParams({ page: pageNo, limit: 20, status }, { profile: 'marketplaceOrders' });
  return page(await apiRequest<Envelope<MarketplaceOrder[]>>(`/api/v1/orders/mine?${params}`, { token, signal, cacheOwnerId: ownerId ?? undefined, responseSchema: lenientOrderListEnvelopeResponseSchema as unknown as import('zod').ZodType<Envelope<MarketplaceOrder[]>> }), 'تعذر تحميل طلباتك.', pageNo);
}
export async function fetchSellerOrders(token: string, pageNo = 1, status?: MarketplaceOrderStatus, ownerId?: string | null, signal?: AbortSignal) {
  const params = buildFilterParams({ page: pageNo, limit: 20, status }, { profile: 'marketplaceOrders' });
  return page(await apiRequest<Envelope<MarketplaceOrder[]>>(`/api/v1/orders/seller?${params}`, { token, signal, cacheOwnerId: ownerId ?? undefined, responseSchema: criticalOrderListEnvelopeResponseSchema as unknown as import('zod').ZodType<Envelope<MarketplaceOrder[]>> }), 'تعذر تحميل طلبات المتجر.', pageNo);
}
export async function fetchMarketplaceOrder(id: string, token: string, ownerId?: string | null) {
  return unwrap(await apiRequest<Envelope<MarketplaceOrder>>(`/api/v1/orders/${encodeURIComponent(id)}`, { token, cacheOwnerId: ownerId ?? undefined, responseSchema: criticalOrderEnvelopeResponseSchema as unknown as import('zod').ZodType<Envelope<MarketplaceOrder>> }), 'تعذر تحميل تفاصيل الطلب.');
}
export async function updateMarketplaceOrderStatus(id: string, status: MarketplaceOrderStatus, token: string, csrfToken?: string | null, sellerNote?: string) {
  return unwrap(await apiRequest<Envelope<MarketplaceOrder>>(`/api/v1/orders/${encodeURIComponent(id)}/status`, { method: 'PATCH', token, headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : undefined, body: JSON.stringify({ status, sellerNote }), responseSchema: criticalOrderEnvelopeResponseSchema as unknown as import('zod').ZodType<Envelope<MarketplaceOrder>> }), 'تعذر تحديث حالة الطلب.');
}
