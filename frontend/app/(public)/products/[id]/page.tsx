import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ProductDetailSection } from '@/components/stores/ProductDetailSection';
import { fetchServerApi } from '@/lib/server/serverApiFetch';
import type { ProductWithFullStore } from '@/types/product.types';
import { buildMetadata } from '@/lib/seo';
import { ROUTES } from '@/lib/constants';
import { cache } from 'react';
import { headers } from 'next/headers';
import { buildProductJsonLd, safeJsonLd } from '@/lib/structuredData';
import { HydrationBoundary, dehydrate } from '@tanstack/react-query';
import { getQueryClient } from '@/lib/queryClient';
import { queryKeys } from '@/lib/queryKeys';

interface Props {
  params: Promise<{ id: string }>;
}

// SW-SEO-JSONLD-PRODUCT-01: cache() so generateMetadata and the page
// body share one backend call. React's cache() memoises by argument
// within a single render pass — no cross-request leak.
// Uses the server fetch helper (like services/ads) so a 404 surfaces as a
// ServerApiHttpError with .statusCode. The browser axios client did not, so
// unknown ids rendered 200 with index,follow instead of the not-found page.
const getCachedProduct = cache(async (id: string) => {
  const r = await fetchServerApi<ProductWithFullStore>(`/products/${encodeURIComponent(id)}`, { mode: 'no-store' });
  return { data: { data: r.data } };
});

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  try {
    const res = await getCachedProduct(id);
    const product = res.data.data;
    if (!product) return { title: 'المنتج غير موجود', robots: { index: false, follow: false } };
    return buildMetadata({
      title: product.name,
      description: product.description?.slice(0, 160),
      path: ROUTES.productDetail(id),
      image: product.images?.[0],
    });
  } catch {
    return { title: 'منتج' };
  }
}

export default async function ProductDetailPage({ params }: Props) {
  const { id } = await params;
  if (!id) notFound();

  // Fetch the product here so JSON-LD can be emitted server-side. On
  // a 404, buildProductJsonLd is skipped — the detail section itself
  // renders its own error UI, and JSON-LD for a non-existent entity
  // would be worse than none.
  let product: Awaited<ReturnType<typeof getCachedProduct>>['data']['data'] | null = null;
  try {
    const res = await getCachedProduct(id);
    product = res.data.data ?? null;
  } catch (err) {
    const statusCode =
      (err as { statusCode?: number; response?: { status?: number } })?.statusCode ??
      (err as { response?: { status?: number } })?.response?.status;
    // FIX SSR-RESILIENCE-01: a transport/5xx failure used to be re-thrown,
    // which crashed the whole page with the opaque React #441. The
    // ProductDetailSection below fetches the product again client-side and
    // renders its own 404 / retry UI, so SSR failure only costs the JSON-LD.
    // A product is never presented as deleted here: product stays null and
    // the client section decides.
    if (statusCode === 404) notFound();
  }
  const nonce = (await headers()).get('x-nonce') ?? undefined;
  const queryClient = getQueryClient();
  if (product) {
    // Seed the exact query consumed by ProductDetailSection/useProduct.
    // Keep the ProductWithFullStore shape so owner-edit flows retain the
    // established query contract; the offline snapshot layer redacts its copy.
    queryClient.setQueryData(queryKeys.products.detail(id), product);
  }

  return (
    <div className="container mx-auto max-w-7xl px-4 py-6">
      {product && (
        <script
          type="application/ld+json"
          nonce={nonce}
          dangerouslySetInnerHTML={{
            __html: safeJsonLd(
              buildProductJsonLd({
                id: product.id,
                name: product.name,
                description: product.description,
                images: product.images,
                price: product.price,
                discountPrice: product.discountPrice,
                availability: product.availability,
                updatedAt: product.updatedAt,
              }),
            ),
          }}
        />
      )}
      <HydrationBoundary state={dehydrate(queryClient)}>
        <ProductDetailSection id={id} />
      </HydrationBoundary>
    </div>
  );
}
