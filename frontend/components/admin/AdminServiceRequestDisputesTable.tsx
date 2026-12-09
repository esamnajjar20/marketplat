'use client';

import { memo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { ShieldAlert } from 'lucide-react';
import { Pagination } from '@/components/shared/ui/Pagination';
import { ConfirmDialog } from '@/components/shared/feedback/ConfirmDialog';
import { EmptyState } from '@/components/shared/feedback/EmptyState';
import { TableSkeleton } from '@/components/shared/skeletons/TableSkeleton';
import { ApiError } from '@/components/shared/ApiError';
import { useAdminServiceRequestDisputes } from '@/hooks/queries/useAdmin';
import { useAdminResolveServiceRequestDispute } from '@/hooks/mutations/useAdminMutations';
import { parseApiError } from '@/lib/errorParser';
import { AdminServiceRequestDisputeRow } from './AdminServiceRequestDisputeRow';
import { AdminTableFrame, ADMIN_THEAD_CLASS } from '@/components/admin/AdminTableFrame';
import { adminPagination } from '@/lib/adminHubTabs';

type Row = {
  id: string; status: 'DISPUTED'; disputeReason?: string | null; disputedAt?: string | null;
  customer?: { id: string; name: string } | null;
  listing?: { id: string; title: string; provider?: { id: string; businessName: string; sellerProfile?: { userId: string; displayName: string } | null } | null } | null;
};

export const AdminServiceRequestDisputesTable = memo(function AdminServiceRequestDisputesTable() {
  const sp = useSearchParams();
  // Clamp the URL page param to a positive integer, same as the other
  // admin tables — the backend paginates this list, so a hard-coded
  // page 1 would make every dispute past the first page unreachable.
  const rawPage = Number(sp.get('page') ?? 1);
  const page = Number.isInteger(rawPage) && rawPage > 0 ? rawPage : 1;
  const { data, isLoading, isError, error, refetch } = useAdminServiceRequestDisputes({ page, limit: 50 });
  const resolve = useAdminResolveServiceRequestDispute();
  const [target, setTarget] = useState<{ id: string; resolution: 'COMPLETED' | 'CANCELLED' } | null>(null);
  const items = (Array.isArray(data?.data) ? data.data : []) as Row[];
  const totalPages =
    (data as { meta?: { pagination?: { totalPages?: number } } })?.meta?.pagination?.totalPages ?? 1;

  if (isLoading) return <TableSkeleton columns={5} />;
  if (isError) return <ApiError error={parseApiError(error)} onRetry={() => refetch()} variant="inline" />;
  if (!items.length) return <EmptyState icon={<ShieldAlert className="h-10 w-10" />} title="لا توجد نزاعات" description="لا توجد طلبات خدمة متوقفة بانتظار مراجعة الإدارة." />;

  return (
    <div className="space-y-4">
      <AdminTableFrame minWidthClass="min-w-[760px]" hiddenOnMobile={false} stickyActions={false}>
          <thead className={ADMIN_THEAD_CLASS}><tr>
            <th className="p-3 font-medium">الطلب</th><th className="p-3 font-medium">الأطراف</th><th className="p-3 font-medium">سبب النزاع</th><th className="p-3 font-medium">التاريخ</th><th className="p-3" />
          </tr></thead>
          <tbody>{items.map((r) => <AdminServiceRequestDisputeRow key={r.id} row={r} onResolve={(id, resolution) => setTarget({ id, resolution })} />)}</tbody>
      </AdminTableFrame>
      {Number(totalPages) > 1 && (
        <Pagination
          totalPages={Number(totalPages) || 1}
          currentPage={page}
          {...adminPagination('service-request-disputes', sp)}
        />
      )}
      <ConfirmDialog
        open={Boolean(target)} onOpenChange={(open) => { if (!open) setTarget(null); }}
        title={target?.resolution === 'COMPLETED' ? 'اعتماد إتمام الخدمة؟' : 'إلغاء الطلب محل النزاع؟'}
        description="سيتم إغلاق النزاع وتثبيت القرار في سجل الطلب."
        confirmLabel="تثبيت القرار" destructive={target?.resolution === 'CANCELLED'} isPending={resolve.isPending}
        onConfirm={() => { if (target) resolve.mutate(target, { onSuccess: () => setTarget(null) }); }}
      />
    </div>
  );
});
