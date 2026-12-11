'use client';

import { Button } from '@/components/shared/ui/Button';
import { CloudinaryImage } from '@/components/shared/CloudinaryImage';
import { PaymentHistoryList } from '@/components/sales/payments/PaymentHistoryList';
import { useEffect, useState } from 'react';
import { useSalesReceipt } from '@/hooks/queries/useSales';
import { useDeleteSale } from '@/hooks/mutations/useSaleMutations';
import { ConfirmDialog } from '@/components/shared/feedback/ConfirmDialog';
import { useRouter } from 'next/navigation';
import { buildWhatsAppUrl } from '@/lib/whatsapp';
import { openExternal } from '@/lib/openExternal';
import { formatMoney, formatTimestamp } from '@/lib/formatters';
import IntentPrefetchLink from '@/components/navigation/IntentPrefetchLink';
import { ApiError } from '@/components/shared/ApiError';
import { parseApiError } from '@/lib/errorParser';
import { LoadingSpinner } from '@/components/shared/feedback/LoadingSpinner';

// PERF-BUNDLE-01: `qrcode` (~20 kB) is only needed for the optional receipt
// QR and was previously a top-level import that pulled the whole library into
// every page transitively importing this component. It is now loaded on
// demand inside the effect below, keeping the sales-receipt route chunk lean.
// ShareAdQrDialog already lazy-loads qrcode; this makes it fully deferred
// across the app so it never enters the shared client graph.
export default function ReceiptPage({ id }: { id: string }) {
  // Use the shared API client so this request targets the configured API
  // origin (marketplat-api), not the frontend origin (which has no matching
  // /api/v1 proxy route and returned 404 in production).
  const q = useSalesReceipt(id);
  const router = useRouter();
  const deleteSale = useDeleteSale();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [qr, setQr] = useState('');
  useEffect(() => {
    if (!q.data) return;
    // qrcode loaded lazily so it stays out of the route's eager client chunk.
    void import('qrcode')
      .then((mod) => mod.default.toDataURL(
        `Invoice ${q.data.sale.invoiceNumber ?? id} | Total ${Number(q.data.sale.totalPrice).toFixed(2)} ${q.data.sale.currency} | ${new Date(q.data.sale.soldAt).toISOString()}`,
        { width: 180, margin: 1 },
      ))
      .then(setQr)
      .catch(() => setQr(''));
  }, [q.data, id]);

  if (q.isLoading) {
    return (
      <main className="flex min-h-[50vh] items-center justify-center p-6" dir="rtl">
        <LoadingSpinner label="جارٍ تحميل الإيصال…" />
      </main>
    );
  }
  if (q.isError || !q.data) {
    return (
      <main className="p-6" dir="rtl">
        <ApiError error={parseApiError(q.error)} onRetry={() => q.refetch()} variant="inline" />
      </main>
    );
  }
  const sale = q.data.sale;
  const share = () => {
    const text = `فاتورة ${sale.invoiceNumber ?? ''}\n${sale.entityTitle}\nالإجمالي: ${formatMoney(Number(sale.totalPrice))}\nالمدفوع: ${formatMoney(Number(sale.paidAmount))}\nالمتبقي: ${formatMoney(Number(sale.dueAmount))}`;
    const url = buildWhatsAppUrl({ phone: sale.buyerPhone, text });
    openExternal(url);
  };

  return (
    // VISUAL-BATCH3-A3: extra bottom padding so the mobile bottom nav never
    // covers the last receipt rows.
    <main className="desktop-readable mx-auto max-w-3xl p-4 pb-28 sm:p-6 sm:pb-28 lg:p-8 lg:pb-16" dir="rtl">
      <div className="print:hidden mb-4 flex flex-wrap items-center gap-2">
        <IntentPrefetchLink
          href="/account/sales"
          prefetch={false}
          className="inline-flex h-9 items-center rounded-lg px-2 text-sm-tight font-bold text-[var(--color-primary-strong)] hover:underline"
        >
          → المبيعات
        </IntentPrefetchLink>
        <Button onClick={() => window.print()}>طباعة / حفظ PDF</Button>
        <Button variant="outline" onClick={share}>شارك واتساب</Button>
      </div>
      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title="حذف هذا البيع؟"
        description="سيُحذف البيع وتُعاد كميات المنتجات إلى المخزون ويُحدَّث رصيد العميل ويُحفظ سجل تدقيق بالحذف. لا يمكن التراجع."
        confirmLabel="حذف البيع"
        destructive
        isPending={deleteSale.isPending}
        onConfirm={() => deleteSale.mutate(id, { onSuccess: () => { setConfirmDelete(false); router.push('/account/sales'); } })}
      />
      <article className="rounded-2xl border border-border/70 bg-card p-5 shadow-sm sm:p-6 print:border-0 print:shadow-none">
        <header className="border-b pb-4 text-center">
          {sale.store?.logoUrl && (
            <div className="mb-2 flex justify-center">
              <CloudinaryImage src={sale.store.logoUrl} alt={sale.store.name} width={56} height={56} sizes="56px" />
            </div>
          )}
          {sale.store?.name && <p className="text-base font-bold" data-testid="receipt-store-name">{sale.store.name}</p>}
          {sale.store?.phone && <p className="text-xs text-muted-foreground" dir="ltr" data-testid="receipt-store-phone">{sale.store.phone}</p>}
          <h1 className="text-xl font-extrabold">إيصال بيع</h1>
          <p className="mt-1 text-sm text-muted-foreground">{sale.invoiceNumber ?? 'بدون رقم فاتورة'}</p>
        </header>
        {qr && (
          <div className="my-4 flex justify-center">
            <CloudinaryImage src={qr} alt="QR للفاتورة" width={120} height={120} sizes="120px" />
          </div>
        )}
        <div className="space-y-3 py-5 text-sm">
          <div>
            <span className="text-muted-foreground">الأصناف</span>
            <div className="mt-2 space-y-2">
              {(sale.items?.length ? sale.items : [{ title: sale.entityTitle, quantity: sale.quantity, lineTotal: sale.totalPrice }]).map((item) => (
                <div key={`${'id' in item ? item.id : item.title}-${item.title}-${item.quantity}`} className="flex justify-between gap-3 rounded-lg bg-muted/30 px-3 py-2">
                  <span>{item.title} × {item.quantity}</span>
                  <strong>{formatMoney(Number(item.lineTotal ?? 0))}</strong>
                </div>
              ))}
            </div>
          </div>
          <div className="flex justify-between"><span>المشتري</span><strong>{sale.buyerName}</strong></div>
          <div className="flex justify-between"><span>التاريخ</span><strong>{formatTimestamp(sale.soldAt)}</strong></div>
          <div className="flex justify-between border-t pt-3"><span>الإجمالي</span><strong>{formatMoney(Number(sale.totalPrice))}</strong></div>
          {Number(sale.refundedAmount ?? 0) > 0 && (
            <div className="flex justify-between text-destructive" data-testid="receipt-refunded"><span>المسترجع</span><strong>-{formatMoney(Number(sale.refundedAmount))}</strong></div>
          )}
          <div className="flex justify-between"><span>المدفوع</span><strong>{formatMoney(Number(sale.paidAmount))}</strong></div>
          <div className="flex justify-between"><span>المتبقي</span><strong>{formatMoney(Number(sale.dueAmount))}</strong></div>
        </div>
        <section className="border-t pt-4">
          <h2 className="mb-3 font-semibold">سجل الدفعات</h2>
          <PaymentHistoryList payments={sale.payments} />
        </section>
        <footer className="mt-6 border-t pt-4 text-center text-xs text-muted-foreground">شكرًا لتعاملك معنا</footer>
      </article>
      {/* VISUAL-BATCH3-A3: destructive action out of the share/print row —
          one accidental tap there used to open the delete dialog. */}
      <div className="print:hidden mt-6 flex justify-start">
        <Button variant="outline" className="text-destructive" onClick={() => setConfirmDelete(true)}>حذف البيع</Button>
      </div>
    </main>
  );
}
