'use client';

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AddSaleDialog, type SalePrefill } from './AddSaleDialog';
import { salesListQueryOptions } from '@/hooks/queries/useSales';
import type { Customer } from '@/types/customer.types';
import { CACHE_TTL } from '@/lib/constants';

type CustomerLike = Pick<Customer, 'id' | 'name' | 'phone'>;

/**
 * Shared by customer cards: «بيع جديد» opens the add-sale dialog with the
 * customer ready; «كرّر آخر بيع» also fills item/quantity/price from the
 * customer's most recent sale (falls back to a blank sale if there is none).
 */
export function useCustomerSaleDialog() {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [prefill, setPrefill] = useState<SalePrefill | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const base = (c: CustomerLike): SalePrefill => ({ customerId: c.id, buyerName: c.name, ...(c.phone ? { buyerPhone: c.phone } : {}) });
  const launch = (p: SalePrefill) => { setPrefill(p); setOpen(true); };

  const sellTo = (c: CustomerLike) => launch(base(c));

  const repeatLast = async (c: CustomerLike) => {
    setBusyId(c.id);
    try {
      const page = await qc.fetchQuery({ ...salesListQueryOptions({ customerId: c.id, page: 1, limit: 1 }), staleTime: CACHE_TTL.forceFresh });
      const sale = page.items[0];
      if (!sale) {
        toast.message('لا يوجد بيع سابق لهذا العميل', { description: 'فتحنا نافذة بيع جديد بدلاً من ذلك.' });
        launch(base(c));
        return;
      }
      const item = sale.items?.length === 1 ? sale.items[0] : undefined;
      launch({
        ...base(c),
        entityType: sale.entityType,
        ...(sale.entityId ? { entityId: sale.entityId } : {}),
        entityTitle: sale.entityTitle,
        entityImageUrl: sale.entityImageUrl,
        ...(sale.storeId ? { storeId: sale.storeId } : {}),
        quantity: item?.quantity ?? sale.quantity,
        unitPrice: Number(item?.unitPrice ?? sale.unitPrice),
      });
    } catch {
      toast.error('تعذر جلب آخر بيع لهذا العميل');
    } finally {
      setBusyId(null);
    }
  };

  const dialog = <AddSaleDialog open={open} onOpenChange={setOpen} prefill={prefill} />;
  return { sellTo, repeatLast, busyId, dialog };
}
