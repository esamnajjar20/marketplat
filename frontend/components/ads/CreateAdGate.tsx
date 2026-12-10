'use client';

import dynamic from 'next/dynamic';
import IntentPrefetchLink from '@/components/navigation/IntentPrefetchLink';
import { AlertTriangle, Store } from 'lucide-react';
import { EmptyState } from '@/components/shared/feedback/EmptyState';
import { LoadingSpinner } from '@/components/shared/feedback/LoadingSpinner';
import { Button } from '@/components/shared/ui/Button';
import { useMySellerProfile } from '@/hooks/queries/useSellers';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import { ROUTES } from '@/lib/constants';
import type { ParsedError } from '@/lib/errorParser';

const CreateAdForm = dynamic(
  () => import('@/components/ads/CreateAdForm').then((module) => module.CreateAdForm),
  { loading: () => <div className="flex justify-center py-12"><LoadingSpinner /></div> },
);

/**
 * Gates ad creation behind having a SellerProfile — checked client-side
 * before the (heavier, multi-field, image-upload) CreateAdForm ever
 * mounts, rather than letting the user fill the whole form and only
 * then hit the backend's BadRequestError from
 * ensureSellerProfileForAdCreation (ads.service.ts's createAd).
 *
 * Only sellers may publish ads — this is intentional product behavior,
 * not a bug. Keep this gate and the backend's
 * ensureSellerProfileForAdCreation call in sync: removing one without
 * the other reopens the exact mismatch this component's history has
 * already hit once (frontend blocking everyone vs. backend allowing
 * everyone).
 *
 * FIX OFFLINE-GATE-404-01: mirrors the same fix on the shared
 * RequireProfileGate (store/service-provider gates) — this one is
 * inlined rather than using that component, but had the identical bug:
 * `isError || !profile` treated a network/offline failure the same as
 * "no seller profile yet", wrongly sending an existing seller who's
 * offline with no warm cache to "create a seller profile" instead of a
 * "can't verify right now" message. Only a confirmed 404 means no
 * profile exists.
 */
export function CreateAdGate() {
  const { data: profile, isLoading, isError, error, refetch } = useMySellerProfile();
  const isOnline = useOnlineStatus();

  if (isLoading) {
    return (
      <div className="flex justify-center py-12">
        <LoadingSpinner />
      </div>
    );
  }

  const statusCode = (error as ParsedError | null)?.statusCode;

  // OFFLINE-GATE-PASSTHROUGH-01: the user reached /ads/create
  // intentionally, and the overwhelmingly common case on a weak link
  // is a real seller whose sellerProfileSelf cache is cold (cleared
  // session, first open after re-login). Blocking them with 'تعذّر
  // التحقق' is worse than letting the (extremely rare) non-seller
  // reach the form and get a clean server 400 on submit. Fall through
  // to the form when we are provably offline and have no cached
  // profile to check against.
  if (isError && !isOnline && statusCode !== 404) {
    return <CreateAdForm />;
  }

  if (isError && statusCode !== 404) {
    return (
      <div className="flex flex-col items-center gap-3 py-8 text-center text-muted-foreground">
        <AlertTriangle className="h-8 w-8" />
        <p>تعذّر التحقق من ملف البائع. تحقق من اتصالك بالإنترنت وحاول مرة أخرى.</p>
        {/* CREATE-GATE-TOUCH-01: was a bare text button — a ~20px-tall
            tap target inconsistent with the rest of the app (FIX
            BTN-TOUCH-01 established 44px controls). Same action, now on
            the shared Button. */}
        <Button variant="outline" onClick={() => refetch()}>
          إعادة المحاولة
        </Button>
      </div>
    );
  }

  if (isError || !profile) {
    return (
      <EmptyState
        icon={<Store className="h-8 w-8" />}
        title="أنشئ ملف البائع أولاً"
        description="تحتاج إلى إنشاء ملف بائع قبل أن تتمكن من نشر إعلانات على المنصة"
        action={
          // FIX P0-1: carry the user's original intent (publish an ad)
          // through the seller-profile detour via ?from=, mirroring the
          // existing ?from= pattern used by middleware.ts/LoginForm. Read
          // by BecomeSellerCard to redirect back here after profile
          // creation succeeds, instead of stranding the user on
          // /settings/seller.
          <Button asChild>
            <IntentPrefetchLink href={`${ROUTES.settings.seller}&from=${encodeURIComponent(ROUTES.adCreate)}`} prefetch={false}>
              إنشاء ملف البائع
            </IntentPrefetchLink>
          </Button>
        }
      />
    );
  }

  return <CreateAdForm />;
}
