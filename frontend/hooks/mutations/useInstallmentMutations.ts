'use client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { installmentsApi } from '@/api/installments.api';
import { queryKeys } from '@/lib/queryKeys';
import { toastMutationError } from '@/lib/mutationFeedback';

// حارس تزامني على مستوى الطلب: ضغطتان على «دفع القسط» قبل اكتمال الأولى لا تُرسلان دفعتين.
const payInFlight = new Set<string>();

export function usePayInstallment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, amount }: { id: string; amount?: number }) => {
      if (payInFlight.has(id)) return null;
      payInFlight.add(id);
      try {
        return await installmentsApi.pay(id, amount);
      } finally {
        payInFlight.delete(id);
      }
    },
    onSuccess: () => { void qc.invalidateQueries({ queryKey: queryKeys.installments.overview() }); void qc.invalidateQueries({ queryKey: queryKeys.sales.all() }); },
    onError: toastMutationError,
  });
}
