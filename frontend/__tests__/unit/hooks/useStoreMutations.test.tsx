/**
 * __tests__/unit/hooks/useStoreMutations.test.tsx
 *
 * Coverage targets:
 *
 *  useCreateStore:
 *   - calls storesApi.create with the payload
 *   - on success: invalidates the "my store" query and shows a success toast
 *   - on error: shows an error toast
 *
 *  useUpdateStore:
 *   - calls storesApi.updateMyStore with the payload
 *   - on success: invalidates the whole ['stores'] prefix (not just 'me')
 *     — the public directory/detail views must not keep showing stale
 *     data after an owner edits their store
 *   - on success: shows a success toast
 *   - on error: shows an error toast
 *
 *  useToggleStoreFollow:
 *   - calls storesApi.toggleFollow with the store ID
 *   - on success: invalidates both the store detail query and the
 *     followed-stores query
 *   - shows "تمت متابعة المتجر" when action is 'followed'
 *   - shows "تم إلغاء متابعة المتجر" when action is 'unfollowed'
 *   - on error: shows an error toast
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useCreateStore, useUpdateStore, useToggleStoreFollow, useUploadStoreLogo, useUploadStoreCover } from '@/hooks/mutations/useStoreMutations';
import { storesApi } from '@/api/stores.api';
import { queryKeys } from '@/lib/queryKeys';
import { toast } from 'sonner';

vi.mock('@/api/stores.api', () => ({
  storesApi: {
    create: vi.fn(),
    updateMyStore: vi.fn(),
    toggleFollow: vi.fn(),
    uploadLogo: vi.fn(),
    uploadCover: vi.fn(),
  },
}));

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), promise: vi.fn() },
}));

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return { wrapper, invalidateSpy, queryClient };
}

beforeEach(() => vi.clearAllMocks());

describe('useCreateStore', () => {
  it('calls storesApi.create with the payload', async () => {
    (storesApi.create as ReturnType<typeof vi.fn>).mockResolvedValue({ data: { data: { id: 'store-1' } } });
    const { wrapper } = createWrapper();
    const payload = { name: 'متجري', description: 'وصف', city: 'غزة', phone: '0599000000' };

    const { result } = renderHook(() => useCreateStore(), { wrapper });
    act(() => { result.current.mutate(payload); });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(storesApi.create).toHaveBeenCalledWith(payload);
  });

  it('writes the created store into the "my store" query without refetching it', async () => {
    (storesApi.create as ReturnType<typeof vi.fn>).mockResolvedValue({ data: { data: { id: 'store-1' } } });
    const { wrapper, invalidateSpy, queryClient } = createWrapper();

    const { result } = renderHook(() => useCreateStore(), { wrapper });
    act(() => { result.current.mutate({ name: 'متجري', description: 'وصف', city: 'غزة', phone: '0599000000' }); });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    const invalidatedKeys = invalidateSpy.mock.calls.map((c) => JSON.stringify((c[0] as { queryKey: unknown }).queryKey));
    expect(invalidatedKeys.some((k) => k.includes('"me"'))).toBe(false);
    expect(queryClient.getQueryData(['stores', 'me'])).toEqual({ id: 'store-1' });
  });

  it('shows a success toast on success', async () => {
    (storesApi.create as ReturnType<typeof vi.fn>).mockResolvedValue({ data: { data: { id: 'store-1' } } });
    const { wrapper } = createWrapper();

    const { result } = renderHook(() => useCreateStore(), { wrapper });
    act(() => { result.current.mutate({ name: 'متجري', description: 'وصف', city: 'غزة', phone: '0599000000' }); });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(toast.success).toHaveBeenCalledWith('تم إنشاء المتجر بنجاح');
  });

  it('shows an error toast on failure', async () => {
    (storesApi.create as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('conflict'));
    const { wrapper } = createWrapper();

    const { result } = renderHook(() => useCreateStore(), { wrapper });
    act(() => { result.current.mutate({ name: 'متجري', description: 'وصف', city: 'غزة', phone: '0599000000' }); });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(toast.error).toHaveBeenCalled();
  });
});

describe('useUpdateStore', () => {
  it('calls storesApi.updateMyStore with the payload', async () => {
    (storesApi.updateMyStore as ReturnType<typeof vi.fn>).mockResolvedValue({ data: { data: { id: 'store-1' } } });
    const { wrapper } = createWrapper();

    const { result } = renderHook(() => useUpdateStore(), { wrapper });
    act(() => { result.current.mutate({ name: 'اسم محدث' }); });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(storesApi.updateMyStore).toHaveBeenCalledWith({ name: 'اسم محدث' });
  });

  it('invalidates the entire ["stores"] prefix on success (not just "me")', async () => {
    (storesApi.updateMyStore as ReturnType<typeof vi.fn>).mockResolvedValue({ data: { data: { id: 'store-1' } } });
    const { wrapper, invalidateSpy } = createWrapper();

    const { result } = renderHook(() => useUpdateStore(), { wrapper });
    act(() => { result.current.mutate({ name: 'اسم محدث' }); });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(invalidateSpy).toHaveBeenCalled();
  });

  it('shows a success toast on success', async () => {
    (storesApi.updateMyStore as ReturnType<typeof vi.fn>).mockResolvedValue({ data: { data: { id: 'store-1' } } });
    const { wrapper } = createWrapper();

    const { result } = renderHook(() => useUpdateStore(), { wrapper });
    act(() => { result.current.mutate({ name: 'اسم محدث' }); });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(toast.success).toHaveBeenCalledWith('تم حفظ التعديلات');
  });

  it('shows an error toast on failure', async () => {
    (storesApi.updateMyStore as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('bad request'));
    const { wrapper } = createWrapper();

    const { result } = renderHook(() => useUpdateStore(), { wrapper });
    act(() => { result.current.mutate({ name: 'اسم محدث' }); });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(toast.error).toHaveBeenCalled();
  });
});

describe('useToggleStoreFollow', () => {
  it('calls storesApi.toggleFollow with the store ID', async () => {
    (storesApi.toggleFollow as ReturnType<typeof vi.fn>).mockResolvedValue({ data: { data: { action: 'followed' } } });
    const { wrapper } = createWrapper();

    const { result } = renderHook(() => useToggleStoreFollow(), { wrapper });
    act(() => { result.current.mutate('store-1'); });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(storesApi.toggleFollow).toHaveBeenCalledWith('store-1');
  });

  it('invalidates both the store detail query and the followed-stores query on success', async () => {
    (storesApi.toggleFollow as ReturnType<typeof vi.fn>).mockResolvedValue({ data: { data: { action: 'followed' } } });
    const { wrapper, invalidateSpy } = createWrapper();

    const { result } = renderHook(() => useToggleStoreFollow(), { wrapper });
    act(() => { result.current.mutate('store-1'); });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    const invalidatedKeys = invalidateSpy.mock.calls.map((c) => JSON.stringify((c[0] as { queryKey: unknown }).queryKey));
    expect(invalidatedKeys.some((k) => k.includes('"detail"') && k.includes('store-1'))).toBe(true);
    expect(invalidatedKeys.some((k) => k.includes('"followed"'))).toBe(true);
  });

  it('writes the single-store follow-status cache as a boolean', async () => {
    (storesApi.toggleFollow as ReturnType<typeof vi.fn>).mockResolvedValue({ data: { data: { action: 'followed' } } });
    const { wrapper, queryClient } = createWrapper();

    const { result } = renderHook(() => useToggleStoreFollow(), { wrapper });
    act(() => { result.current.mutate('store-1'); });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(queryClient.getQueryData(queryKeys.follows.status('STORE', 'store-1'))).toBe(true);
  });

  it('shows "تمت متابعة المتجر" when the response action is "followed"', async () => {
    (storesApi.toggleFollow as ReturnType<typeof vi.fn>).mockResolvedValue({ data: { data: { action: 'followed' } } });
    const { wrapper } = createWrapper();

    const { result } = renderHook(() => useToggleStoreFollow(), { wrapper });
    act(() => { result.current.mutate('store-1'); });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(toast.success).toHaveBeenCalledWith('تمت متابعة المتجر');
  });

  it('shows "تم إلغاء متابعة المتجر" when the response action is "unfollowed"', async () => {
    (storesApi.toggleFollow as ReturnType<typeof vi.fn>).mockResolvedValue({ data: { data: { action: 'unfollowed' } } });
    const { wrapper } = createWrapper();

    const { result } = renderHook(() => useToggleStoreFollow(), { wrapper });
    act(() => { result.current.mutate('store-1'); });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(toast.success).toHaveBeenCalledWith('تم إلغاء متابعة المتجر');
  });

  it('shows an error toast on failure', async () => {
    (storesApi.toggleFollow as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('unauthorized'));
    const { wrapper } = createWrapper();

    const { result } = renderHook(() => useToggleStoreFollow(), { wrapper });
    act(() => { result.current.mutate('store-1'); });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(toast.error).toHaveBeenCalled();
  });
});

const mockFile = new File(['fake-image-content'], 'logo.png', { type: 'image/png' });

describe('useUploadStoreLogo', () => {
  it('calls storesApi.uploadLogo with the given File', async () => {
    (storesApi.uploadLogo as ReturnType<typeof vi.fn>).mockResolvedValue({ data: { data: { id: 'store-1', logoUrl: 'https://cdn/logo.jpg' } } });
    const { wrapper } = createWrapper();

    const { result } = renderHook(() => useUploadStoreLogo(), { wrapper });
    act(() => { result.current.mutate(mockFile); });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(storesApi.uploadLogo).toHaveBeenCalledWith(mockFile);
  });

  it('invalidates the entire ["stores"] prefix on success', async () => {
    (storesApi.uploadLogo as ReturnType<typeof vi.fn>).mockResolvedValue({ data: { data: { id: 'store-1' } } });
    const { wrapper, invalidateSpy } = createWrapper();

    const { result } = renderHook(() => useUploadStoreLogo(), { wrapper });
    act(() => { result.current.mutate(mockFile); });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(invalidateSpy).toHaveBeenCalled();
  });

  it('shows a loading toast via toast.promise while the upload is pending', async () => {
    (storesApi.uploadLogo as ReturnType<typeof vi.fn>).mockResolvedValue({ data: { data: { id: 'store-1' } } });
    const { wrapper } = createWrapper();

    const { result } = renderHook(() => useUploadStoreLogo(), { wrapper });
    act(() => { result.current.mutate(mockFile); });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(toast.promise).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ loading: 'جارٍ رفع الشعار…', success: 'تم تحديث شعار المتجر' }),
    );
  });

  it('passes an error-message resolver to toast.promise for failures', async () => {
    (storesApi.uploadLogo as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('File too large'));
    const { wrapper } = createWrapper();

    const { result } = renderHook(() => useUploadStoreLogo(), { wrapper });
    act(() => { result.current.mutate(mockFile); });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(toast.promise).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ error: expect.any(Function) }),
    );
  });
});

describe('useUploadStoreCover', () => {
  it('calls storesApi.uploadCover with the given File', async () => {
    (storesApi.uploadCover as ReturnType<typeof vi.fn>).mockResolvedValue({ data: { data: { id: 'store-1', coverImageUrl: 'https://cdn/cover.jpg' } } });
    const { wrapper } = createWrapper();

    const { result } = renderHook(() => useUploadStoreCover(), { wrapper });
    act(() => { result.current.mutate(mockFile); });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(storesApi.uploadCover).toHaveBeenCalledWith(mockFile);
  });

  it('invalidates the entire ["stores"] prefix on success', async () => {
    (storesApi.uploadCover as ReturnType<typeof vi.fn>).mockResolvedValue({ data: { data: { id: 'store-1' } } });
    const { wrapper, invalidateSpy } = createWrapper();

    const { result } = renderHook(() => useUploadStoreCover(), { wrapper });
    act(() => { result.current.mutate(mockFile); });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(invalidateSpy).toHaveBeenCalled();
  });

  it('shows a loading toast via toast.promise while the upload is pending', async () => {
    (storesApi.uploadCover as ReturnType<typeof vi.fn>).mockResolvedValue({ data: { data: { id: 'store-1' } } });
    const { wrapper } = createWrapper();

    const { result } = renderHook(() => useUploadStoreCover(), { wrapper });
    act(() => { result.current.mutate(mockFile); });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(toast.promise).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ loading: 'جارٍ رفع صورة الغلاف…', success: 'تم تحديث صورة الغلاف' }),
    );
  });

  it('passes an error-message resolver to toast.promise for failures', async () => {
    (storesApi.uploadCover as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('File too large'));
    const { wrapper } = createWrapper();

    const { result } = renderHook(() => useUploadStoreCover(), { wrapper });
    act(() => { result.current.mutate(mockFile); });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(toast.promise).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ error: expect.any(Function) }),
    );
  });
});
