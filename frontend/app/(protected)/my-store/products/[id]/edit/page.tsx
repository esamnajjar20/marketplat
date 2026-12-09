'use client';

/**
 * Edit my product page — Protected Client Component.
 * Ownership check: Product has no userId field directly (it belongs
 * to a StoreDetails, which belongs to a SellerProfile, which belongs
 * to a User) — same indirection service listings deal with (see
 * my-services/[id]/edit/page.tsx's comment). Rather than resolve that
 * chain client-side, this checks membership in the caller's own
 * /products/me list, which the backend already scopes to the
 * authenticated store owner.
 *
 * AUDIT-FIX (protected #7): shares useOwnershipGuard with the other
 * three edit pages instead of hand-rolling the same redirect effect.
 */
import { use, useEffect } from 'react';
import dynamic from 'next/dynamic';
import { notFound } from 'next/navigation';
import { Spinner } from '@/components/ui/spinner';
import { Button } from '@/components/ui/button';
import { EditPageHeader } from '@/components/shared/EditPageHeader';
import { LoadingSpinner } from '@/components/shared/feedback/LoadingSpinner';
import { useProduct, useInfiniteMyProducts } from '@/hooks/queries/useProducts';
import { useOwnershipGuard } from '@/hooks/useOwnershipGuard';
import { ROUTES } from '@/lib/constants';

const ProductForm = dynamic(
  () => import('@/components/stores/ProductForm').then((module) => module.ProductForm),
  { loading: () => <div className="flex justify-center py-12"><LoadingSpinner /></div> },
);

interface Props {
  params: Promise<{ id: string }>;
}

export default function EditProductPage({ params }: Props) {
  const { id } = use(params);
  const { data: product, isLoading, isError, error, refetch } = useProduct(id);
  const {
    data: mine,
    isLoading: isLoadingMine,
    isError: isMineError,
    hasNextPage,
    isFetchingNextPage,
    fetchNextPage,
    refetch: refetchMine,
  } = useInfiniteMyProducts({ limit: 100 });

  // Ownership = membership in the caller's own list. Walk every page so a
  // store with more than 100 products is not mistaken for a non-owner.
  const ownEntry = product && mine
    ? mine.pages.flatMap((page) => page.items).find((p) => p.id === product.id)
    : undefined;
  const isOwner = !!ownEntry;
  const mineExhausted = !hasNextPage;
  useEffect(() => {
    if (product && !ownEntry && hasNextPage && !isFetchingNextPage && !isMineError) void fetchNextPage();
  }, [product, ownEntry, hasNextPage, isFetchingNextPage, isMineError, fetchNextPage]);
  const isLoadingOwnership = isLoading || isLoadingMine || (!!product && !ownEntry && !mineExhausted && !isMineError);
  const isRedirecting = useOwnershipGuard({
    isLoading: isLoadingOwnership,
    item: product,
    isOwner,
    redirectTo: ROUTES.myStoreProducts,
  });

  if (isLoadingOwnership) return <div className="flex justify-center py-20"><LoadingSpinner /></div>;
  const status = (error as { response?: { status?: number } } | null)?.response?.status;
  if ((isError && status !== 404) || isMineError) {
    return (
      <div role="alert" className="flex min-h-[45vh] flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="text-sm text-muted-foreground">تعذر تحميل المنتج. تحقق من الاتصال وحاول مرة أخرى.</p>
        <Button type="button" onClick={() => { void refetch(); void refetchMine(); }}>إعادة المحاولة</Button>
      </div>
    );
  }
  if (isError || !product) return notFound();
  if (isRedirecting) return <div role="status" aria-live="polite" className="flex min-h-[45vh] flex-col items-center justify-center gap-3 p-6 text-center"><Spinner size="lg" /><p className="text-sm text-muted-foreground">جارٍ نقلك إلى الصفحة المناسبة…</p></div>;

  return (
    // FIX DESKTOP-WIDTH-02: max-w-2xl → max-w-5xl, matching
    // products/new/page.tsx, now that ProductForm's edit mode also
    // renders CreateFormLayout's form+preview split at lg+.
    <div className="container mx-auto px-4 py-6 max-w-5xl">
      <EditPageHeader backTo={ROUTES.myStoreProducts} backLabel="المنتجات" title="تعديل المنتج" />
      {/* The public product read no longer carries costPrice; take it from the owner's own list entry. */}
      <ProductForm mode="edit" product={{ ...product, costPrice: ownEntry?.costPrice ?? null }} />
    </div>
  );
}
