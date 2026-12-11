'use client';

import { HydrationSafeRelativeTime } from '@/components/shared/HydrationSafeRelativeTime';
import IntentPrefetchLink from '@/components/navigation/IntentPrefetchLink';
import { MapPin, Wallet, Clock } from 'lucide-react';
import { ROUTES } from '@/lib/constants';
import {
  REQUEST_STATUS_LABEL,
  REQUEST_STATUS_VARIANT,
  REQUEST_TYPE_LABEL,
  formatRequestBudget,
  formatOffersCount,
  isRequestExpiringSoon,
} from '@/lib/requestStatus';
import type { RequestListItem } from '@/types/request.types';
import { Badge } from '@/components/shared/ui/Badge';
import { cn } from '@/lib/utils';
import type { CardContext } from '@/components/shared/cards/cardParts';
import { useNowAfterMount } from '@/components/shared/cards/useNowAfterMount';
import { CARD_PRESS, CARD_FOCUS, CARD_SHELL_SOFT, CARD_BADGE_SUCCESS, CARD_BADGE_WARNING } from '@/components/shared/cards/cardTokens';

type Props = {
  request: RequestListItem;
  context?: CardContext;
  showStatus?: boolean;
  /** The viewer owns this request: the CTA manages it instead of offering on it. */
  ownRequest?: boolean;
  className?: string;
};

/**
 * بطاقة طلب — تصميم سوق الطلبات (قائمة أفقية + قدّم عرضك).
 */
export function RequestCard({ request: r, context = 'public', showStatus = false, ownRequest = false, className }: Props) {
  const budget = formatRequestBudget(r.budgetMin, r.budgetMax);
  const offers = r._count?.offers;
  const hydrationNow = useNowAfterMount(true);
  const expiringSoon =
    hydrationNow !== null && isRequestExpiringSoon(r.expiresAt, undefined, hydrationNow);
  const showCity = context !== 'owner';
  const showTime = context !== 'related';
  const detailHref = ROUTES.request(r.id);

  return (
    <article className={cn('w-full min-w-0', className)}>
      <div
        className={cn(
          cn(CARD_SHELL_SOFT, 'p-2.5 sm:p-3.5'),
          expiringSoon && 'border-warning/40',
        )}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {showStatus ? (
              <Badge size="xs" variant={REQUEST_STATUS_VARIANT[r.status]}>
                {REQUEST_STATUS_LABEL[r.status]}
              </Badge>
            ) : null}
            <span className={cn(CARD_BADGE_SUCCESS, 'h-6 px-2.5 text-2xs-tight')}>
              {REQUEST_TYPE_LABEL[r.type]}
            </span>
            {expiringSoon ? (
              <span className={cn(CARD_BADGE_WARNING, 'h-6 gap-1 px-2.5 text-2xs-tight')}>
                <Clock className="h-3 w-3" aria-hidden />
                ينتهي قريبًا
              </span>
            ) : null}
          </div>
        </div>

        <IntentPrefetchLink
          href={detailHref}
          prefetch={false}
          className={cn('mt-2 block focus-visible:outline-none', CARD_FOCUS)}
        >
          <h2
            title={r.title}
            className="line-clamp-2 text-sm font-extrabold leading-snug tracking-tight text-foreground"
          >
            {/* VISUAL-BATCH3-C2: bidi-isolate user text — a Latin run inside an
                Arabic title used to drag surrounding punctuation around. */}
            <bdi>{r.title}</bdi>
          </h2>
          {r.description ? (
            <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
              <bdi>{r.description}</bdi>
            </p>
          ) : null}
        </IntentPrefetchLink>

        <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1 font-extrabold tabular-nums text-foreground">
            <Wallet className="h-3.5 w-3.5 text-success" aria-hidden />
            {budget ?? 'ميزانية مفتوحة'}
          </span>
          {showCity && r.city ? (
            <span className="inline-flex min-w-0 items-center gap-1 truncate">
              <MapPin className="h-3.5 w-3.5 shrink-0" aria-hidden />
              <bdi>{r.city}</bdi>
            </span>
          ) : null}
          {showTime && r.createdAt ? (
            <span className="inline-flex items-center gap-1 whitespace-nowrap tabular-nums">
              <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden />
              <HydrationSafeRelativeTime date={r.createdAt} />
            </span>
          ) : null}
        </div>

        {/* VISUAL-BATCH7-06: group the CTA next to the offers count instead
            of justify-between — on wide cards the button sat at the far end
            of a nearly full-width row, disconnected from the content. */}
        <div className="mt-3 flex items-center gap-3">
          <span className="text-xs text-muted-foreground">
            {typeof offers === 'number' ? formatOffersCount(offers) : '0 عروض'}
          </span>
          <IntentPrefetchLink
            href={detailHref}
            prefetch={false}
            className={cn(
              'inline-flex h-11 sm:h-9 shrink-0 items-center justify-center rounded-full bg-[var(--color-primary)] px-4 text-xs font-bold text-primary-foreground transition-opacity hover:opacity-95',
              CARD_FOCUS,
              CARD_PRESS,
            )}
          >
            {ownRequest ? 'عرض الطلب' : 'قدّم عرضك'}
          </IntentPrefetchLink>
        </div>
      </div>
    </article>
  );
}
