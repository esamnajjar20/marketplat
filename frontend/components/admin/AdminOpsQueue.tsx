'use client';

// Design-aligned: matches the "طابور العمل" cards from the admin design HTML.
// Number + icon on top row, label, hint, and outlined "عرض" button.

import IntentPrefetchLink from '@/components/navigation/IntentPrefetchLink';
import { Flag, Store, UserCheck, ShieldAlert } from 'lucide-react';
import { useAdminOpsQueue } from '@/hooks/queries/useAdmin';
import { LoadingSpinner } from '@/components/shared/feedback/LoadingSpinner';
import { adminTabHref } from '@/lib/adminHubTabs';
import { formatNumber } from '@/lib/formatters';
import { ApiError } from '@/components/shared/ApiError';
import { parseApiError } from '@/lib/errorParser';
import { cn } from '@/lib/utils';

type QueueKey = 'openReports' | 'pendingStores' | 'pendingSellers' | 'unreviewedFraud';

const ITEMS: {
  key: QueueKey;
  label: string;
  hint: string;
  href: string;
  icon: typeof Flag;
}[] = [
  {
    key: 'openReports',
    label: 'بلاغات مفتوحة',
    hint: 'بانتظار المراجعة',
    href: adminTabHref('reports', { status: 'PENDING' }),
    icon: Flag,
  },
  {
    key: 'pendingStores',
    label: 'متاجر معلّقة',
    hint: 'بانتظار الموافقة',
    href: adminTabHref('stores', { status: 'PENDING' }),
    icon: Store,
  },
  {
    key: 'pendingSellers',
    label: 'بائعون للتحقق',
    hint: 'طلب توثيق معلّق',
    href: adminTabHref('sellers', { verification: 'PENDING' }),
    icon: UserCheck,
  },
  {
    key: 'unreviewedFraud',
    label: 'إشارات احتيال',
    hint: 'لم تُراجع بعد',
    href: adminTabHref('fraud', { reviewed: 'false' }),
    icon: ShieldAlert,
  },
];

export function AdminOpsQueue() {
  const { data, isLoading, isError, error, refetch } = useAdminOpsQueue();

  if (isLoading) {
    return (
      <div className="flex justify-center rounded-card border border-[var(--color-border)] bg-card py-10">
        <LoadingSpinner />
      </div>
    );
  }

  if (isError || !data) {
    return <ApiError error={parseApiError(error)} onRetry={() => refetch()} variant="inline" />;
  }

  const total = data.total ?? 0;

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-card-title font-extrabold tracking-tight">طابور العمل</h2>
        {total > 0 && (
          <span className="inline-flex h-[22px] items-center rounded-full bg-[var(--color-warning-soft)] px-2 text-2xs-tight font-bold text-[var(--color-warning-text)]">
            {formatNumber(total)} عنصر يحتاج مراجعة
          </span>
        )}
      </div>

      {/* VISUAL-BATCH4-03: compact rows instead of tall stacked cards —
          icon + count + label + action on one line, two columns on sm+. */}
      <div className="grid gap-2 sm:grid-cols-2">
        {ITEMS.map(({ key, label, hint, href, icon: Icon }) => {
          const count = data[key] ?? 0;
          return (
            <div
              key={key}
              className="flex items-center gap-2.5 rounded-card border border-[var(--color-border)] bg-[var(--color-page)] px-3 py-2 shadow-[0_1px_3px_rgba(42,36,29,0.05)]"
            >
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-card text-primary">
                <Icon className="h-4 w-4" strokeWidth={1.8} />
              </span>
              <span className="text-[20px] font-extrabold tabular-nums leading-none">
                {formatNumber(count)}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm-tight font-bold">{label}</span>
                <span className="block truncate text-2xs-tight text-[var(--color-text-muted)]">{hint}</span>
              </span>
              <IntentPrefetchLink
                clientQueryNavigation
                href={href}
                className={cn(
                  'inline-flex h-9 w-fit shrink-0 items-center justify-center rounded-lg border border-[var(--color-primary-border)] bg-card px-3 text-xs font-bold text-[var(--color-primary-strong)]',
                  'hover:bg-primary-soft transition-colors',
                )} prefetch={false}
              >
                عرض
              </IntentPrefetchLink>
            </div>
          );
        })}
      </div>
    </section>
  );
}
