'use client';
import { useState } from 'react';
import { useInstallmentsOverview } from '@/hooks/queries/useInstallments';
import { usePayInstallment } from '@/hooks/mutations/useInstallmentMutations';
import { Button } from '@/components/shared/ui/Button';
import { Input } from '@/components/shared/ui/Input';
import { EmptyState } from '@/components/shared/feedback/EmptyState';
import { LoadingSpinner } from '@/components/shared/feedback/LoadingSpinner';
import { formatMoney, formatShortDate } from '@/lib/formatters';

/** Remaining amount rounded to 2 decimals — raw float subtraction leaks values like 0.19999999999999998 into the payment input. */
function remainingOf(row: any): number {
  return Math.round((Number(row.amount) - Number(row.paidAmount ?? 0)) * 100) / 100;
}
function Group({ title, rows, onPay }: { title: string; rows: any[]; onPay: (id: string, amount: number) => Promise<void> }) {
  return <section className="space-y-3">
    <h2 className="font-semibold">
      {title}
    </h2>
    {rows.length ? rows.map(r => <InstallmentRow key={r.id} row={r} onPay={onPay} />) : <div className="rounded-xl border border-dashed p-6 text-sm text-muted-foreground">لا توجد أقساط.</div>}
  </section>
}
function InstallmentRow({ row, onPay }: { row: any; onPay: (id: string, amount: number) => Promise<void> }) {
  const [amount, setAmount] = useState(String(remainingOf(row)));
  return <article className="rounded-xl border bg-card p-4">
    <div className="flex justify-between gap-3">
      <div>
        <strong>
          {row.sale?.customer?.name ?? row.sale?.buyerName ?? 'عميل'}
        </strong>
        <p className="text-sm text-muted-foreground">قسط {row.installmentNo} · استحقاق {formatShortDate(row.dueDate)}</p>
      </div>
      <strong>{formatMoney(remainingOf(row))}</strong>
    </div>
    <div className="mt-3 flex gap-2">
      <Input type="number" min="0.01" max={Number(row.amount) - Number(row.paidAmount ?? 0)} value={amount} onChange={e => setAmount(e.target.value)} />
      <Button
        disabled={Number(amount) <= 0 || Number(amount) > Number(row.amount) - Number(row.paidAmount ?? 0)}
        onClick={() => { void onPay(row.id, Math.min(Number(amount), Number(row.amount) - Number(row.paidAmount ?? 0))).catch(() => undefined); }}
      >دفع القسط</Button>
    </div>
  </article>
}
export default function InstallmentsPage() {
  const overview = useInstallmentsOverview();
  const pay = usePayInstallment();
  const onPay = async (id: string, amount: number) => {
    await pay.mutateAsync({ id, amount })
  };
  return <main className="mx-auto max-w-5xl space-y-7 p-4 sm:p-6" dir="rtl">
    <header>
      <h1 className="text-2xl font-bold">الأقساط</h1>
      <p className="text-sm text-muted-foreground">تابع الأقساط القادمة والمتأخرة وسجّل الدفعات.</p>
    </header>
    {overview.isLoading ? (
      <div className="flex justify-center py-8">
        <LoadingSpinner />
      </div>
    ) : overview.isError ? (
      // Without this a failed fetch looked identical to "no installments".
      <EmptyState
        title="تعذّر تحميل الأقساط"
        action={
          <Button variant="outline" onClick={() => void overview.refetch()}>
            إعادة المحاولة
          </Button>
        }
      />
    ) : (
      <>
        <Group title="متأخرة" rows={overview.data?.overdue ?? []} onPay={onPay} />
        <Group title="قادمة" rows={overview.data?.upcoming ?? []} onPay={onPay} />
      </>
    )}
  </main>
}
