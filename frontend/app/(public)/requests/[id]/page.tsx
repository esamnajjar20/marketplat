'use client';

import dynamic from 'next/dynamic';
import { HydrationSafeRelativeTime } from '@/components/shared/HydrationSafeRelativeTime';

import { useState } from 'react';
import IntentPrefetchLink from '@/components/navigation/IntentPrefetchLink';
import { useParams } from 'next/navigation';
import { ArrowRight, MapPin, CalendarClock, Clock, MessageSquare } from 'lucide-react';
import { useRequestDetail } from '@/hooks/queries/useRequests';
import { useCancelRequest } from '@/hooks/mutations/useRequestMutations';
import { useAuthStore, selectUser, selectIsAuthenticated } from '@/store/auth.store';
import { CACHE_TTL, ROUTES } from '@/lib/constants';
import {
  REQUEST_STATUS_LABEL,
  REQUEST_STATUS_VARIANT,
  REQUEST_TYPE_LABEL,
  REQUEST_TYPE_VARIANT,
  formatRequestBudget,
  formatOffersCount,
  isRequestExpiringSoon,
} from '@/lib/requestStatus';
import { Badge } from '@/components/shared/ui/Badge';
import { Button } from '@/components/shared/ui/Button';
import { SafeImg } from '@/components/shared/ui/SafeImg';
import { EmptyState } from '@/components/shared/feedback/EmptyState';
import { parseApiError } from '@/lib/errorParser';
import { ConfirmDialog } from '@/components/shared/feedback/ConfirmDialog';
import { OfflineStaleDataNotice } from '@/components/shared/feedback/OfflineStaleDataNotice';
import { formatShortDate } from '@/lib/formatters';
import { Skeleton } from '@/components/shared/ui/Skeleton';

const RequestOfferForm = dynamic(
  () =>
    import('@/components/requests/RequestOfferForm').then(
      (module) => module.RequestOfferForm,
    ),
  { loading: () => (
      <div className="space-y-3 rounded-2xl border p-4" aria-hidden="true">
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-10 w-32" />
      </div>
    ) },
);
const RequestOffersList = dynamic(
  () =>
    import('@/components/requests/RequestOffersList').then(
      (module) => module.RequestOffersList,
    ),
  { loading: () => (
      <div className="space-y-3" aria-hidden="true">
        <Skeleton className="h-20 w-full" />
        <Skeleton className="h-20 w-full" />
      </div>
    ) },
);

