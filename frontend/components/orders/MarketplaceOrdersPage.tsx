'use client';

import { useEffect, useState } from 'react';
import IntentPrefetchLink from '@/components/navigation/IntentPrefetchLink';
import { Button } from '@/components/shared/ui/Button';
import { EmptyState } from '@/components/shared/feedback/EmptyState';
import { FilterChipGroup } from '@/components/shared/filters/FilterChipGroup';
import { useMarketplaceOrders } from '@/hooks/queries/useMarketplaceOrders';
import { formatDateTimeMedium, formatMoney } from '@/lib/formatters';
import { DOMAIN_STATUS_LABELS } from '@marketplat/contracts/labels';
import type { MarketplaceOrderStatus } from '@/api/marketplaceOrders.api';
import { ORDER_STATUS_VARIANT } from '@/lib/orderStatus';
import { ClipboardList, RefreshCw, ShoppingBag, Store } from 'lucide-react';
import { Badge } from '@/components/shared/ui/Badge';

const statusLabels: Record<MarketplaceOrderStatus, string> = DOMAIN_STATUS_LABELS.order;

// Badge colors come from lib/orderStatus.ts (ORDER_STATUS_VARIANT).
const money = (value: number | string, currency: string) => formatMoney(value, currency);

export function MarketplaceOrdersPage() {
  const [kind, setKind] = useState<'buyer' | 'seller'>('buyer');
  const [page, setPage] = useState(1);
  const { data, isLoading, isError, isFetching, refetch } = useMarketplaceOrders(kind, page);
  const items = data?.items ?? [];
  // VISUAL-BATCH2-06: a hung request used to leave the skeletons up for the
  // whole network budget (up to 60s) with only a toast as feedback. After
  // 15s of first-load waiting, show an inline slow-connection state with a
  // manual retry under the skeletons.
  const [slowLoad, setSlowLoad] = useState(false);
  useEffect(() => {
    if (!isLoading) {
      setSlowLoad(false);
      return;
    }
    const t = setTimeout(() => setSlowLoad(true), 15_000);
    return () => clearTimeout(t);
  }, [isLoading]);

  return (
    <div className="space-y-5">
      {/* VISUAL-BATCH2-06: the duplicate in-page header card is gone —
          AccountPageShell already renders this title/description, and the
          card's stacked layout is what made the refresh button full-width
          on mobile. Refresh now sits beside the filter chips at auto width. */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <FilterChipGroup
          label="نوع الطلبات"
          value={kind}
          options={[
            { value: 'buyer', label: 'طلباتي كمشتري', icon: <ShoppingBag className="h-4 w-4" /> },
            { value: 'seller', label: 'طلبات متجري', icon: <Store className="h-4 w-4" /> },
          ]}
          onChange={(next) => { setKind(next as 'buyer' | 'seller'); setPage(1); }}
          className="flex-wrap"
        />
        <Button variant="outline" size="sm" className="shrink-0" onClick={() => void refetch()} loading={isFetching} loadingPhase="refreshing"><RefreshCw className="ms-2 h-4 w-4" />تحديث</Button>
      </div>

      {isLoading ? (
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{Array.from({ length: 6 }).map((_, i) => <div key={i} className="h-36 loading-pulse rounded-2xl border bg-muted/40" />)}</div>
          {slowLoad ? (
            <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-warning/30 bg-warning/10 px-4 py-3 text-sm">
              <span>الاتصال أبطأ من المعتاد، ما زلنا نحاول تحميل الطلبات…</span>
              <Button variant="outline" size="sm" className="shrink-0" disabled={isFetching} onClick={() => void refetch()}>إعادة المحاولة</Button>
            </div>
          ) : null}
        </div>
      )
        : isError ? <EmptyState tone="warning" icon={<RefreshCw />} title="تعذر تحميل الطلبات" description="تحقق من الاتصال ثم أعد المحاولة." action={<Button variant="outline" onClick={() => void refetch()}>إعادة المحاولة</Button>} />
          : items.length ? <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{items.map((order) => <IntentPrefetchLink key={order.id} href={`/orders/${encodeURIComponent(order.id)}`} prefetch={false} className="block rounded-2xl border bg-card p-4 shadow-sm transition hover:border-primary/50 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <div className="flex items-start justify-between gap-2"><div className="min-w-0"><p className="truncate font-bold">{kind === 'seller' ? order.buyer?.name ?? 'مشتري' : order.store?.name ?? 'المتجر'}</p><p className="mt-1 text-xs text-muted-foreground">طلب #{order.id.slice(-8)}</p></div><Badge variant={ORDER_STATUS_VARIANT[order.status] ?? 'secondary'} className="shrink-0 text-xs font-semibold">{statusLabels[order.status]}</Badge></div>
            <div className="mt-4 flex items-end justify-between gap-3"><div><p className="text-xs text-muted-foreground">{order.items.length} منتجات · {formatDateTimeMedium(order.createdAt)}</p><p className="mt-1 text-lg font-extrabold tabular-nums">{money(order.total, order.currency)}</p></div><span className="text-sm font-semibold text-primary">التفاصيل ←</span></div>
          </IntentPrefetchLink>)}</div>
            : <EmptyState icon={<ClipboardList />} title={kind === 'seller' ? 'لا توجد طلبات واردة' : 'لم تسجل طلبات شراء بعد'} description={kind === 'seller' ? 'ستظهر طلبات العملاء لمتجرك هنا.' : 'ستظهر طلبات المنتجات التي تشتريها من المتاجر هنا.'} />}

      {data && data.meta.totalPages > 1 ? <div className="flex items-center justify-center gap-3"><Button variant="outline" disabled={page <= 1} onClick={() => setPage((n) => n - 1)}>السابق</Button><span className="text-sm text-muted-foreground">صفحة {page} من {data.meta.totalPages}</span><Button variant="outline" disabled={page >= data.meta.totalPages} onClick={() => setPage((n) => n + 1)}>التالي</Button></div> : null}
    </div>
  );
}
