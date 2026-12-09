'use client';

import IntentPrefetchLink from '@/components/navigation/IntentPrefetchLink';
import { useSearchParams } from 'next/navigation';
import { Heart } from 'lucide-react';
import { StoreCard } from './StoreCard';
import { Pagination } from '@/components/shared/ui/Pagination';
import { EmptyState } from '@/components/shared/feedback/EmptyState';
import { Button } from '@/components/shared/ui/Button';
import { useMyFollowedStores } from '@/hooks/queries/useStores';
import { ROUTES } from '@/lib/constants';
import { StoreCardSkeleton } from '@/components/shared/skeletons/StoreCardSkeleton';

export function FollowedStoresList() {
  const sp = useSearchParams();
  // SW-FIX-PAGE-NAN: clamp URL page param to positive integer.
  const rawPage = Number(sp.get('page') ?? 1);
  const page = Number.isInteger(rawPage) && rawPage > 0 ? rawPage : 1;

  const { data, isLoading, isError, refetch } = useMyFollowedStores({ page, limit: 12 });

  const items = data?.items ?? [];
  const totalPages = data?.meta?.totalPages ?? 1;

  if (isLoading) {
    return (
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4" role="status" aria-label="جارٍ التحميل">
        {Array.from({ length: 4 }, (_, i) => (
          <StoreCardSkeleton key={i} />
        ))}
      </div>
    );
  }

  if (isError) {
    return (
      <div className="flex flex-col items-center gap-3 py-12 text-center">
        <p className="text-destructive">حدث خطأ أثناء تحميل المتاجر المتابَعة</p>
        <button type="button" onClick={() => refetch()} className="text-sm text-primary hover:underline">
          إعادة المحاولة
        </button>
      </div>
    );
  }

  if (items.length === 0 && page > 1 && page > totalPages) {
    // صفحة خارج النطاق (مثل رابط قديم بعد إلغاء متابعات): لا تعرض حالة
    // «لا تتابع أي متجر» المضلّلة، بل أعد المستخدم إلى الصفحة الأولى.
    return (
      <EmptyState
        icon={<Heart className="h-10 w-10" />}
        title="هذه الصفحة غير موجودة"
        description="تجاوزتَ آخر صفحة في قائمة المتاجر المتابَعة"
        action={<IntentPrefetchLink href={ROUTES.myFollowedStores} prefetch={false}><Button variant="outline">العودة إلى الصفحة الأولى</Button></IntentPrefetchLink>}
      />
    );
  }

  if (items.length === 0) {
    // FIX P2-09-B (audit item #9): every sibling empty state on this
    // page family ("nothing saved/followed yet") points somewhere —
    // FavoritesList/SavedSearchesList both send the user to browse
    // (ROUTES.home / ROUTES.search). This one had no action at all
    // despite ROUTES.stores existing and being the obvious next step.
    return (
      <EmptyState
        icon={<Heart className="h-10 w-10" />}
        title="لا تتابع أي متجر بعد"
        description="تابع متاجرك المفضلة لتصلك آخر منتجاتها"
        action={<IntentPrefetchLink href={ROUTES.stores} prefetch={false}><Button variant="outline">تصفح المتاجر</Button></IntentPrefetchLink>}
      />
    );
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4">
        {items.map((follow) => (
          <StoreCard key={follow.id} store={follow.store} coverSizes="(max-width: 640px) 50vw, (max-width: 1024px) 33vw, 300px" />
        ))}
      </div>

      {totalPages > 1 && (
        <Pagination
          totalPages={totalPages}
          currentPage={page}
          baseUrl={ROUTES.myFollowedStores}
          searchParams={Object.fromEntries(sp.entries())}
        />
      )}
    </div>
  );
}
