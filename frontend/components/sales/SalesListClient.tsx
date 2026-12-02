'use client';

import { useEffect, useMemo, useState } from 'react';
import { Plus, RefreshCw, ShoppingCart, WalletCards } from 'lucide-react';
import { Button } from '@/components/shared/ui/Button';
import { Input } from '@/components/shared/ui/Input';
import { SaleCard } from './SaleCard';
import { POSDialog } from './POSDialog';
import { AddSaleDialog } from './AddSaleDialog';
import { useSales } from '@/hooks/queries/useSales';

const STATUS_FILTERS = [
  { key: '', label: 'الكل' },
  { key: 'PAID', label: 'مدفوع' },
  { key: 'PARTIAL', label: 'جزئي' },
  { key: 'UNPAID', label: 'غير مدفوع' },
] as const;
const DATE_FILTERS = [
  { key: 'all', label: 'كل الفترات' },
  { key: 'today', label: 'اليوم' },
  { key: 'week', label: 'هذا الأسبوع' },
  { key: 'month', label: 'هذا الشهر' },
] as const;
type DateFilter = (typeof DATE_FILTERS)[number]['key'];

function dateFrom(key: DateFilter): string | undefined {
  const now = new Date();
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (key === 'today') return day.toISOString();
  if (key === 'week') { day.setDate(day.getDate() - ((day.getDay() + 1) % 7)); return day.toISOString(); }
  if (key === 'month') return new Date(now.getFullYear(), now.getMonth(), 1).toISOString();
  return undefined;
}

export function SalesListClient() {
  const [open, setOpen] = useState(false);
  const [posOpen, setPosOpen] = useState(false);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [status, setStatus] = useState<(typeof STATUS_FILTERS)[number]['key']>('');
  const [dateKey, setDateKey] = useState<DateFilter>('all');
  // Search/status/date are applied by the server so older sales are found too.
  useEffect(() => {
    const t = window.setTimeout(() => { setDebounced(search.trim()); setPage(1); }, 350);
    return () => window.clearTimeout(t);
  }, [search]);
  const from = useMemo(() => dateFrom(dateKey), [dateKey]);
  // The unfiltered first page keeps the same params as SalesPageClient so it shares its cache.
  const { data, isLoading, isError, refetch } = useSales({
    page, limit: 12,
    ...(debounced ? { q: debounced } : {}),
    ...(status ? { status } : {}),
    ...(from ? { from } : {}),
  });
  const filtered = data?.items ?? [];
  const hasFilters = Boolean(debounced || status || from);

  return (
    <div className="space-y-4 lg:space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between lg:gap-4">
        <div>
          <h2 className="text-xl font-extrabold">سجل المبيعات</h2>
          <p className="text-sm text-muted-foreground">راجع عمليات البيع والدفعات والإيصالات.</p>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button className="rounded-xl font-bold" onClick={() => setOpen(true)}>
            <Plus className="ms-2 h-4 w-4" />
            تسجيل بيع
          </Button>
          <Button variant="outline" className="rounded-xl font-bold" onClick={() => setPosOpen(true)}>
            <ShoppingCart className="ms-2 h-4 w-4" />
            نقطة بيع متعددة المنتجات
          </Button>
        </div>
      </div>

      <section className="rounded-2xl border border-border/70 bg-card shadow-sm p-4">
        <div className="flex flex-col gap-3 sm:flex-row">
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="ابحث باسم المنتج أو العميل أو رقم الفاتورة…"
            aria-label="البحث في المبيعات"
          />
          <Button variant="outline" onClick={() => void refetch()}>
            <RefreshCw className="ms-2 h-4 w-4" />
            تحديث
          </Button>
        </div>
        <div className="mt-3 space-y-2">
          <div className="flex gap-1.5 overflow-x-auto" role="group" aria-label="حالة الدفع">
            {STATUS_FILTERS.map((f) => (
              <button key={f.key} type="button" aria-pressed={status === f.key} onClick={() => { setStatus(f.key); setPage(1); }} className={`min-h-9 shrink-0 rounded-full border px-3 text-xs font-semibold ${status === f.key ? 'border-primary/30 bg-primary/10 text-primary' : 'text-muted-foreground'}`}>{f.label}</button>
            ))}
          </div>
          <div className="flex gap-1.5 overflow-x-auto" role="group" aria-label="الفترة">
            {DATE_FILTERS.map((f) => (
              <button key={f.key} type="button" aria-pressed={dateKey === f.key} onClick={() => { setDateKey(f.key); setPage(1); }} className={`min-h-9 shrink-0 rounded-full border px-3 text-xs font-semibold ${dateKey === f.key ? 'border-primary/30 bg-primary/10 text-primary' : 'text-muted-foreground'}`}>{f.label}</button>
            ))}
          </div>
        </div>
      </section>

      {isLoading ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 sm:gap-4">
          {Array.from({ length: 6 }).map((_, index) => (
            <div key={index} className="h-36 loading-pulse rounded-2xl border bg-muted/40" />
          ))}
        </div>
      ) : isError ? (
        <div className="rounded-2xl border border-border/70 p-8 text-center">
          <p className="text-destructive">تعذر تحميل المبيعات.</p>
          <Button className="mt-3" variant="outline" onClick={() => void refetch()}>
            إعادة المحاولة
          </Button>
        </div>
      ) : filtered.length ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 sm:gap-4">
          {filtered.map((sale) => <SaleCard key={sale.id} sale={sale} />)}
        </div>
      ) : (
        <div className="rounded-2xl border border-dashed p-12 text-center">
          <WalletCards className="mx-auto h-10 w-10 text-muted-foreground" />
          <h3 className="mt-3 font-semibold">لا توجد مبيعات مطابقة</h3>
          <p className="mt-1 text-sm text-muted-foreground">سجّل عملية بيع جديدة أو غيّر عبارة البحث.</p>
          <Button className="mt-4 rounded-xl font-bold" onClick={() => setOpen(true)}>
            <Plus className="ms-2 h-4 w-4" />
            تسجيل بيع
          </Button>
        </div>
      )}

      {!isLoading && !isError && hasFilters && filtered.length === 0 ? <div className="text-center"><Button variant="ghost" size="sm" onClick={() => { setSearch(''); setStatus(''); setDateKey('all'); }}>مسح الفلاتر وعرض المبيعات</Button></div> : null}

      {data?.meta?.totalPages && data.meta.totalPages > 1 ? (
        <div className="flex items-center justify-center gap-3">
          <Button variant="outline" disabled={page <= 1} onClick={() => setPage((value) => value - 1)}>
            السابق
          </Button>
          <span className="text-sm text-muted-foreground">صفحة {page} من {data.meta.totalPages}</span>
          <Button variant="outline" disabled={!data.meta.hasNextPage} onClick={() => setPage((value) => value + 1)}>
            التالي
          </Button>
        </div>
      ) : null}

      <AddSaleDialog open={open} onOpenChange={setOpen} />
      <POSDialog open={posOpen} onOpenChange={setPosOpen} />
    </div>
  );
}
