import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { usePayInstallment } from '@/hooks/mutations/useInstallmentMutations';
import { installmentsApi } from '@/api/installments.api';
import { toast } from 'sonner';

vi.mock('@/api/installments.api', () => ({ installmentsApi: { pay: vi.fn() } }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() } }));

function createWrapper() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  return { wrapper };
}

beforeEach(() => vi.clearAllMocks());

describe('usePayInstallment', () => {
  it('ignores a second pay call for the same installment while the first is still in flight', async () => {
    let resolveFirst!: (value: unknown) => void;
    (installmentsApi.pay as any).mockImplementationOnce(() => new Promise(resolve => { resolveFirst = resolve; }));
    (installmentsApi.pay as any).mockResolvedValue({ data: { data: { id: 'i1' } } });
    const { wrapper } = createWrapper();
    const { result } = renderHook(() => usePayInstallment(), { wrapper });

    let first!: Promise<unknown>;
    let second!: Promise<unknown>;
    act(() => {
      first = result.current.mutateAsync({ id: 'i1', amount: 50 });
      second = result.current.mutateAsync({ id: 'i1', amount: 50 });
    });
    await waitFor(() => expect(installmentsApi.pay).toHaveBeenCalledTimes(1));
    resolveFirst({ data: { data: { id: 'i1' } } });
    await act(async () => { await first; await second; });

    expect(installmentsApi.pay).toHaveBeenCalledTimes(1);
    await expect(second).resolves.toBeNull();
  });

  it('shows an error toast when the payment fails', async () => {
    (installmentsApi.pay as any).mockRejectedValue(new Error('تعذر تسجيل الدفعة.'));
    const { wrapper } = createWrapper();
    const { result } = renderHook(() => usePayInstallment(), { wrapper });

    await act(async () => { await result.current.mutateAsync({ id: 'i2', amount: 50 }).catch(() => undefined); });

    expect(toast.error).toHaveBeenCalled();
  });
});
