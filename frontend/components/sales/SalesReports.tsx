'use client';

import { Download, FileText, Printer } from 'lucide-react';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { salesApi } from '@/api/sales.api';
import { Button } from '@/components/shared/ui/Button';
import { useSalesReport } from '@/hooks/queries/useSales';
import type { SalePaymentStatus } from '@/types/sale.types';
import { formatShortDate } from '@/lib/formatters';

const money = (value: number) => Number(value || 0).toFixed(2);

// The on-screen table is a preview, not a full export. Keep the JSON response
// bounded; aggregate totals still cover all matching sales on the server.
// CSV export remains independently sized and streamed.
const REPORT_PREVIEW_LIMIT = 100;
const REPORT_EXPORT_LIMIT = 5000;

export function SalesReports() {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [status, setStatus] = useState<SalePaymentStatus | ''>('');
  const [isExporting, setIsExporting] = useState(false);
  // A start date after the end date is rejected by the server and used to
  // surface as "failed to load". Catch it before the request is made.
  const rangeInvalid = Boolean(from && to && from > to);
  const filters = useMemo(
    () => ({
      from: !rangeInvalid && from ? from : undefined,
      to: !rangeInvalid && to ? `${to}T23:59:59.999` : undefined,
      status: status || undefined,
    }),
    [from, to, status, rangeInvalid]
  );
  const params = useMemo(() => ({ ...filters, limit: REPORT_PREVIEW_LIMIT }), [filters]);
  const { data, isLoading, isError } = useSalesReport(params);

  const download = async () => {
    if (!data || isExporting || rangeInvalid) return;
    setIsExporting(true);
    try {
      const response = await salesApi.exportReportCsv({ ...filters, limit: REPORT_EXPORT_LIMIT });
      const blob = response.data instanceof Blob
        ? response.data
        : new Blob([response.data], { type: 'text/csv;charset=utf-8' });
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = `sales-report-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1_000);
    } catch {
      toast.error('تعذّر تصدير التقرير. حاول مرة أخرى.');
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <section className="space-y-4" dir="rtl">
      <div className="print:hidden grid grid-cols-2 items-end gap-3 rounded-xl border bg-card p-4 sm:flex sm:flex-wrap">
        <label className="text-sm">
          من
          <input
            type="date"
            value={from}
            onChange={event => setFrom(event.target.value)}
            className="mt-1 block w-full rounded-lg border bg-background px-3 py-2 sm:w-auto"
          />
        </label>
        <label className="text-sm">
          إلى
          <input
            type="date"
            value={to}
            onChange={event => setTo(event.target.value)}
            className="mt-1 block w-full rounded-lg border bg-background px-3 py-2 sm:w-auto"
          />
        </label>
        <label className="col-span-2 text-sm sm:col-span-1">
          الحالة
          <select
            value={status}
            onChange={event => setStatus(event.target.value as SalePaymentStatus | '')}
            className="mt-1 block w-full rounded-lg border bg-background px-3 py-2 sm:w-auto"
          >
            <option value="">الكل</option>
            <option value="PAID">مدفوع</option>
            <option value="PARTIAL">جزئي</option>
            <option value="UNPAID">غير مدفوع</option>
            <option value="OVERDUE">متأخر</option>
          </select>
        </label>
        <div className="col-span-2 flex gap-2 sm:ms-auto [&>button]:flex-1 sm:[&>button]:flex-none">
          <Button variant="outline" onClick={() => window.print()}>
            <Printer className="ms-2 h-4 w-4" /> PDF / طباعة
          </Button>
          <Button onClick={download} disabled={!data || isExporting || rangeInvalid}>
            <Download className="h-4 w-4" />
            {isExporting ? 'جارٍ التصدير...' : 'CSV'}
          </Button>
        </div>
      </div>

      {rangeInvalid ? (
        <div role="alert" className="rounded-xl border border-destructive/40 bg-destructive/5 p-4 text-center text-sm text-destructive">
          تاريخ البداية يجب أن يكون قبل تاريخ النهاية.
        </div>
      ) : isLoading ? (
        <div className="h-64 loading-pulse rounded-xl border bg-muted/40" />
      ) : isError ? (
        <div className="rounded-xl border p-6 text-center text-destructive">
          تعذر تحميل التقرير.
        </div>
      ) : data ? (
        <>
          <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
            {[
              ['الإيراد', data.totals.revenue],
              ['التكلفة', data.totals.cost],
              ['الربح', data.totals.profit],
              ['المدفوع', data.totals.paid],
              ['المتبقي', data.totals.due],
              ['المرتجع', data.totals.refunded],
            ].map(([label, value]) => (
              <div key={String(label)} className="rounded-xl border bg-card p-3">
                <div className="text-xs text-muted-foreground">{label}</div>
                <div className="mt-1 font-bold">{money(Number(value))} ₪</div>
              </div>
            ))}
          </div>
          {data.hasMore ? (
            <p className="rounded-lg border border-dashed px-3 py-2 text-xs text-muted-foreground" role="status">
              يعرض الجدول أحدث {data.count} عملية من أصل {data.totalCount ?? data.count}. المجاميع أعلاه تشمل كل
              العمليات المطابقة للفلتر، ويمكنك تصدير CSV للحصول على عدد أكبر من الصفوف.
            </p>
          ) : null}
          <div className="overflow-x-auto overscroll-x-contain rounded-xl border bg-card">
            <table className="w-full min-w-[900px] text-sm">
              <thead className="bg-muted/50 text-start">
                <tr>
                  {['الفاتورة', 'التاريخ', 'العميل', 'المنتج', 'الإيراد', 'التكلفة', 'الربح', 'المدفوع', 'المتبقي'].map(header => (
                    <th key={header} className="px-3 py-3">{header}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.rows.map(row => (
                  <tr key={row.id} className="border-t">
                    <td className="px-3 py-3 font-medium">{row.invoiceNumber ?? '—'}</td>
                    <td className="px-3 py-3">
                      {formatShortDate(row.soldAt)}
                    </td>
                    <td className="px-3 py-3">{row.buyerName}</td>
                    <td className="px-3 py-3">{row.title}</td>
                    <td className="px-3 py-3">{money(row.revenue)}</td>
                    <td className="px-3 py-3">{money(row.cost)}</td>
                    <td className="px-3 py-3 font-semibold">{money(row.profit)}</td>
                    <td className="px-3 py-3">{money(row.paid)}</td>
                    <td className="px-3 py-3">{money(row.due)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}

      {!isLoading && !data?.rows.length && (
        <div className="rounded-xl border border-dashed p-8 text-center text-muted-foreground">
          <FileText className="mx-auto h-8 w-8" />
          <p className="mt-2">لا توجد عمليات ضمن الفلتر.</p>
        </div>
      )}
    </section>
  );
}
