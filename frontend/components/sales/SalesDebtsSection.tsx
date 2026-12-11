'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { signalNavigationStart } from '@/components/shared/NavigationProgress';
import { AlertTriangle, FileText } from 'lucide-react';
import { useDebts } from '@/hooks/queries/useDebts';
import { Button } from '@/components/shared/ui/Button';
import { FilterChipGroup } from '@/components/shared/filters/FilterChipGroup';
import { LoadingGate } from '@/components/shared/feedback/LoadingGate';
import { Skeleton } from '@/components/shared/ui/Skeleton';
import { buildWhatsAppUrl } from '@/lib/whatsapp';
import { openExternal } from '@/lib/openExternal';
import { formatMoney, formatNumber, formatShortDate } from '@/lib/formatters';

export function SalesDebtsSection() {
  const router = useRouter();
  const [page, setPage] = useState(1);
  const [openingReceiptId, setOpeningReceiptId] = useState<string | null>(null);
  const query = useDebts({ page, limit: 20 });
  const summary = query.data?.summary;
  const debtPage = query.data?.debts ?? null;
  const [overdueOnly, setOverdueOnly] = useState(false);
  // The server already orders debts by due date (oldest first); this narrows the loaded page to late ones.
  const allRows = debtPage?.rows ?? [];
  const isLate = (due: string | null) => Boolean(due) && new Date(due as string).getTime() < Date.now();
  const debtRows = overdueOnly ? allRows.filter((sale) => isLate(sale.dueDate)) : allRows;

  return (
    <div className="space-y-4 lg:space-y-5">
      <div>
        <h2 className="text-xl font-extrabold">الديون</h2>
        <p className="text-sm text-muted-foreground">المبيعات التي ما زال عليها مبلغ مستحق.</p>
      </div>

      {query.data?.failures.summary && (
        <p role="status" className="text-xs text-muted-foreground">تعذر تحديث ملخص الديون حاليًا؛ قائمة الديون متاحة.</p>
      )}

      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 sm:gap-3">
        <div className="rounded-2xl border border-border/70 bg-card p-3 shadow-sm">
          <div className="flex items-center gap-2">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--color-danger-soft)] text-[var(--color-danger)]">
              <AlertTriangle className="h-4 w-4" />
            </span>
            <span className="text-2xs-tight text-muted-foreground">إجمالي الدين</span>
          </div>
          <strong className="mt-1.5 block text-lg font-extrabold tabular-nums">
            {formatMoney(Number(summary?.totalDue ?? 0))}
          </strong>
        </div>
        <div className="rounded-2xl border border-border/70 bg-card p-3 shadow-sm">
          <div className="flex items-center gap-2">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary/10 text-primary">
              <FileText className="h-4 w-4" />
            </span>
            <span className="text-2xs-tight text-muted-foreground">عدد المبيعات المستحقة</span>
          </div>
          <strong className="mt-1.5 block text-lg font-extrabold tabular-nums">
            {formatNumber(Number(summary?.debtorCount ?? query.data?.debts?.totalCount ?? 0))}
          </strong>
        </div>
      </div>

      <FilterChipGroup
        label="تصفية الديون"
        value={overdueOnly ? 'overdue' : 'all'}
        options={[
          { value: 'all', label: 'كل الديون' },
          { value: 'overdue', label: 'متأخر فقط' },
        ]}
        onChange={(next) => setOverdueOnly(next === 'overdue')}
        optionClassName="min-h-11 px-3 py-1.5 sm:min-h-9"
      />

      {query.isLoading ? (
        <LoadingGate
          loading={query.isLoading}
          label="جارٍ تحميل الديون"
          fallback={
            <div className="space-y-2.5" aria-hidden="true">
              {Array.from({ length: 3 }, (_, i) => (
                <Skeleton key={i} className="h-28 rounded-2xl" />
              ))}
            </div>
          }
        >
          {null}
        </LoadingGate>
      ) : (query.isError || query.data?.failures.debts) ? (
        <div className="py-12 text-center text-destructive">تعذر تحميل الديون.</div>
      ) : !debtRows.length ? (
        <div className="rounded-2xl border border-dashed p-10 text-center text-muted-foreground">
          {overdueOnly && allRows.length ? 'لا توجد ديون متأخرة في هذه الصفحة.' : 'لا توجد ديون مستحقة.'}
        </div>
      ) : (
        // VISUAL-BATCH3-A1: auto-fit so the cards always stretch across the
        // hub column — a fixed 3-col grid with 2 cards left ~40% of the
        // desktop width empty. VISUAL-BATCH6-06: auto-fit (not auto-fill) so
        // EMPTY tracks collapse — with auto-fill a single card still
        // occupied just one of three resolved tracks.
        <div className="grid gap-2.5 sm:grid-cols-[repeat(auto-fit,minmax(16rem,1fr))] sm:gap-3">
          {debtRows.map((sale) => {
            const late = isLate(sale.dueDate);
            const text = `مرحبًا ${sale.buyerName}، تذكير ودّي بوجود مبلغ مستحق قدره ${formatMoney(Number(sale.dueAmount))}${sale.invoiceNumber ? ` على الفاتورة ${sale.invoiceNumber}` : ''} (${sale.entityTitle})${sale.dueDate ? `، وموعد السداد ${formatShortDate(sale.dueDate)}` : ''}. شكرًا لتعاملك معنا.`;
            const href = buildWhatsAppUrl({ phone: sale.buyerPhone, text });
            return (
              <article key={sale.id} className="rounded-2xl border border-border/70 bg-card p-3.5 shadow-sm">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="text-card-title font-extrabold">{sale.buyerName}</h3>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {sale.entityTitle}
                      {sale.invoiceNumber ? ` · ${sale.invoiceNumber}` : ''}
                    </p>
                    {sale.dueDate ? (
                      <p className={`mt-1 text-2xs-tight font-semibold ${late ? 'text-destructive' : 'text-muted-foreground'}`}>
                        {late ? 'متأخر · ' : 'الاستحقاق · '}{formatShortDate(sale.dueDate)}
                      </p>
                    ) : null}
                  </div>
                  <div className="text-end">
                    <p className="text-2xs-tight text-muted-foreground">المتبقي</p>
                    <strong className="text-base font-extrabold tabular-nums text-destructive">
                      {formatMoney(Number(sale.dueAmount))}
                    </strong>
                  </div>
                </div>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    className="h-10 flex-1 rounded-xl font-bold"
                    onClick={() => openExternal(href)}
                  >
                    تذكير واتساب
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-10 flex-1 rounded-xl font-bold"
                    onClick={() => {
                      if (openingReceiptId) return;
                      const destination = `/account/sales/${sale.id}/receipt`;
                      setOpeningReceiptId(sale.id);
                      signalNavigationStart(destination);
                      router.push(destination);
                    }}
                    disabled={openingReceiptId !== null}
                  >
                    الإيصال
                  </Button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {debtPage && debtPage.totalPages > 1 && (
        <nav className="flex items-center justify-between gap-3" aria-label="صفحات الديون">
          <span className="text-sm text-muted-foreground">
            صفحة {debtPage.page} من {debtPage.totalPages} · {debtPage.totalCount} ديون
          </span>
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              className="rounded-xl font-bold"
              disabled={!debtPage.hasPrevPage || query.isFetching}
              onClick={() => setPage((current) => Math.max(1, current - 1))}
            >
              السابق
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="rounded-xl font-bold"
              disabled={!debtPage.hasNextPage || query.isFetching}
              onClick={() => setPage((current) => current + 1)}
            >
              التالي
            </Button>
          </div>
        </nav>
      )}
    </div>
  );
}
