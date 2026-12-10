'use client';

/**
 * Main dashboard metrics — ads + messages only.
 * Store/service KPIs live on their analytics pages; actionable items on SellerTodayTasks + hubs.
 */

import IntentPrefetchLink from '@/components/navigation/IntentPrefetchLink';
import {
  Eye,
  Heart,
  ShoppingBag,
  TrendingUp,
  AlertTriangle,
  MessageSquare,
  Store,
  Wrench,
  WifiOff,
} from 'lucide-react';
import { useMyAdStats } from '@/hooks/queries/useAds';
import { useUnreadConversationCount } from '@/hooks/queries/useConversations';
import { useMyStore } from '@/hooks/queries/useStores';
import { useMyServiceProvider } from '@/hooks/queries/useServiceProviders';
import { LoadingSpinner } from '@/components/shared/feedback/LoadingSpinner';
import { Button } from '@/components/shared/ui/Button';
import { formatNumber } from '@/lib/formatters';
import { ROUTES } from '@/lib/constants';
import type { ParsedError } from '@/lib/errorParser';
import { cn } from '@/lib/utils';
import { isDeviceOffline } from '@/lib/offlineError';

type StatItem = {
  label: string;
  // number for real counts; '—' when the source failed and a number
  // would be a lie. See the conversations item below.
  value: number | string;
  icon: React.ComponentType<{ className?: string }>;
  color: string;
  href?: string;
  highlight?: boolean;
};

