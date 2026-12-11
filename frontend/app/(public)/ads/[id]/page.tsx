import type { Metadata }    from 'next';
import { Suspense } from 'react';
import { notFound }         from 'next/navigation';
import { HydrationBoundary, dehydrate } from '@tanstack/react-query';
import { AdDetailSection }  from '@/components/ads/AdDetailSection';
import { PublishedSuccessBanner } from '@/components/ads/PublishedSuccessBanner';
import { getQueryClient }   from '@/lib/queryClient';
import { queryKeys }        from '@/lib/queryKeys';
import { prefetchAdDetail as prefetchAd } from '@/lib/prefetch';
import { buildAdMetadata }  from '@/lib/seo';
import { headers }          from 'next/headers';
import type { PublicSellerSummary } from '@/types/seller.types';
import type { Ad, AdListItem }          from '@/types/ad.types';
import { buildAdJsonLd, safeJsonLd } from '@/lib/structuredData';
import { fetchServerApi, ServerApiHttpError } from '@/lib/server/serverApiFetch';

interface Props { params: Promise<{ id: string }> }

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  const qc = getQueryClient();
  try {
    await prefetchAd(qc, id);
    const ad = qc.getQueryData<{ title: string; description: string; images: string[]; price: string | null; city: string }>(queryKeys.ads.detail(id));
    if (!ad) return { title: 'الإعلان غير موجود', robots: { index: false, follow: false } };
    return buildAdMetadata({ id, ...ad });
  } catch { return { title: 'الإعلان' }; }
}

export default async function AdDetailPage({ params }: Props) {
  const { id } = await params;
  const qc = getQueryClient();
  // Related ads only need the route ID, not the detail payload.
  void qc.prefetchQuery({
    queryKey: queryKeys.ads.related(id),
    queryFn: () => fetchServerApi<AdListItem[]>(`/ads/${encodeURIComponent(id)}/related`, { mode: 'no-store', timeoutMs: 2_500 }).then((r) => r.data ?? []),
    retry: false,
  });
  // prefetchQuery never throws: it stores the failure on the query instead.
  // Reading the query state is the only way to see a confirmed 404 here;
  // before this the catch below was dead code and a deleted ad rendered the
  // normal page shell instead of the not-found page.
  await prefetchAd(qc, id).catch(() => undefined);
  const prefetchError = qc.getQueryState(queryKeys.ads.detail(id))?.error;
  const statusCode =
    prefetchError instanceof ServerApiHttpError
      ? prefetchError.statusCode
      : (prefetchError as { statusCode?: number; response?: { status?: number } } | null | undefined)?.statusCode ??
        (prefetchError as { response?: { status?: number } } | null | undefined)?.response?.status;
  // Only a confirmed 404 means the ad is gone. A transient network/5xx failure
  // must not tell users an ad is deleted; the client detail section can restore
  // persisted query data or show an explicit offline fallback instead.
  if (statusCode === 404) notFound();

  // SW-SEO-JSONLD-AD-01: read the same Ad object that generateMetadata
  // already fetched — prefetchAd populates the cache and getQueryData
  // resolves it synchronously, so this adds no extra network call.
  // The Ad is typed as the full interface; missing optional fields
  // (sellerProfile, category, images) are handled by the builder.
  const ad = qc.getQueryData<Ad>(queryKeys.ads.detail(id));
  const sellerId = ad?.store?.id ? null : ad?.sellerProfileId;
  if (sellerId) void qc.prefetchQuery({
    queryKey: queryKeys.sellers.summary(sellerId),
    queryFn: () => fetchServerApi<PublicSellerSummary>(`/sellers/${encodeURIComponent(sellerId)}?includeAds=false`, { mode: 'no-store', timeoutMs: 2_500 }).then((r) => r.data),
    retry: false,
  });
  // Keep the first screen independent of slower secondary or failed reads.
  // Pending queries stream through the boundary; clients retain their fallback.
  const state = dehydrate(qc, {
    shouldDehydrateQuery: (query) => query.state.status === 'success' || query.state.status === 'pending',
  });
  const nonce = (await headers()).get('x-nonce') ?? undefined;

  return (
    <div className="container mx-auto max-w-7xl px-4 py-6">
      {/* Product + Offer schema so Google can surface the price,
          availability, and (when available) the aggregate rating in
          search results. Only emitted when an Ad is actually in
          cache — a 404 or fetch failure above calls notFound() and
          never reaches this render. Same CSP nonce as every other
          inline script in the app. */}
      {ad && (
        <script
          type="application/ld+json"
          nonce={nonce}
          dangerouslySetInnerHTML={{ __html: safeJsonLd(buildAdJsonLd(ad)) }}
        />
      )}
      <HydrationBoundary state={state}>
        <Suspense fallback={null}><PublishedSuccessBanner /></Suspense>
        <AdDetailSection id={id} />
      </HydrationBoundary>
    </div>
  );
}
