import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { useProduct, useOwnerProduct } from '@/hooks/queries/useProducts';
import { queryKeys } from '@/lib/queryKeys';
import { productsApi } from '@/api/products.api';
import { useAuthStore } from '@/store/auth.store';
import { isOfflinePersistableQueryKey } from '@/lib/offlineQueryCache';
import { saveVisitedProduct } from '@/lib/offlineVisitedProducts';

vi.mock('@/api/products.api', () => ({
  productsApi: {
    getById: vi.fn(),
    getOwnerDetail: vi.fn(),
    getAll: vi.fn(),
    getMine: vi.fn(),
  },
}));

vi.mock('@/lib/offlineVisitedProducts', () => ({
  getVisitedProduct: vi.fn(),
  saveVisitedProduct: vi.fn(),
}));

vi.mock('@/lib/useOfflineListSeed', () => ({ useOfflineListSeed: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function wrapperFor(client: QueryClient) {
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

describe('useProduct SSR hydration', () => {
  it('does not repeat the product detail GET and persists hydrated data for offline revisits', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const product = {
      id: 'product-1',
      name: 'هاتف',
      costPrice: null,
      storeId: 'store-1',
    };
    client.setQueryData(queryKeys.products.detail('product-1'), product);

    const { result } = renderHook(() => useProduct('product-1'), {
      wrapper: wrapperFor(client),
    });

    expect(result.current.data).toEqual(product);
    expect(productsApi.getById).not.toHaveBeenCalled();
    await waitFor(() => expect(saveVisitedProduct).toHaveBeenCalledWith(product));
    client.clear();
  });

  it('does not refresh the offline snapshot timestamp when using an old snapshot fallback', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const snapshot = { id: 'product-2', name: 'طاولة', storeId: 'store-1' };
    vi.mocked(productsApi.getById).mockRejectedValue({ response: { status: 503 } });
    const { getVisitedProduct } = await import('@/lib/offlineVisitedProducts');
    vi.mocked(getVisitedProduct).mockReturnValue(snapshot as never);

    const { result } = renderHook(() => useProduct('product-2'), {
      wrapper: wrapperFor(client),
    });

    await waitFor(() => expect(result.current.data).toEqual(snapshot));
    expect(saveVisitedProduct).not.toHaveBeenCalled();
    client.clear();
  });
});

describe('useOwnerProduct', () => {
  it('reads the private item only after authentication, without using public or list caches', async () => {
    const original = useAuthStore.getState();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const privateProduct = { id: 'product-1', costPrice: '50', storeTypeId: 'type-1' };
    vi.mocked(productsApi.getOwnerDetail).mockResolvedValue({ data: { data: privateProduct } } as never);
    try {
      useAuthStore.setState({ user: { id: 'owner-1' } as never, accessToken: null });
      const { result, unmount } = renderHook(() => useOwnerProduct('product-1'), { wrapper: wrapperFor(client) });
      expect(productsApi.getOwnerDetail).not.toHaveBeenCalled();
      useAuthStore.setState({ accessToken: 'test-session' });
      await waitFor(() => expect(result.current.data).toEqual(privateProduct));
      expect(productsApi.getOwnerDetail).toHaveBeenCalledExactlyOnceWith('product-1', { signal: expect.any(AbortSignal) });
      expect(productsApi.getMine).not.toHaveBeenCalled();
      expect(productsApi.getById).not.toHaveBeenCalled();
      const ownerKey = queryKeys.products.ownerDetail('owner-1', 'product-1');
      expect(client.getQueryData(ownerKey)).toEqual(privateProduct);
      expect(client.getQueryData(queryKeys.products.ownerDetail('owner-2', 'product-1'))).toBeUndefined();
      expect(isOfflinePersistableQueryKey(ownerKey)).toBe(false);
      unmount();
    } finally {
      client.clear();
      useAuthStore.setState(original);
    }
  });
});
