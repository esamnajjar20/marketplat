'use client';
import { useMemo, useState } from 'react';
import { useSalesChart } from '@/hooks/queries/useSales';
import { LoadingGate } from '@/components/shared/feedback/LoadingGate';
import { Skeleton } from '@/components/shared/ui/Skeleton';
import { Download } from 'lucide-react';
import { formatMoney, formatShortDate } from '@/lib/formatters';

const RANGES = [
  { key: 'default', label: 'الكل' },
  { key: 'today', label: 'اليوم' },
  { key: 'week', label: 'هذا الأسبوع' },
  { key: 'month', label: 'هذا الشهر' },
  { key: 'custom', label: 'مخصص' },
] as const;
type RangeKey = (typeof RANGES)[number]['key'];

function rangeFor(key: RangeKey, customFrom: string, customTo: string): { from?: string; to?: string } | undefined {
  const now = new Date();
  const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (key === 'today') return { from: startOfDay.toISOString() };
  if (key === 'week') { const d = new Date(startOfDay); d.setDate(d.getDate() - ((d.getDay() + 1) % 7)); return { from: d.toISOString() }; }
  if (key === 'month') return { from: new Date(now.getFullYear(), now.getMonth(), 1).toISOString() };
  if (key === 'custom') {
    const from = customFrom ? new Date(`${customFrom}T00:00:00`) : null;
    const to = customTo ? new Date(`${customTo}T23:59:59`) : null;
    if (!from && !to) return undefined;
    if (from && to && to < from) return undefined;
    return { ...(from ? { from: from.toISOString() } : {}), ...(to ? { to: to.toISOString() } : {}) };
  }
  return undefined;
}

const SERIES = [
  { key: 'revenue', label: 'الإيرادات', text: 'text-chart-1', width: 3, dash: undefined, opacity: 1 },
  { key: 'paid', label: 'المدفوع', text: 'text-chart-3', width: 2, dash: '6 5', opacity: 0.85 },
  { key: 'due', label: 'الديون', text: 'text-destructive', width: 2, dash: undefined, opacity: 0.75 },
] as const;

