import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { cache, Suspense } from 'react';
import { buildMetadata } from '@/lib/seo';
import { fetchServerApi } from '@/lib/server/serverApiFetch';
import type { StoreWithSellerAndCounts } from '@/types/store.types';
import { StoreHeader } from '@/components/stores/StoreHeader';
import { StoreDetailClient } from '@/components/stores/StoreDetailClient';
import { StoreStorefront } from '@/components/stores/StoreStorefront';
import { LoadingSpinner } from '@/components/shared/feedback/LoadingSpinner';
import { headers } from 'next/headers';
import { buildStoreJsonLd, safeJsonLd } from '@/lib/structuredData';
import { StoreVisitSnapshot } from '@/components/stores/StoreVisitSnapshot';
import { PublicAccountBlockedState } from '@/components/shared/feedback/PublicAccountBlockedState';

interface Props {
  params: Promise<{ id: string }>;
}

// Server fetch helper (API_WORKER binding), same shape as the old axios result.
// The axios SSR path failed on the deployed Worker: the page title was always
// the generic "متجر" fallback and the page skipped server rendering.
const getCachedStore = cache(async (id: string) => {
  const r = await fetchServerApi<StoreWithSellerAndCounts>(`/stores/${encodeURIComponent(id)}`, { mode: 'no-store', timeoutMs: 5_000 });
  return { data: { data: r.data } };
});

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  try {
    const store = await getCachedStore(id);
    // CLEANUP-STORES-NULL-01: was store.data.data!.name — replace
    // with explicit guard so a malformed payload cannot crash SSR.
    const data = store.data.data;
    const name = data?.name;
    if (!name) return { title: 'متجر' };
    // richer SEO — description + OG image from
    // cover (fallback logo) so WhatsApp/Facebook previews show the
    // store identity instead of the generic platform card.
    const description =
      data.description?.trim().slice(0, 160) ||
      `تصفّح منتجات متجر ${name}${data.city ? ` في ${data.city}` : ''}`;
    const image = data.coverImageUrl || data.logoUrl || undefined;
    return buildMetadata({
      title: `${name} — متجر`,
      description,
      // VISUAL-BATCH3-M: canonical by id — slugs minted from the store name
      // 404 after a rename, and inbound links now use the id.
      path: `/stores/${id}`,
      image,
    });
  } catch (error) {
    const failure = error as { code?: string; response?: { data?: { code?: string } } };
    if (failure.code === 'PUBLIC_ACCOUNT_BLOCKED' || failure.response?.data?.code === 'PUBLIC_ACCOUNT_BLOCKED') {
      return { title: 'الحساب محظور', robots: { index: false, follow: false } };
    }
    return { title: 'متجر' };
  }
}

export default async function StorePage({ params }: Props) {
  const { id } = await params;
  let store: StoreWithSellerAndCounts | null = null;

  try {
    const res = await getCachedStore(id);
    store = res.data.data ?? null;
  } catch (err) {
    // STORE-DETAIL-ERROR-CLASSIFY-01: the old bare `catch { /* 404 */ }`
    // swallowed every failure as "not found". A slow Render cold-start,
    // a DNS blip, or a 5xx all rendered the "المتجر غير موجود" empty
    // state, telling a user that an existing store was deleted. Only a
    // confirmed 404 (backend said so) is a genuine miss; anything else
    // propagates so app/(public)/error.tsx can show a retry UI.
    const failure = err as { statusCode?: number; code?: string; response?: { status?: number; data?: { code?: string } } };
    if (failure.code === 'PUBLIC_ACCOUNT_BLOCKED' || failure.response?.data?.code === 'PUBLIC_ACCOUNT_BLOCKED') {
      return <PublicAccountBlockedState />;
    }
    const statusCode = failure.statusCode ?? failure.response?.status;
    // FIX SSR-FALLBACK-03: instead of throwing (opaque React #441 crash), let
    // the browser fetch the store through the same-origin proxy.
    if (statusCode !== 404) return <StoreDetailClient id={id} />;
  }

  // Confirmed 404 only (other failures returned the client fallback above):
  // notFound() renders the (public) group 404 and emits noindex, instead of a
  // 200 "soft 404" that search engines keep indexed.
  if (!store) notFound();

  const nonce = (await headers()).get('x-nonce') ?? undefined;
  return (
    // widen from max-w-3xl → max-w-5xl so the
    // product grid and tabs breathe on tablet/desktop without losing
    // the centered mobile-first feel.
    <div className="container mx-auto w-full max-w-7xl space-y-6 px-3 py-5 sm:space-y-8 sm:px-5 sm:py-7 lg:py-9">
      {/* SW-SEO-JSONLD-STORE-01: LocalBusiness/Store schema. Phone and
          address are present on StoreDetails, so Google can surface a
          store card with contact info and location. */}
      <script
        type="application/ld+json"
        nonce={nonce}
        dangerouslySetInnerHTML={{
          __html: safeJsonLd(
            buildStoreJsonLd({
              id: store.id,
              name: store.name,
              slug: store.slug,
              description: store.description,
              logoUrl: store.logoUrl,
              coverImageUrl: store.coverImageUrl,
              phone: store.phone,
              city: store.city,
              address: store.address,
              latitude: store.latitude,
              longitude: store.longitude,
            }),
          ),
        }}
      />
      <StoreVisitSnapshot lookupKey={id} store={store} />
      <StoreHeader store={store} />

      <Suspense fallback={<div className="flex justify-center py-8"><LoadingSpinner /></div>}>
        <StoreStorefront
          storeId={store.id}
          storeName={store.name}
          ownerUserId={store.sellerProfile?.userId ?? ''}
          store={store}
        />
      </Suspense>
    </div>
  );
}
