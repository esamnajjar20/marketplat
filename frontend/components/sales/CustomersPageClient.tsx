'use client';
import { isValidBuyerPhone, BUYER_PHONE_ERROR } from '@/lib/buyerPhone';
import { useEffect, useState } from 'react';
import { Users, RefreshCw, Plus, Star, Ban, Repeat } from 'lucide-react';
import { useCustomers, useCustomerOverview } from '@/hooks/queries/useCustomers';
import { useCreateCustomer, useUpdateCustomer } from '@/hooks/mutations/useCustomerMutations';
import { Button } from '@/components/shared/ui/Button';
import { Input } from '@/components/shared/ui/Input';
import { Badge } from '@/components/shared/ui/Badge';
import { LoadingGate } from '@/components/shared/feedback/LoadingGate';
import { Skeleton } from '@/components/shared/ui/Skeleton';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/shared/ui/Dialog';
import { formatMoney, formatShortDate } from '@/lib/formatters';
import { toastMutationError } from '@/lib/mutationFeedback';
import { useCustomerSaleDialog } from './useCustomerSaleDialog';

/** Arabic-Indic / Persian digits -> ASCII so the phone check and the API accept them. */
function toAsciiDigits(value: string): string {
  return value
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

export default function CustomersPage() {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ name: '', phone: '', email: '', address: '', note: '' });
  const [debouncedQ, setDebouncedQ] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQ(toAsciiDigits(q).trim()), 300);
    return () => clearTimeout(timer);
  }, [q]);
  const hasSearch = debouncedQ.length > 0;
  const overview = useCustomerOverview({ page: 1, limit: 50 });
  const query = useCustomers({ page: 1, limit: 50, q: debouncedQ || undefined }, hasSearch);
  const create = useCreateCustomer();
  const update = useUpdateCustomer();
  const { sellTo, repeatLast, busyId, dialog } = useCustomerSaleDialog();
  const items = hasSearch ? (query.data?.items ?? []) : (overview.data?.customers?.items ?? []);
  const summary = overview.data?.summary;
  const isLoading = hasSearch ? query.isLoading : overview.isLoading;
  const isError = hasSearch ? query.isError : (overview.isError || Boolean(overview.data?.failures.customers));
  const refresh = () => hasSearch ? query.refetch() : overview.refetch();
  const save = async () => {
    if (!form.name.trim() || !isValidBuyerPhone(form.phone)) return;
    try {
      await create.mutateAsync({ ...form, phone: form.phone.trim() || null, email: form.email || null, address: form.address || null, note: form.note || null });
    } catch (error) {
      toastMutationError(error);
      return;
    }
    setForm({ name: '', phone: '', email: '', address: '', note: '' });
    setOpen(false);
  };
  const toggle = async (id: string, payload: { isVip: boolean } | { isBlacklisted: boolean }) => {
    if (update.isPending) return;
    try {
      await update.mutateAsync({ id, payload });
    } catch (error) {
      toastMutationError(error);
    }
  };
  return <main dir="rtl" className="mx-auto w-full max-w-6xl space-y-6 px-4 py-6">
    <header className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div>
        <div className="flex items-center gap-2">
          <Users className="h-6 w-6 text-primary" />
          <h1 className="text-2xl font-bold">إدارة العملاء CRM</h1>
        </div>
        <p className="mt-1 text-sm text-muted-foreground">تابع قيمة العملاء، الدين، VIP، العملاء غير النشطين وبيانات التواصل.</p>
      </div>
      <div className="flex gap-2">
        <Button variant="outline" onClick={() => void refresh()}><RefreshCw className="ms-2 h-4 w-4" />تحديث</Button>
        <Button onClick={() => setOpen(true)}><Plus className="ms-2 h-4 w-4" />عميل جديد</Button>
      </div>
    </header>
    {overview.data?.failures.summary ? <p className="text-sm text-destructive" role="status">تعذر تحميل إحصائيات العملاء.</p> : null}
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
      {[['العملاء', summary?.totalCustomers ?? 0], ['VIP', summary?.vipCustomers ?? 0], ['مدينون', summary?.debtors ?? 0], ['غير نشطين', summary?.inactiveCustomers ?? 0], ['إجمالي المشتريات', `${formatMoney((summary?.totalSpent ?? 0))}`], ['متوسط العميل', `${formatMoney((summary?.averageCustomerSpend ?? 0))}`]].map(([label, value]) => <div key={String(label)} className="rounded-xl border bg-card p-4">
        <span className="text-xs text-muted-foreground">
          {label}
        </span>
        <strong className="mt-1 block text-lg">
          {value}
        </strong>
      </div>)}
    </div>
    <div className="rounded-xl border bg-card p-4">
      <Input value={q} onChange={e => setQ(e.target.value)} placeholder="ابحث بالاسم أو رقم الجوال…" aria-label="ابحث بالاسم أو رقم الجوال" />
    </div>
    {isLoading ? <LoadingGate loading={isLoading} label="جارٍ تحميل العملاء" fallback={<div className="grid gap-3 py-2 md:grid-cols-2" aria-hidden="true">
      {Array.from({ length: 4 }).map((_, i) => <div key={i} className="space-y-3 rounded-xl border bg-card p-4">
        <Skeleton className="h-5 w-1/2" />
        <Skeleton className="h-3 w-2/3" />
        <Skeleton className="h-12 w-full" />
      </div>)}
    </div>}>
      {null}
    </LoadingGate> : isError ? <div className="space-y-3 py-12 text-center">
      <p className="text-destructive">تعذر تحميل العملاء.</p>
      <Button variant="outline" onClick={() => void refresh()}><RefreshCw className="ms-2 h-4 w-4" />إعادة المحاولة</Button>
    </div> : items.length === 0 ? <div className="rounded-xl border border-dashed p-12 text-center text-muted-foreground">{debouncedQ ? "لا يوجد عملاء يطابقون بحثك." : "لا يوجد عملاء بعد."}</div> : <div className="grid gap-3 md:grid-cols-2">
      {items.map(c => <article key={c.id} className="rounded-xl border bg-card p-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="font-semibold">
              {c.name}
            </h2>
            <p dir="ltr" className="mt-1 text-sm text-muted-foreground text-right">
              {c.phone || 'بدون جوال'}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {c.email || 'بدون بريد'}
              {c.lastPurchaseAt ? ` · آخر شراء ${formatShortDate(c.lastPurchaseAt)}` : ''}
            </p>
          </div>
          <div className="flex gap-1">
            {c.isVip ? <Badge><Star className="ms-1 h-3 w-3" />VIP</Badge> : null}
            {c.isBlacklisted ? <Badge variant="destructive"><Ban className="ms-1 h-3 w-3" />محظور</Badge> : null}
          </div>
        </div>
        <div className="mt-4 grid grid-cols-3 gap-2 text-sm">
          <div>
            <span className="text-muted-foreground">المشتريات</span>
            <strong className="block">{formatMoney(Number(c.totalSpent))}</strong>
          </div>
          <div>
            <span className="text-muted-foreground">الدين</span>
            <strong className="block">{formatMoney(Number(c.totalDue))}</strong>
          </div>
          <div>
            <span className="text-muted-foreground">العمليات</span>
            <strong className="block">
              {c.purchaseCount}
            </strong>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button size="sm" disabled={c.isBlacklisted} onClick={() => sellTo(c)}>
            <Plus className="ms-1 h-4 w-4" />بيع جديد
          </Button>
          {c.purchaseCount > 0 ? <Button size="sm" variant="outline" disabled={c.isBlacklisted || busyId === c.id} onClick={() => void repeatLast(c)}>
            <Repeat className="ms-1 h-4 w-4" />كرّر آخر بيع
          </Button> : null}
          <Button size="sm" variant="outline" disabled={update.isPending} onClick={() => void toggle(c.id, { isVip: !c.isVip })}>
            {c.isVip ? 'إزالة VIP' : 'تعيين VIP'}
          </Button>
          <Button size="sm" variant="outline" disabled={update.isPending} onClick={() => void toggle(c.id, { isBlacklisted: !c.isBlacklisted })}>
            {c.isBlacklisted ? 'إلغاء الحظر' : 'حظر'}
          </Button>
        </div>
      </article>)}
    </div>}
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>عميل جديد</DialogTitle>
          <DialogDescription>أدخل بيانات العميل. الاسم فقط مطلوب.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <Input placeholder="الاسم *" aria-label="اسم العميل" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} />
          <Input dir="ltr" placeholder="الجوال" aria-label="جوال العميل" value={form.phone} aria-invalid={!isValidBuyerPhone(form.phone)} onChange={e => setForm({ ...form, phone: toAsciiDigits(e.target.value) })} />
          {!isValidBuyerPhone(form.phone) && <p role="alert" className="text-xs text-destructive">{BUYER_PHONE_ERROR}</p>}
          <Input dir="ltr" placeholder="البريد" aria-label="بريد العميل" value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} />
          <Input placeholder="العنوان" aria-label="عنوان العميل" value={form.address} onChange={e => setForm({ ...form, address: e.target.value })} />
          <Input placeholder="ملاحظة" aria-label="ملاحظة عن العميل" value={form.note} onChange={e => setForm({ ...form, note: e.target.value })} />
        </div>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => setOpen(false)}>إلغاء</Button>
          <Button disabled={create.isPending || !form.name.trim() || !isValidBuyerPhone(form.phone)} onClick={() => void save()}>
            {create.isPending ? 'جارٍ الحفظ…' : 'حفظ العميل'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    {dialog}
  </main>
}
