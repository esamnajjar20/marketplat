'use client';

import { useSalesDashboard } from '@/hooks/queries/useSales';
import { Skeleton } from '@/components/shared/ui/Skeleton';
import { formatMoney } from '@/lib/formatters';

/** Analytics tab: KPI tiles + top products/customers (same cache as the overview dashboard). */
export function SalesAnalyticsKpis() {
  const { data, isLoading } = useSalesDashboard();
  if (isLoading) return <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4" aria-hidden="true">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-20 rounded-2xl" />)}</div>;
  if (!data) return null;
  const s = data.summary;
  const tiles: Array<[string, string]> = [
    ['مبيعات الشهر', formatMoney(s.totalRevenue)],
    ['عدد العمليات', String(s.salesCount)],
    ['المدفوع', formatMoney(s.totalPaid)],
    ['الديون', formatMoney(data.debt.totalDue)],
  ];
  return <div className="grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-4">{tiles.map(([label, value]) => <div key={label} className="min-w-0 rounded-2xl border border-border/70 bg-card p-3 shadow-sm sm:p-4"><div className="text-xs text-muted-foreground">{label}</div><div className="mt-1 truncate text-lg font-extrabold tabular-nums sm:text-xl">{value}</div></div>)}</div>;
}

export function SalesAnalyticsTops() {
  const { data } = useSalesDashboard();
  if (!data) return null;
  const customers = (data.topCustomers ?? []).slice(0, 5);
  const products = (data.topProducts ?? []).slice(0, 5);
  const List = ({ title, rows }: { title: string; rows: Array<{ key: string; name: string; value: string }> }) => (
    <section className="min-w-0 rounded-2xl border border-border/70 bg-card p-3.5 shadow-sm">
      <h3 className="mb-3 text-sm font-extrabold">{title}</h3>
      <div className="space-y-2">
        {rows.map((r, i) => <div key={r.key} className="flex items-center justify-between gap-3 rounded-xl bg-muted/30 px-3 py-2.5 text-sm"><span className="min-w-0 truncate font-medium"><span className="me-1.5 text-muted-foreground">{i + 1}.</span>{r.name}</span><span className="shrink-0 font-extrabold tabular-nums">{r.value}</span></div>)}
        {!rows.length && <p className="py-6 text-center text-sm text-muted-foreground">لا توجد بيانات.</p>}
      </div>
    </section>
  );
  return <div className="grid gap-3 lg:grid-cols-2 lg:gap-4">
    <List title="أفضل المنتجات" rows={products.map((p, i) => ({ key: `${p.productId ?? p.title}-${i}`, name: p.title, value: formatMoney(p.revenue) }))} />
    <List title="أفضل العملاء" rows={customers.map((c, i) => ({ key: `${c.customerId ?? c.buyerName}-${i}`, name: c.buyerName, value: formatMoney(Number(c._sum?.totalPrice ?? 0)) }))} />
  </div>;
}
