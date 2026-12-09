'use client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { salesApi } from '@/api/sales.api';
import { queryKeys } from '@/lib/queryKeys';
import { invalidateProductBrowseCaches, invalidateCustomerCaches } from '@/lib/queryInvalidation';
import { toast } from 'sonner';
import { useRouter } from 'next/navigation';
import type { CreateSalePayload } from '@/types/sale.types';
import { createSaleWithOfflineSupport } from '@/lib/sales-offline/salesSync';
import { useAuthStore, selectUser } from '@/store/auth.store';

export function useCreateSale() {
  const userId = useAuthStore(selectUser)?.id ?? null;
  const queryClient = useQueryClient();
  const router = useRouter();
  return useMutation({
    mutationFn: async (payload: CreateSalePayload) => {
      if (!userId) throw new Error('يجب تسجيل الدخول لتسجيل البيع');
      const outcome = await createSaleWithOfflineSupport(userId, payload);
      if (outcome.queued) throw { code: 'OFFLINE_SALE_QUEUED', message: 'تم حفظ البيع محليًا وسيُرسل عند عودة الاتصال.', queued: true };
      return outcome.result;
    },
    onSuccess: (sale) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.sales.all() });
      // The products root includes stock summary/history keys.
      void invalidateProductBrowseCaches(queryClient, { includeStock: true, includeStockHistory: true, includeAllDetails: true });
      const saleId = (sale as { id?: string } | undefined)?.id;
      toast.success('تم تسجيل البيع بنجاح', saleId ? { action: { label: 'مشاركة الإيصال', onClick: () => router.push(`/account/sales/${encodeURIComponent(saleId)}/receipt`) } } : undefined);
    },
    onError: (error: unknown) => {
      if ((error as { code?: string })?.code === 'OFFLINE_SALE_QUEUED') {
        toast.message('تم حفظ البيع محليًا', { description: 'سيُرسل تلقائيًا عند عودة الاتصال.' });
      }
    },
  });
}


/** Deletes a sale. The server restores stock, records an audit snapshot and recomputes the customer. */
export function useDeleteSale() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => salesApi.remove(id).then((r) => r.data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.sales.all() });
      void invalidateProductBrowseCaches(qc, { includeStock: true, includeStockHistory: true, includeAllDetails: true });
      void invalidateCustomerCaches(qc);
      toast.success('تم حذف البيع');
    },
  });
}

export function useAddSalePayment() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, payload }: { id: string; payload: { amount: number; method: import('@/types/sale.types').SaleTransferMethod; transferRef?: string; note?: string; offlineOperationId?: string } }) => salesApi.addPayment(id, payload).then(r => r.data.data),
    onSuccess: () => {
      // The sales root already covers the debts query and all sale summaries.
      void queryClient.invalidateQueries({ queryKey: queryKeys.sales.all() });
      void invalidateCustomerCaches(queryClient);
      toast.success('تم تسجيل الدفعة');
    },
  });
}

export function useReturnSale() { const qc=useQueryClient(); return useMutation({ mutationFn: ({id,payload}:{id:string;payload:Parameters<typeof salesApi.addReturn>[1]})=>salesApi.addReturn(id,payload).then(r=>r.data.data), onSuccess:()=>{ void qc.invalidateQueries({queryKey:queryKeys.sales.all()}); void invalidateProductBrowseCaches(qc, { includeStock: true, includeStockHistory: true, includeAllDetails: true }); void invalidateCustomerCaches(qc); toast.success('تم تسجيل المرتجع'); }}); }


export function useUpdateSalesCostSettings() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (enabled:boolean) => salesApi.updateCostSettings(enabled).then(r => r.data.data), onSuccess: () => {
      // `sales.all()` covers costSettings and downstream analytics that
      // depend on whether product costs are enabled.
      void qc.invalidateQueries({ queryKey: queryKeys.sales.all() });
      toast.success('تم تحديث إعداد التكلفة الحقيقية');
    } });
}

export function useUpdateProductCost() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: ({productId,costPrice}:{productId:string;costPrice:number|null}) => salesApi.updateProductCost(productId,costPrice).then(r => r.data.data), onSuccess: () => { void qc.invalidateQueries({ queryKey: queryKeys.sales.costProducts() }); void invalidateProductBrowseCaches(qc, { includeAllDetails: true }); toast.success('تم حفظ تكلفة المنتج'); } });
}
