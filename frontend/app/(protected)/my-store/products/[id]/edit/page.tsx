'use client';

import { use } from 'react';
import dynamic from 'next/dynamic';
import { notFound } from 'next/navigation';
import { Spinner } from '@/components/ui/spinner';
import { Button } from '@/components/ui/button';
import { EditPageHeader } from '@/components/shared/EditPageHeader';
import { LoadingSpinner } from '@/components/shared/feedback/LoadingSpinner';
import { useOwnerProduct } from '@/hooks/queries/useProducts';
import { parseApiError } from '@/lib/errorParser';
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
  const { data: product, isLoading, isError, error, refetch } = useOwnerProduct(id);
  const status = isError ? parseApiError(error).statusCode : undefined;
  const isRedirecting = useOwnershipGuard({
    isLoading,
    item: status === 403 ? true : product,
    isOwner: status !== 403,
    redirectTo: ROUTES.myStoreProducts,
  });

  if (isLoading) return <div className="flex justify-center py-20"><LoadingSpinner /></div>;
  if (isRedirecting) return <div role="status" aria-live="polite" className="flex min-h-[45vh] flex-col items-center justify-center gap-3 p-6 text-center"><Spinner size="lg" /><p className="text-sm text-muted-foreground">جارٍ نقلك إلى الصفحة المناسبة…</p></div>;
  if (status === 404) return notFound();
  if (isError || !product) {
    return (
      <div role="alert" className="flex min-h-[45vh] flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="text-sm text-muted-foreground">تعذر تحميل المنتج. تحقق من الاتصال وحاول مرة أخرى.</p>
        <Button type="button" onClick={() => { void refetch(); }}>إعادة المحاولة</Button>
      </div>
    );
  }

  return (
    // FIX DESKTOP-WIDTH-02: max-w-2xl → max-w-5xl, matching
    // products/new/page.tsx, now that ProductForm's edit mode also
    // renders CreateFormLayout's form+preview split at lg+.
    <div className="container mx-auto px-4 py-6 max-w-5xl">
      <EditPageHeader backTo={ROUTES.myStoreProducts} backLabel="المنتجات" title="تعديل المنتج" />
      <ProductForm key={product.id} mode="edit" product={product} />
    </div>
  );
}