export function SalesChart() {
  const [period, setPeriod] = useState<'day'|'week'|'month'>('day');
  const [rangeKey, setRangeKey] = useState<RangeKey>('default');
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');
  // Recomputed only when the selection changes, so the query key stays stable.
  const range = useMemo(() => rangeFor(rangeKey, customFrom, customTo), [rangeKey, customFrom, customTo]);
  const { data = [], isLoading, isError } = useSalesChart(period, range);
  const points = useMemo(() => range ? data.slice(-90) : data.slice(-30), [data, range]);
  const exportCsv = () => {
    const rows = [['التاريخ', 'الإيرادات', 'المدفوع', 'الديون', 'عدد العمليات'], ...points.map(p => [p.date, p.revenue, p.paid, p.due, p.count])];
    const blob = new Blob(['\uFEFF' + rows.map(r => r.join(',')).join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sales-chart-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };
  const max = Math.max(1, ...points.map(p => Math.max(p.revenue, p.due, p.paid)));
  const totals = useMemo(() => points.reduce((a, p) => ({
    revenue: a.revenue + Number(p.revenue), paid: a.paid + Number(p.paid), due: a.due + Number(p.due),
  }), { revenue: 0, paid: 0, due: 0 }), [points]);
  // Fluid viewBox: the SVG stretches to the container width (no min-width, so
  // phones never need horizontal scrolling); strokes use non-scaling-stroke.
  const width = 720, height = 240, padX = 8, padY = 12;
  const x = (i:number) => padX + (points.length <= 1 ? (width - padX*2) / 2 : i * (width - padX*2) / (points.length-1));
  const y = (v:number) => height-padY - (v/max)*(height-padY*2);
  const line = (key:'revenue'|'due'|'paid') => points.map((p,i)=>`${x(i)},${y(Number(p[key]))}`).join(' ');
  const first = points[0]?.date;
  const last = points[points.length - 1]?.date;
  return <section className="min-w-0 rounded-2xl border border-border/70 bg-card shadow-sm p-3 sm:p-4" dir="rtl">
    <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
      <div><h2 className="font-extrabold">أداء المبيعات</h2><p className="text-xs text-muted-foreground">{range ? 'خلال الفترة المحددة' : 'آخر 30 فترة متاحة'}</p></div>
      <div className="flex rounded-lg border p-1">{(['day','week','month'] as const).map(v=><button key={v} type="button" aria-pressed={period===v} onClick={()=>setPeriod(v)} className={`min-h-9 rounded-md px-3 py-1.5 text-xs font-semibold ${period===v?'bg-primary text-primary-foreground':'text-muted-foreground'}`}>{v==='day'?'يومي':v==='week'?'أسبوعي':'شهري'}</button>)}</div>
    </div>
    <div className="mb-3 flex flex-wrap items-center gap-2">
      <div className="flex min-w-0 gap-1.5 overflow-x-auto" role="group" aria-label="الفترة الزمنية">
        {RANGES.map(r => <button key={r.key} type="button" aria-pressed={rangeKey === r.key} onClick={() => setRangeKey(r.key)} className={`min-h-9 shrink-0 rounded-full border px-3 text-xs font-semibold ${rangeKey === r.key ? 'border-primary/30 bg-primary/10 text-primary' : 'text-muted-foreground'}`}>{r.label}</button>)}
      </div>
      <button type="button" onClick={exportCsv} disabled={!points.length} className="ms-auto inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 text-xs font-semibold text-muted-foreground disabled:opacity-50"><Download className="h-3.5 w-3.5" aria-hidden="true" />CSV</button>
    </div>
    {rangeKey === 'custom' ? <div className="mb-3 grid grid-cols-2 gap-2" dir="rtl">
      <label className="space-y-1 text-xs text-muted-foreground">من<input type="date" value={customFrom} max={customTo || undefined} onChange={e => setCustomFrom(e.target.value)} className="h-10 w-full rounded-md border bg-background px-2 text-sm text-foreground" /></label>
      <label className="space-y-1 text-xs text-muted-foreground">إلى<input type="date" value={customTo} min={customFrom || undefined} onChange={e => setCustomTo(e.target.value)} className="h-10 w-full rounded-md border bg-background px-2 text-sm text-foreground" /></label>
    </div> : null}
    {isLoading ? <LoadingGate loading={isLoading} label="جارٍ تحميل رسم المبيعات" fallback={<Skeleton className="h-56 rounded-lg" />}>{null}</LoadingGate> : isError ? <p className="py-12 text-center text-sm text-destructive">تعذر تحميل الرسم البياني.</p> : points.length === 0 ? <p className="py-12 text-center text-sm text-muted-foreground">لا توجد بيانات كافية بعد.</p> : <>
      <div className="grid grid-cols-3 gap-2">
        {SERIES.map(s => <div key={s.key} className="min-w-0 rounded-xl bg-muted/40 p-2 sm:p-3">
          <div className="flex items-center gap-1.5"><span className={`h-2 w-2 shrink-0 rounded-full bg-current ${s.text}`} aria-hidden="true" /><span className="truncate text-2xs-tight text-muted-foreground">{s.label}</span></div>
          <strong className="mt-1 block truncate text-sm tabular-nums sm:text-base">{formatMoney(totals[s.key])}</strong>
        </div>)}
      </div>
      <div className="mt-3 flex gap-2" dir="ltr">
        <span className="w-12 shrink-0 text-start text-2xs-tight tabular-nums text-muted-foreground sm:w-16">{formatMoney(max)}</span>
        <div className="min-w-0 flex-1">
          <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" className="h-44 w-full sm:h-60" role="img" aria-label="رسم بياني للمبيعات">
            {[0, 0.5, 1].map(t => <line key={t} x1={0} x2={width} y1={y(max*t)} y2={y(max*t)} stroke="currentColor" opacity={t === 0 ? 0.25 : 0.1} vectorEffect="non-scaling-stroke" />)}
            {SERIES.map(s => <polyline key={s.key} className={s.text} fill="none" stroke="currentColor" strokeWidth={s.width} strokeLinecap="round" strokeLinejoin="round" strokeDasharray={s.dash} opacity={s.opacity} vectorEffect="non-scaling-stroke" points={line(s.key)} />)}
          </svg>
          <div className="mt-1 flex justify-between text-2xs-tight text-muted-foreground">
            <span>{first ? formatShortDate(first) : ''}</span><span>{points.length > 1 && last ? formatShortDate(last) : ''}</span>
          </div>
        </div>
      </div>
    </>}
  </section>;
}