export default function RequestDetailPage() {
  const params = useParams();
  const [confirmCancel, setConfirmCancel] = useState(false);
  const id = String(params.id ?? '');
  const user = useAuthStore(selectUser);
  const isAuthenticated = useAuthStore(selectIsAuthenticated);
  const { data: request, isLoading, isFetching, isError, error, refetch } = useRequestDetail(id, {
    // A fresh SSR-hydrated public result prevents a guest duplicate GET. Keep
    // the query enabled so a browser fetch remains available when SSR failed
    // or the hydrated entry has gone stale. Authenticated viewers refetch once
    // to receive only their permission-scoped offer subset.
    staleTime: isAuthenticated ? 0 : CACHE_TTL.adDetail,
  });
  const cancel = useCancelRequest();

  if (isLoading) {
    return (
      <div className="mx-auto max-w-3xl space-y-4 px-3 py-4 pb-4 sm:p-4" dir="rtl" aria-busy>
        <Skeleton className="h-4 w-24 rounded" />
        <Skeleton className="h-8 w-2/3 rounded" />
        <Skeleton className="h-24 rounded-xl" />
        <Skeleton className="h-32 rounded-xl" />
      </div>
    );
  }

  const requestErrorStatus = isError ? parseApiError(error).statusCode : undefined;
  if (!request || requestErrorStatus === 404) {
    const statusCode = requestErrorStatus;
    const notFound = statusCode === 404;
    return (
      <div className="mx-auto max-w-3xl px-3 py-4 pb-24 sm:p-4" dir="rtl">
        <EmptyState
          title={notFound ? 'الطلب غير موجود' : 'تعذّر تحميل الطلب'}
          description={notFound ? 'قد يكون محذوفًا أو الرابط غير صحيح.' : 'تحقق من الاتصال ثم أعد المحاولة.'}
          action={
            <div className="flex flex-wrap justify-center gap-2">
              {!notFound && (
                <Button variant="outline" className="min-h-11" onClick={() => window.location.reload()}>
                  إعادة المحاولة
                </Button>
              )}
              <Button asChild variant={notFound ? 'default' : 'ghost'} className="min-h-11">
                <IntentPrefetchLink href={ROUTES.requests} prefetch={false}>العودة لسوق الطلبات</IntentPrefetchLink>
              </Button>
            </div>
          }
        />
      </div>
    );
  }

  const isOwner = Boolean(user?.id && user.id === request.customerId);
  const myOffer = request.offers?.find((o) => o.offererUserId === user?.id);
  const images = request.attachedImages ?? [];
  const budget = formatRequestBudget(request.budgetMin, request.budgetMax);
  const offers = request.offers ?? [];
  const offersCount = request._count?.offers ?? offers.length;
  const hiddenForCompetition =
    !isOwner && request.status === 'OPEN' && offers.length < offersCount;
  const canOffer = isAuthenticated && !isOwner && request.status === 'OPEN' && !isError;
  const loginHref = `${ROUTES.login}?from=${encodeURIComponent(`/requests/${id}`)}`;
  const expiringSoon = isRequestExpiringSoon(request.expiresAt);

  return (
    <div
      className={`mx-auto max-w-3xl space-y-5 px-3 py-4 sm:space-y-6 sm:p-4 sm:pb-10 ${!isOwner && request.status === 'OPEN' && !isError ? 'pb-sticky-contact' : 'pb-4'}`}
      dir="rtl"
    >
      {isError && request && isAuthenticated && (
        <>
          <OfflineStaleDataNotice
            onRetry={() => { if (!isFetching) void refetch(); }}
            isFetching={isFetching}
          />
          <p className="-mt-3 text-xs leading-relaxed text-muted-foreground">
            لم نتمكن من تحديث العروض المرتبطة بحسابك؛ لن نعرض بيانات العروض الخاصة حتى ينجح التحقق.
          </p>
        </>
      )}

      <div>
        <IntentPrefetchLink
          href={ROUTES.requests}
          className="inline-flex min-h-11 items-center gap-1 sm:min-h-10 text-sm text-muted-foreground hover:text-foreground" prefetch={false}
        >
          <ArrowRight className="h-4 w-4" aria-hidden />
          سوق الطلبات
        </IntentPrefetchLink>
      </div>

      <header className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={REQUEST_STATUS_VARIANT[request.status]}>
            {REQUEST_STATUS_LABEL[request.status]}
          </Badge>
          <Badge variant={REQUEST_TYPE_VARIANT[request.type]}>
            {REQUEST_TYPE_LABEL[request.type]}
          </Badge>
          {expiringSoon && request.status === 'OPEN' && (
            <Badge
              variant="outline"
              className="border-warning/50 bg-warning/10 text-warning-strong dark:text-warning"
            >
              <Clock className="me-1 h-3.5 w-3.5" aria-hidden />
              ينتهي قريبًا
            </Badge>
          )}
          {request.city && (
            <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
              <MapPin className="h-3.5 w-3.5" aria-hidden />
              {request.city}
            </span>
          )}
        </div>

        <h1 className="text-xl font-extrabold tracking-tight leading-snug sm:text-2xl">
          {request.title}
        </h1>

        <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
          {request.createdAt && <span>نُشر {<HydrationSafeRelativeTime date={request.createdAt} />}</span>}
          {request.customer?.name && <span>· {request.customer.name}</span>}
          {request.expiresAt && (
            <span className="inline-flex items-center gap-1">
              <CalendarClock className="h-3.5 w-3.5" aria-hidden />
              ينتهي {formatShortDate(request.expiresAt)}
            </span>
          )}
          {request.status === 'OPEN' && (
            <span className="inline-flex items-center gap-1">
              <MessageSquare className="h-3.5 w-3.5" aria-hidden />
              {formatOffersCount(offersCount)}
            </span>
          )}
        </div>
      </header>

      {/* Value summary — soft beige tiles matching design */}
      <div className="grid grid-cols-1 gap-2 min-[420px]:grid-cols-3">
        <div className="rounded-xl bg-[var(--color-surface)] p-2.5 text-center sm:p-3">
          <p className="text-2xs-tight text-[var(--color-text-muted)]">الميزانية</p>
          <p className="mt-0.5 text-card-title font-extrabold tabular-nums text-foreground">
            {budget ?? 'مفتوحة'}
          </p>
        </div>
        <div className="rounded-xl bg-[var(--color-surface)] p-2.5 text-center sm:p-3">
          <p className="text-2xs-tight text-[var(--color-text-muted)]">العروض</p>
          <p className="mt-0.5 text-card-title font-extrabold">{offersCount}</p>
        </div>
        <div className="rounded-xl bg-[var(--color-surface)] p-2.5 text-center sm:p-3">
          <p className="text-2xs-tight text-[var(--color-text-muted)]">المدينة</p>
          <p className="mt-0.5 text-card-title font-extrabold">{request.city ?? '—'}</p>
        </div>
      </div>

      {request.description && (
        <div className="rounded-xl bg-[var(--color-surface)] px-3.5 py-3">
          <p className="whitespace-pre-wrap text-sm-tight leading-[1.9] text-[var(--color-text-primary)]">
            {request.description}
          </p>
        </div>
      )}

      {images.length > 0 && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {images.map((src, i) => (
            <SafeImg
              key={i}
              src={src}
              alt={`صورة مرفقة ${i + 1}`}
              className="aspect-square w-full rounded-lg border object-cover"
            />
          ))}
        </div>
      )}

      {isOwner && request.status === 'OPEN' && (
        <div className="flex flex-wrap gap-2">
          <Button
            variant="destructive"
            className="min-h-11"
            disabled={cancel.isPending}
            onClick={() => setConfirmCancel(true)}
          >
            إلغاء الطلب
          </Button>
          <Button variant="ghost" className="min-h-11" asChild>
            <IntentPrefetchLink href={ROUTES.myOpenRequests} prefetch={false}>طلباتي</IntentPrefetchLink>
          </Button>
        </div>
      )}

      {canOffer && (
        <div id="offer-form" className="scroll-mt-24">
          <RequestOfferForm requestId={id} myOffer={myOffer} />
        </div>
      )}

      {!isAuthenticated && request.status === 'OPEN' && !isOwner && (
        <div className="flex items-center justify-between gap-3 rounded-2xl border border-[var(--color-primary-border)] bg-[var(--color-primary-soft)] p-3.5">
          <span className="text-sm-tight font-bold text-[var(--color-primary-strong)]">سجّل الدخول لتقديم عرض على هذا الطلب</span>
          <Button asChild className="h-9 shrink-0 rounded-xl text-sm font-bold">
            <IntentPrefetchLink href={loginHref} prefetch={false}>تسجيل الدخول</IntentPrefetchLink>
          </Button>
        </div>
      )}

      {!isOwner && request.status !== 'OPEN' && (
        <div className="rounded-xl border border-[var(--color-warning-border)] bg-[var(--color-warning-soft)] px-3.5 py-3 text-sm-tight leading-relaxed text-[var(--color-warning-text)]">
          ⚠ هذا الطلب لم يعد مفتوحًا لاستقبال عروض جديدة.
        </div>
      )}

      {!(isError && isAuthenticated) && (
        <RequestOffersList
          requestId={id}
          offers={offers}
          isOwner={isOwner}
          requestStatus={request.status}
          hiddenForCompetition={hiddenForCompetition}
          totalOffersCount={offersCount}
        />
      )}

      {/* Mobile sticky CTA — matches design mockup */}
      {!isOwner && request.status === 'OPEN' && !isError && (
        <div
          className="sticky-contact-bar fixed inset-x-0 z-40 border-t border-border bg-card/95 px-4 py-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] shadow-[0_-4px_16px_-8px_hsl(var(--shadow-color)/0.12)] backdrop-blur md:hidden"
        >
          <div className="mx-auto flex max-w-3xl items-center gap-2.5">
            <div className="min-w-0 flex-1">
              <div className="text-2xs-tight text-[var(--color-text-muted)]">الميزانية</div>
              <b className="text-card-title font-extrabold text-[var(--color-primary-strong)] tabular-nums">
                {budget ?? 'مفتوحة'}
              </b>
            </div>
            {isAuthenticated ? (
              <Button asChild className="h-11 flex-[1.6] rounded-xl text-sm font-bold">
                <a href="#offer-form">قدّم عرضًا</a>
              </Button>
            ) : (
              <Button asChild className="h-11 flex-[1.6] rounded-xl text-sm font-bold">
                <IntentPrefetchLink href={loginHref} prefetch={false}>سجّل الدخول</IntentPrefetchLink>
              </Button>
            )}
          </div>
        </div>
      )}

      <ConfirmDialog
        open={confirmCancel}
        onOpenChange={setConfirmCancel}
        title="إلغاء هذا الطلب؟"
        description="لن يستقبل عروضًا جديدة."
        confirmLabel="إلغاء الطلب"
        destructive
        isPending={cancel.isPending}
        onConfirm={() => {
          cancel.mutate(id, { onSuccess: () => setConfirmCancel(false) });
        }}
      />
    </div>
  );
}
