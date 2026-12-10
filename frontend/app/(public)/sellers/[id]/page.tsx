import IntentPrefetchLink from '@/components/navigation/IntentPrefetchLink';
import { notFound, redirect } from 'next/navigation';
import { UserRound } from 'lucide-react';
import { fetchServerApi, isPublicAccountBlockedError, ServerApiHttpError } from '@/lib/server/serverApiFetch';
import { EmptyState } from '@/components/shared/feedback/EmptyState';
import { ROUTES } from '@/lib/constants';
import { PublicAccountBlockedState } from '@/components/shared/feedback/PublicAccountBlockedState';

interface Props {
  params: Promise<{ id: string }>;
}

/**
 * Legacy seller-profile URL. SellerProfile IDs are not user IDs, so this
 * route resolves the canonical user ID before redirecting to /profile/[id].
 * Only a confirmed 404 is treated as not-found; transient API failures get a
 * recoverable page instead of redirecting to a guaranteed-wrong profile ID.
 */
export default async function LegacySellerProfileRedirectPage({ params }: Props) {
  const { id } = await params;
  if (!id?.trim()) notFound();

  let targetUserId: string | null = null;
  let statusCode: number | undefined;
  let accountBlocked = false;
  try {
    // Server fetch helper (API_WORKER binding). The browser axios client
    // (sellersApi.getSummaryById) cannot reach the API worker from SSR, so every
    // legacy seller URL ended on the "could not open profile" state.
    const res = await fetchServerApi<{ userId?: string | null }>(
      `/sellers/${encodeURIComponent(id)}?includeAds=false`,
      { mode: 'no-store', timeoutMs: 5_000 },
    );
    targetUserId = res.data?.userId?.trim() || null;
  } catch (error) {
    accountBlocked = isPublicAccountBlockedError(error);
    if (error instanceof ServerApiHttpError) statusCode = error.statusCode;
  }

  if (accountBlocked) return <PublicAccountBlockedState />;
  if (statusCode === 404) notFound();
  if (targetUserId) redirect(ROUTES.userProfile(targetUserId));

  return (
    <div className="container mx-auto max-w-3xl px-4 py-8">
      <EmptyState
        icon={<UserRound className="h-10 w-10" />}
        title="تعذر فتح الملف الشخصي للبائع"
        description="لم نتمكن من تحديد حساب المستخدم المرتبط بهذا الرابط. يمكنك العودة إلى قائمة البائعين والمحاولة من جديد."
        tone="warning"
        role="alert"
        titleAs="h1"
        action={<IntentPrefetchLink href={ROUTES.sellersRanking} className="inline-flex min-h-11 items-center text-sm font-semibold text-primary hover:underline" prefetch={false}>العودة إلى البائعين</IntentPrefetchLink>}
      />
    </div>
  );
}
