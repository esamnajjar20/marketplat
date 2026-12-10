'use client';

/**
 * Edit my ad page — canonical implementation, Protected Client Component.
 *
 * AUDIT-FIX (protected — file organization): this used to be one of two
 * independent implementations of the same page, alongside
 * /ads/[id]/edit. That route is now a redirect here; this is the single
 * canonical "edit my ad" page, grouped with the rest of the my-ads/* tree.
 *
 * FIX BUILD-02: EditAdForm only accepts `{ ad: Ad }`, not `adId` — it
 * has no data-fetching of its own, so this page fetches via useAd(id)
 * and passes the resolved ad down.
 *
 * FIX UX-14: ownership check before rendering — a user could otherwise
 * open this page for anyone's ad by guessing/pasting the URL, fill out
 * the whole edit form, and only find out on save (via the backend's
 * real 403 in ads.service.ts's updateAd) that they never had
 * permission. Not a security gap (the backend already enforces this
 * correctly), but a confusing dead end.
 *
 * AUDIT-FIX (protected #7): shares useOwnershipGuard with the other
 * three edit pages instead of hand-rolling the same redirect effect.
 *
 * REORG-03: moved from /my-ads/[id]/page.tsx to /my-ads/[id]/edit/page.tsx.
 * This page was always an edit form, never a details view, but its old
 * path (/my-ads/[id]) read like the latter — the opposite of every
 * other "my X" edit route in the app (/my-services/[id]/edit,
 * /my-store/products/[id]/edit). Pure rename for consistency with that
 * established pattern; ROUTES.adEdit's return value changed to match
 * (still `(id: string) => string`, so no call site needed updating) and
 * middleware.ts's protected-route matcher needed the new path. No
 * visible link changes — every in-app consumer already goes through
 * ROUTES.adEdit(id) rather than a hardcoded path.
 */
import { use }      from 'react';
import dynamic from 'next/dynamic';
import { notFound } from 'next/navigation';
import { Spinner } from '@/components/ui/spinner';
import { EditPageHeader } from '@/components/shared/EditPageHeader';
import { QueryRetryCard } from '@/components/shared/feedback/QueryRetryCard';
import { LoadingSpinner } from '@/components/shared/feedback/LoadingSpinner';
import { useAd }          from '@/hooks/queries/useAds';
import { useMyStore }        from '@/hooks/queries/useStores';
import { useStoreMembers }   from '@/hooks/queries/useStoreMembers';
import { useAuthStore, selectUser, selectIsAdmin } from '@/store/auth.store';
import { useOwnershipGuard } from '@/hooks/useOwnershipGuard';
import { ROUTES } from '@/lib/constants';

const EditAdForm = dynamic(
  () => import('@/components/ads/EditAdForm').then((module) => module.EditAdForm),
  { loading: () => <div className="flex justify-center py-12"><LoadingSpinner /></div> },
);

interface EditAdPageProps {
  params: Promise<{ id: string }>;
}

export default function EditAdPage({ params }: EditAdPageProps) {
  const { id } = use(params);
  const { data: ad, isLoading, isError, error, refetch } = useAd(id);
  const user    = useAuthStore(selectUser);
  const isAdmin = useAuthStore(selectIsAdmin);

  // TRACK-AD-STORE (phase 2): mirrors ads.service.ts's canManageAd —
  // see my-ads/[id]/page.tsx's identical comment for the full rationale.
  const isCreator = !!ad && !!user && ad.userId === user.id;
  const { data: myStore } = useMyStore();
  const isStoreOwner = !!ad?.store && myStore?.id === ad.store.id;
  const needsMembershipCheck = !!ad?.store && !isCreator && !isAdmin && !isStoreOwner;
  const { data: members } = useStoreMembers(needsMembershipCheck ? ad!.store!.id : undefined);
  const myMembership = members?.items.find((m) => m.userId === user?.id && m.status === 'ACTIVE');
  const canManageAsTeamMember =
    !!myMembership && (myMembership.role === 'MANAGER' || myMembership.role === 'EDITOR');

  const isOwner = isCreator || isAdmin || isStoreOwner || canManageAsTeamMember;
  const isRedirecting = useOwnershipGuard({ isLoading, item: ad, isOwner, redirectTo: ROUTES.myAds });

  if (isLoading) return <div className="flex justify-center py-20"><LoadingSpinner /></div>;
  // Only a confirmed 404 means the ad is gone; a timeout or 5xx must not tell
  // the owner their ad does not exist (the public ad page applies the same rule).
  if (isError && !ad) {
    const status = (error as { response?: { status?: number } } | null)?.response?.status;
    if (status !== 404) {
      return (
        <div className="container mx-auto max-w-5xl px-4 py-6">
          <QueryRetryCard
            title="تعذّر تحميل الإعلان"
            description="تحقق من اتصالك ثم أعد المحاولة."
            onRetry={() => void refetch()}
          />
        </div>
      );
    }
  }
  if (isError || !ad) return notFound();
  if (isRedirecting) return <div role="status" aria-live="polite" className="flex min-h-[45vh] flex-col items-center justify-center gap-3 p-6 text-center"><Spinner size="lg" /><p className="text-sm text-muted-foreground">جارٍ نقلك إلى الصفحة المناسبة…</p></div>;

  return (
    // FIX DESKTOP-WIDTH-02: max-w-2xl → max-w-5xl, matching
    // ads/create/page.tsx, now that AdForm's edit mode also renders
    // CreateFormLayout's form+preview split at lg+.
    <div className="container mx-auto px-4 py-6 max-w-5xl">
      <EditPageHeader backTo={ROUTES.myAds} backLabel="الإعلانات" title="تعديل الإعلان" />
      <EditAdForm ad={ad} />
    </div>
  );
}
