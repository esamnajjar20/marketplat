import type { ApiEnvelope as SharedApiEnvelope } from '@/api/contracts';
import { apiRequest } from '@/api/client';
import { buildFilterParams } from '../../../../../shared/filters';
import { uploadMobileImagesDirect } from '../media/direct-upload.api';
import type { ServiceListing } from '@/features/services/services.api';
type Envelope<T> = SharedApiEnvelope<T>;
function unwrap<T>(r: Envelope<T>, fallback: string): T { if (!r || r.success !== true || r.data === undefined) throw new Error(r?.message || fallback); return r.data; }
const csrf = (token?: string | null) => token ? { 'X-CSRF-Token': token } : undefined;
export type ServiceReview = { id: string; requestId?: string; score: number; comment?: string | null; createdAt: string; reviewer?: { name?: string | null; avatarUrl?: string | null }; rater?: { name?: string | null } };
export async function fetchServiceReviews(sellerProfileId: string, page = 1): Promise<{ items: ServiceReview[]; page: number; totalPages: number }> { const r = await apiRequest<Envelope<ServiceReview[]>>(`/api/v1/service-reviews/seller/${encodeURIComponent(sellerProfileId)}?${buildFilterParams({ page, limit: 10 }, { profile: 'serviceReviews' })}`); const items = unwrap(r, 'تعذر تحميل تقييمات مقدم الخدمة.'); if (!Array.isArray(items)) throw new Error('استجابة تقييمات مقدم الخدمة غير صالحة.'); return { items, page: r.meta?.pagination?.page ?? page, totalPages: r.meta?.pagination?.totalPages ?? page }; }
export async function createServiceReview(input: { requestId: string; score: number; comment?: string }, token: string, csrfToken?: string | null): Promise<ServiceReview> { return unwrap(await apiRequest<Envelope<ServiceReview>>('/api/v1/service-reviews', { method: 'POST', token, headers: csrf(csrfToken), body: JSON.stringify(input) }), 'تعذر إرسال التقييم.'); }
export async function fetchServiceProviderAnalytics(token: string, period: '7d' | '30d' | 'all' = 'all', signal?: AbortSignal) { return unwrap(await apiRequest<Envelope<Record<string, unknown>>>(`/api/v1/service-providers/me/analytics?${buildFilterParams({ period }, { profile: 'providerAnalytics' })}`, { token, signal }), 'تعذر تحميل إحصاءات مقدم الخدمة.'); }
export async function uploadServiceImages(id: string, assets: { uri: string; fileName?: string | null; mimeType?: string | null; fileSize?: number | null }[], token: string, csrfToken?: string | null): Promise<ServiceListing> {
  const directImagePublicIds = await uploadMobileImagesDirect(assets, 'service-listings', token, csrfToken);
  return unwrap(await apiRequest<Envelope<ServiceListing>>(`/api/v1/service-listings/${encodeURIComponent(id)}/images`, {
    method: 'POST', token, headers: csrf(csrfToken), body: JSON.stringify({ directImagePublicIds }),
  }), 'تعذر رفع صور الخدمة.');
}
export async function removeServiceImage(id: string, imageUrl: string, token: string, csrfToken?: string | null): Promise<ServiceListing> { return unwrap(await apiRequest<Envelope<ServiceListing>>(`/api/v1/service-listings/${encodeURIComponent(id)}/images`, { method: 'DELETE', token, headers: csrf(csrfToken), body: JSON.stringify({ imageUrl }) }), 'تعذر حذف صورة الخدمة.'); }
export async function reorderServiceImages(id: string, images: string[], token: string, csrfToken?: string | null): Promise<ServiceListing> { return unwrap(await apiRequest<Envelope<ServiceListing>>(`/api/v1/service-listings/${encodeURIComponent(id)}/images/reorder`, { method: 'PUT', token, headers: csrf(csrfToken), body: JSON.stringify({ images }) }), 'تعذر ترتيب صور الخدمة.'); }
export async function uploadServiceProviderLogo(asset: { uri: string; fileName?: string | null; mimeType?: string | null }, token: string, csrfToken?: string | null) { const form = new FormData(); form.append('image', { uri: asset.uri, name: asset.fileName || `provider-logo-${Date.now()}.jpg`, type: asset.mimeType || 'image/jpeg' } as unknown as Blob); return unwrap(await apiRequest<Envelope<unknown>>('/api/v1/service-providers/me/logo', { method: 'POST', token, headers: csrf(csrfToken), body: form }), 'تعذر رفع شعار مقدم الخدمة.'); }