export function DashboardStats() {
  // SW-DASHBOARD-STATS-switched from useMyConversations +
  // items.filter(unreadCount > 0) to useUnreadConversationCount(). Two
  // reasons:
  //
  // 1. Correctness — the previous count only inspected the first 20
  //    conversations returned by the list query. A user with more than
  //    20 threads whose unread ones were on later pages saw 0 unread
  //    even though the server had newer activity. The dedicated
  //    endpoint returns the true platform-side count.
  //
  // 2. Error handling — the previous list-based version had no isError
  //    check, so a failed fetch rendered "محادثات غير مقروءة: 0",
  //    which reads as "you're all caught up" while the network was
  //    down. That is worse than showing an error, because it's
  //    plausibly misleading rather than obviously broken. Now the
  //    count is error-aware and renders '—' on failure.
  const { data: stats, isLoading, isError, error, refetch } = useMyAdStats();
  const { data: unreadCount, isLoading: convLoading, isError: convError } =
    useUnreadConversationCount();
  const { data: myStore, isSuccess: storeOk } = useMyStore();
  const { data: myProvider, isSuccess: providerOk } = useMyServiceProvider();

  if (isLoading || convLoading) {
    return (
      <div className="flex justify-center py-8">
        <LoadingSpinner />
      </div>
    );
  }

  // distinguish offline (statusCode 0 / navigator
  // reports offline) from a real server error. Previously any failure
  // showed "حدث خطأ أثناء تحميل الإحصائيات" — confusing when the user
  // is simply offline on a Gaza voucher card and hasn't warmed stats yet.
  if (isError) {
    const isOffline =
      (error as unknown as ParsedError | null)?.statusCode === 0 ||
      isDeviceOffline();

    if (isOffline) {
      return (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-border bg-card py-8 text-center shadow-xs">
          <WifiOff className="h-8 w-8 text-muted-foreground" aria-hidden />
          <p className="text-sm text-muted-foreground">
            أنت غير متصل — ستُحدَّث الإحصائيات عند عودة الاتصال
          </p>
        </div>
      );
    }

    return (
      <div className="flex flex-col items-center gap-3 rounded-xl border border-border bg-card py-8 text-center shadow-xs">
        <AlertTriangle className="h-8 w-8 text-muted-foreground" />
        <p className="text-destructive">حدث خطأ أثناء تحميل الإحصائيات</p>
        {/* FIX POLISH-NATIVE-BUTTON-01 pattern: shared Button primitive
            (focus ring + disabled semantics) instead of a bare text button. */}
        <Button variant="outline" size="sm" onClick={() => refetch()}>
          إعادة المحاولة
        </Button>
      </div>
    );
  }

  // (unread count now comes straight from the server — see the hook
  // change above; no local filtering to do here).

  const adItems: StatItem[] = [
    {
      label: 'الإعلانات النشطة',
      value: stats?.activeAds ?? 0,
      icon: ShoppingBag,
      color: 'text-primary',
      href: ROUTES.myAds,
    },
    {
      label: 'إعلانات تم بيعها',
      value: stats?.soldAds ?? 0,
      icon: TrendingUp,
      color: 'text-success',
      href: ROUTES.myAds,
    },
    {
      label: 'إجمالي المشاهدات',
      value: stats?.totalViews ?? 0,
      icon: Eye,
      color: 'text-accent',
      href: ROUTES.myAds,
    },
    {
      label: 'المفضلة',
      value: stats?.favoritesCount ?? 0,
      icon: Heart,
      color: 'text-destructive',
      href: ROUTES.favorites,
    },
    {
      label: 'محادثات غير مقروءة',
      // On fetch failure show '—' rather than 0 — see this component's
      // own doc comment above for why. The item is still clickable
      // (the messages page will retry), but the number is honest.
      value: convError ? '—' : (unreadCount ?? 0),
      icon: MessageSquare,
      color: 'text-primary',
      href: ROUTES.messages,
      highlight: !convError && (unreadCount ?? 0) > 0,
    },
  ];

  return (
    <div className="space-y-4">
      <section aria-label="إحصائيات الإعلانات والرسائل" className="space-y-2">
        <h2 className="text-sm font-semibold text-muted-foreground">ملخص سريع</h2>
        <div className="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-3">
          {adItems.map(({ label, value, icon: Icon, color, href, highlight }) => {
            const inner = (
              <>
                <Icon className={cn('h-5 w-5', color)} />
                <p className="text-xl font-semibold tabular-nums sm:text-2xl">
                  {/* SW-DASHBOARD-STATS-FIXES-01: '—' for a failed source
                      passes through as-is; only real numbers go through
                      formatNumber. Avoids showing "NaN" or throwing. */}
                  {typeof value === 'number' ? formatNumber(value) : value}
                </p>
                <p className="text-xs leading-5 text-muted-foreground sm:text-sm">{label}</p>
              </>
            );
            const className = cn(
              'group rounded-[var(--radius-card)] border border-border bg-card p-4 space-y-2 shadow-xs transition-[border-color,box-shadow,transform] duration-normal',
              highlight && 'border-primary/35 bg-primary-soft',
              href && 'hover:-translate-y-0.5 hover:border-primary/25 hover:shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40',
            );
            return href ? (
              <IntentPrefetchLink key={label} href={href} className={className} prefetch={false}>
                {inner}
              </IntentPrefetchLink>
            ) : (
              <div key={label} className={className}>
                {inner}
              </div>
            );
          })}
        </div>
      </section>

      {(storeOk && myStore) || (providerOk && myProvider) ? (
        <section
          aria-label="اختصارات التشغيل"
          className="flex flex-wrap gap-2 text-sm"
        >
          {storeOk && myStore && (
            <IntentPrefetchLink
              href={ROUTES.myStore}
              className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1.5 text-sm shadow-xs transition-colors hover:bg-muted/50" prefetch={false}
            >
              <Store className="h-3.5 w-3.5" />
              لوحة المتجر
            </IntentPrefetchLink>
          )}
          {storeOk && myStore && (
            <IntentPrefetchLink
              href={ROUTES.myStoreAnalytics}
              className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1.5 text-sm text-muted-foreground shadow-xs transition-colors hover:bg-muted/50" prefetch={false}
            >
              إحصائيات المتجر
            </IntentPrefetchLink>
          )}
          {providerOk && myProvider && (
            <IntentPrefetchLink
              href={ROUTES.myServices}
              className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1.5 text-sm shadow-xs transition-colors hover:bg-muted/50" prefetch={false}
            >
              <Wrench className="h-3.5 w-3.5" />
              لوحة الخدمات
            </IntentPrefetchLink>
          )}
          {providerOk && myProvider && (
            <IntentPrefetchLink
              href={ROUTES.myServiceProviderAnalytics}
              className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1.5 text-sm text-muted-foreground shadow-xs transition-colors hover:bg-muted/50" prefetch={false}
            >
              إحصائيات الخدمات
            </IntentPrefetchLink>
          )}
        </section>
      ) : null}
    </div>
  );
}
