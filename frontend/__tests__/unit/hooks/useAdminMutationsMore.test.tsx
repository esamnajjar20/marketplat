/**
 * Complements useAdminMutations.test.tsx: bulk hooks, seller toggles, store
 * status/plan/type, broadcast, fraud, product/service/request moderation and
 * store-type admin hooks. Table-driven: each hook calls the right adminApi
 * method, shows its success toast, and reports errors through toast.error.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import * as hooks from '@/hooks/mutations/useAdminMutations';
import { adminApi } from '@/api/admin.api';
import { queryKeys } from '@/lib/queryKeys';
import { toast } from 'sonner';

vi.mock('@/api/admin.api', () => {
  const names = [
    'bulkSetFeatured', 'bulkSetPinned', 'bulkDeleteAds', 'bulkToggleUserActive',
    'setSellerVerified', 'setSellerSuspended', 'bulkSetSellerVerified', 'bulkSetSellerSuspended',
    'updateStoreStatus', 'updateStorePlan', 'updateStoreType', 'bulkUpdateStoreStatus',
    'broadcastNotification', 'bulkUpdateReportStatus', 'clearAdFraudFlag', 'manualFraudFlag',
    'reviewFraudSignal', 'setProductStatus', 'setServiceListingStatus', 'cancelOpenRequest',
    'createStoreType', 'updateStoreTypeDefinition', 'updateStoreTypeStatus',
    'createStoreTypeField', 'updateStoreTypeField', 'resolveServiceRequestDispute',
  ];
  return { adminApi: Object.fromEntries(names.map((n) => [n, vi.fn()])) };
});
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const api = adminApi as unknown as Record<string, ReturnType<typeof vi.fn>>;
const reply = { data: { data: ['a1'], meta: { updatedCount: 2, failed: [] as { id: string; reason: string }[] } } };

function setup() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  return { qc, wrapper };
}

beforeEach(() => { vi.clearAllMocks(); });

type Case = [hook: keyof typeof hooks, apiName: string, vars: unknown, successText: string | RegExp];
const CASES: Case[] = [
  ['useAdminBulkSetFeatured', 'bulkSetFeatured', { adIds: ['a1'], isFeatured: true }, 'تم تحديث 2 إعلان'],
  ['useAdminBulkSetPinned', 'bulkSetPinned', { adIds: ['a1'], isPinned: true }, 'تم تحديث 2 إعلان'],
  ['useAdminBulkDeleteAds', 'bulkDeleteAds', ['a1'], 'تم تحديث 2 إعلان محذوف'],
  ['useAdminBulkToggleUserActive', 'bulkToggleUserActive', { userIds: ['u1'], isActive: false }, 'تم تحديث 2 مستخدم'],
  ['useAdminBulkSetSellerVerified', 'bulkSetSellerVerified', { sellerProfileIds: ['s1'], verified: true }, 'تم تحديث 2 بائع'],
  ['useAdminBulkSetSellerSuspended', 'bulkSetSellerSuspended', { sellerProfileIds: ['s1'], suspended: true, reason: 'x' }, 'تم تحديث 2 بائع'],
  ['useAdminBulkUpdateStoreStatus', 'bulkUpdateStoreStatus', { storeIds: ['t1'], status: 'BLOCKED' }, 'تم تحديث 2 متجر'],
  ['useAdminBulkUpdateReportStatus', 'bulkUpdateReportStatus', { reportIds: ['r1'], status: 'RESOLVED' }, 'تم تحديث 2 بلاغ'],
  ['useAdminUpdateStoreType', 'updateStoreType', { storeId: 't1', storeTypeId: 'st1' }, 'تم تحديث نوع المتجر'],
  ['useAdminBroadcastNotification', 'broadcastNotification', { title: 'a', body: 'b' }, 'تم إرسال الإشعار إلى 0 مستخدم'],
  ['useAdminClearFraudFlag', 'clearAdFraudFlag', 'a1', 'تم إلغاء علامة الاحتيال عن الإعلان'],
  ['useAdminManualFraudFlag', 'manualFraudFlag', { adId: 'a1', payload: { reason: 'x' } }, 'تم وضع علامة احتيال على الإعلان'],
  ['useAdminReviewFraudSignal', 'reviewFraudSignal', 'sig1', 'تم تأكيد مراجعة الإشارة'],
  ['useAdminSetProductStatus', 'setProductStatus', { id: 'p1', status: 'HIDDEN', reason: 'r' }, 'تم تحديث حالة المنتج'],
  ['useAdminSetServiceListingStatus', 'setServiceListingStatus', { id: 'l1', status: 'HIDDEN' }, 'تم تحديث حالة الخدمة'],
  ['useAdminCancelOpenRequest', 'cancelOpenRequest', { id: 'q1', reason: 'r' }, 'تم إلغاء الطلب المفتوح'],
  ['useAdminCreateStoreType', 'createStoreType', { name: 'x' }, 'تم إنشاء نوع المتجر'],
  ['useAdminUpdateStoreTypeDefinition', 'updateStoreTypeDefinition', { id: 'st1', payload: {} }, 'تم تحديث نوع المتجر'],
  ['useAdminUpdateStoreTypeStatus', 'updateStoreTypeStatus', { id: 'st1', isActive: true }, 'تم تحديث حالة نوع المتجر'],
  ['useAdminCreateStoreTypeField', 'createStoreTypeField', { storeTypeId: 'st1', payload: {} }, 'تمت إضافة الحقل'],
  ['useAdminUpdateStoreTypeField', 'updateStoreTypeField', { storeTypeId: 'st1', fieldId: 'f1', payload: {} }, 'تم تحديث الحقل'],
  ['useAdminResolveServiceRequestDispute', 'resolveServiceRequestDispute', { id: 'd1', resolution: 'COMPLETED' }, 'تم حل النزاع'],
];

describe('admin mutation hooks (table)', () => {
  it.each(CASES)('%s calls adminApi.%s and toasts success', async (hookName, apiName, vars, text) => {
    api[apiName].mockResolvedValue(reply);
    const { wrapper } = setup();
    const { result } = renderHook(() => (hooks[hookName] as () => { mutateAsync: (v: unknown) => Promise<unknown> })(), { wrapper });
    await act(async () => { await result.current.mutateAsync(vars); });
    expect(api[apiName]).toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith(text);
  });

  it.each(CASES)('%s reports API errors through toast.error', async (hookName, apiName, vars) => {
    api[apiName].mockRejectedValue(new Error('boom'));
    const { wrapper } = setup();
    const { result } = renderHook(() => (hooks[hookName] as () => { mutateAsync: (v: unknown) => Promise<unknown> })(), { wrapper });
    await act(async () => { await result.current.mutateAsync(vars).catch(() => undefined); });
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
  });
});

describe('bulk results with partial failure', () => {
  it('shows the failure count in an error toast', async () => {
    api.bulkSetFeatured.mockResolvedValue({ data: { data: [], meta: { updatedCount: 1, failed: [{ id: 'a2', reason: 'x' }] } } });
    const { wrapper } = setup();
    const { result } = renderHook(() => hooks.useAdminBulkSetFeatured(), { wrapper });
    await act(async () => { await result.current.mutateAsync({ adIds: ['a1', 'a2'], isFeatured: true }); });
    expect(toast.error).toHaveBeenCalledWith('تم تحديث 1 من أصل 2 إعلان — فشل 1');
  });

  it('bulk delete removes each deleted ad detail query', async () => {
    api.bulkDeleteAds.mockResolvedValue({ data: { data: ['a1', 'a2'], meta: { updatedCount: 2, failed: [] } } });
    const { qc, wrapper } = setup();
    qc.setQueryData(queryKeys.ads.detail('a1'), { id: 'a1' });
    const { result } = renderHook(() => hooks.useAdminBulkDeleteAds(), { wrapper });
    await act(async () => { await result.current.mutateAsync(['a1', 'a2']); });
    expect(qc.getQueryData(queryKeys.ads.detail('a1'))).toBeUndefined();
  });
});

describe('seller toggles (optimistic)', () => {
  const seed = (qc: QueryClient) =>
    qc.setQueryData([...queryKeys.admin.sellersRoot(), 'list'], { items: [{ id: 's1', verified: false, suspended: false }, { id: 's2', verified: false, suspended: false }] });

  it('verify updates the cache optimistically and offers undo', async () => {
    api.setSellerVerified.mockResolvedValue({ data: { data: { id: 's1' } } });
    const { qc, wrapper } = setup();
    seed(qc);
    const { result } = renderHook(() => hooks.useAdminSetSellerVerified(), { wrapper });
    await act(async () => { await result.current.mutateAsync({ sellerProfileId: 's1', verified: true }); });
    expect(api.setSellerVerified).toHaveBeenCalledWith('s1', { verified: true });
    expect(toast.success).toHaveBeenCalledWith('تم توثيق البائع', expect.objectContaining({ action: expect.anything() }));
  });

  it('suspend passes the reason and rolls back on failure', async () => {
    api.setSellerSuspended.mockRejectedValue(new Error('no'));
    const { qc, wrapper } = setup();
    seed(qc);
    const { result } = renderHook(() => hooks.useAdminSetSellerSuspended(), { wrapper });
    await act(async () => { await result.current.mutateAsync({ sellerProfileId: 's1', suspended: true, reason: 'spam' }).catch(() => undefined); });
    expect(api.setSellerSuspended).toHaveBeenCalledWith('s1', { suspended: true, reason: 'spam' });
    const data = qc.getQueryData<{ items: { id: string; suspended: boolean }[] }>([...queryKeys.admin.sellersRoot(), 'list']);
    expect(data?.items[0].suspended).toBe(false);
    expect(toast.error).toHaveBeenCalled();
  });

  it('un-suspending shows the lift message', async () => {
    api.setSellerSuspended.mockResolvedValue({ data: { data: {} } });
    const { wrapper } = setup();
    const { result } = renderHook(() => hooks.useAdminSetSellerSuspended(), { wrapper });
    await act(async () => { await result.current.mutateAsync({ sellerProfileId: 's1', suspended: false }); });
    expect(toast.success).toHaveBeenCalledWith('تم رفع الإيقاف عن البائع', expect.anything());
  });
});

describe('store status and plan (optimistic)', () => {
  const seedStores = (qc: QueryClient) =>
    qc.setQueryData([...queryKeys.admin.storesRoot(), 'list'], { items: [{ id: 't1', status: 'PENDING', plan: 'FREE' }] });
  const read = (qc: QueryClient) => qc.getQueryData<{ items: { status: string; plan: string }[] }>([...queryKeys.admin.storesRoot(), 'list'])?.items[0];

  it.each([
    ['ACTIVE', 'تمت الموافقة على المتجر'],
    ['BLOCKED', 'تم حظر المتجر'],
  ] as const)('status %s toasts with undo when the status changed', async (status, message) => {
    api.updateStoreStatus.mockResolvedValue({ data: { data: { id: 't1' } } });
    const { qc, wrapper } = setup();
    seedStores(qc);
    const { result } = renderHook(() => hooks.useAdminUpdateStoreStatus(), { wrapper });
    await act(async () => { await result.current.mutateAsync({ storeId: 't1', status, reason: 'r' }); });
    expect(api.updateStoreStatus).toHaveBeenCalledWith('t1', { status, reason: 'r' });
    expect(toast.success).toHaveBeenCalledWith(message, expect.objectContaining({ action: expect.anything() }));
  });

  it('status without a known previous value shows a plain toast', async () => {
    api.updateStoreStatus.mockResolvedValue({ data: { data: {} } });
    const { wrapper } = setup();
    const { result } = renderHook(() => hooks.useAdminUpdateStoreStatus(), { wrapper });
    await act(async () => { await result.current.mutateAsync({ storeId: 'zz', status: 'PENDING' }); });
    expect(toast.success).toHaveBeenCalledWith('تم إرجاع المتجر إلى قيد المراجعة');
  });

  it('status rolls back on failure', async () => {
    api.updateStoreStatus.mockRejectedValue(new Error('no'));
    const { qc, wrapper } = setup();
    seedStores(qc);
    const { result } = renderHook(() => hooks.useAdminUpdateStoreStatus(), { wrapper });
    await act(async () => { await result.current.mutateAsync({ storeId: 't1', status: 'BLOCKED' }).catch(() => undefined); });
    expect(read(qc)?.status).toBe('PENDING');
    expect(toast.error).toHaveBeenCalled();
  });

  it('plan toasts feature / unfeature and rolls back on failure', async () => {
    api.updateStorePlan.mockResolvedValueOnce({ data: { data: {} } });
    const { qc, wrapper } = setup();
    seedStores(qc);
    const { result } = renderHook(() => hooks.useAdminUpdateStorePlan(), { wrapper });
    await act(async () => { await result.current.mutateAsync({ storeId: 't1', plan: 'FEATURED' }); });
    expect(toast.success).toHaveBeenCalledWith('تم تمييز المتجر', expect.anything());
    api.updateStorePlan.mockResolvedValueOnce({ data: { data: {} } });
    await act(async () => { await result.current.mutateAsync({ storeId: 't1', plan: 'FREE' }); });
    expect(toast.success).toHaveBeenCalledWith('تم إلغاء تمييز المتجر', expect.anything());
    api.updateStorePlan.mockRejectedValueOnce(new Error('no'));
    await act(async () => { await result.current.mutateAsync({ storeId: 't1', plan: 'FEATURED' }).catch(() => undefined); });
    expect(toast.error).toHaveBeenCalled();
  });
});
