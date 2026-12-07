import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

const m = vi.hoisted(() => ({
  create: vi.fn(), view: vi.fn(), remove: vi.fn(),
  summary: vi.fn(), history: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
  toastErr: vi.fn(),
}));
vi.mock('sonner', () => ({ toast: m.toast }));
vi.mock('@/api/stories.api', () => ({ storiesApi: { create: m.create, view: m.view, remove: m.remove } }));
vi.mock('@/api/products-stock.api', () => ({ getStockSummary: m.summary, getStockHistory: m.history }));
vi.mock('@/lib/mutationFeedback', () => ({ toastMutationError: m.toastErr }));

import { useCreateStory, useViewStory, useDeleteStory } from '@/hooks/mutations/useStoryMutations';
import { useStockSummary, useStockHistory } from '@/hooks/queries/useStockInventory';

function setup() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const spy = vi.spyOn(qc, 'invalidateQueries');
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  return { qc, spy, wrapper };
}

describe('story mutations', () => {
  beforeEach(() => vi.clearAllMocks());

  it('create: toasts and invalidates on success', async () => {
    m.create.mockResolvedValue({ id: 's1' });
    const { spy, wrapper } = setup();
    const { result } = renderHook(() => useCreateStory(), { wrapper });
    await act(async () => { await result.current.mutateAsync({} as never); });
    expect(m.toast.success).toHaveBeenCalledWith('تم نشر الستوري');
    expect(spy).toHaveBeenCalled();
  });

  it('create: reports errors through the shared handler', async () => {
    m.create.mockRejectedValue(new Error('x'));
    const { wrapper } = setup();
    const { result } = renderHook(() => useCreateStory(), { wrapper });
    await act(async () => { await result.current.mutateAsync({} as never).catch(() => undefined); });
    await waitFor(() => expect(m.toastErr).toHaveBeenCalled());
  });

  it('view: invalidates feed and viewers without a toast', async () => {
    m.view.mockResolvedValue(undefined);
    const { spy, wrapper } = setup();
    const { result } = renderHook(() => useViewStory(), { wrapper });
    await act(async () => { await result.current.mutateAsync('s9'); });
    expect(m.view).toHaveBeenCalledWith('s9');
    expect(spy).toHaveBeenCalledTimes(2);
    expect(m.toast.success).not.toHaveBeenCalled();
  });

  it('delete: toasts on success and reports errors', async () => {
    m.remove.mockResolvedValueOnce(undefined);
    const { wrapper } = setup();
    const { result } = renderHook(() => useDeleteStory(), { wrapper });
    await act(async () => { await result.current.mutateAsync('s1'); });
    expect(m.toast.success).toHaveBeenCalledWith('تم حذف الستوري');
    m.remove.mockRejectedValueOnce(new Error('no'));
    await act(async () => { await result.current.mutateAsync('s2').catch(() => undefined); });
    await waitFor(() => expect(m.toastErr).toHaveBeenCalled());
  });
});

describe('stock inventory queries', () => {
  beforeEach(() => vi.clearAllMocks());

  it('loads the summary with an abort signal', async () => {
    m.summary.mockResolvedValue({ total: 3 });
    const { wrapper } = setup();
    const { result } = renderHook(() => useStockSummary(), { wrapper });
    await waitFor(() => expect(result.current.data).toEqual({ total: 3 }));
    expect(m.summary.mock.calls[0][0]).toHaveProperty('signal');
  });

  it('loads history with params', async () => {
    m.history.mockResolvedValue({ items: [] });
    const { wrapper } = setup();
    const params = { page: 2, limit: 10, productId: 'p1' };
    const { result } = renderHook(() => useStockHistory(params), { wrapper });
    await waitFor(() => expect(result.current.data).toEqual({ items: [] }));
    expect(m.history.mock.calls[0][0]).toEqual(params);
  });
});
