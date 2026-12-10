'use client';

import IntentPrefetchLink from '@/components/navigation/IntentPrefetchLink';
import { useCategoryItems } from '@/hooks/queries/useCategoryItems';
import { iconFor, TYPE_LABEL, type SourceType } from '@/lib/categoryItems';
import { Skeleton } from '@/components/shared/ui/Skeleton';
import { ROUTES } from '@/lib/constants';
import { CategoryFollowButton } from '@/components/categories/CategoryFollowButton';

const SECTIONS: Array<{ type: SourceType; title: string; hint: string }> = [
  { type: 'ad', title: 'فئات الإعلانات', hint: 'بيع وشراء واستئجار بين الأفراد' },
  { type: 'product', title: 'فئات المنتجات', hint: 'منتجات المتاجر' },
  { type: 'service', title: 'فئات الخدمات', hint: 'خدمات ومقدمو خدمات' },
];

/**
 * فهرس كل فئات الجذر مجمّعة حسب النوع. الوجهة تختلف حسب النوع لأن فئات
 * المنتجات والخدمات ليس لها صفحات slug: تفتح البحث مفلتراً بالفئة.
 */
export function CategoriesIndex() {
  const { byType, isLoading } = useCategoryItems();
  const total = byType.ad.length + byType.product.length + byType.service.length;

  if (isLoading) {
    return (
      <div className="grid grid-cols-3 gap-3 sm:grid-cols-4 lg:grid-cols-6" aria-busy="true">
        {Array.from({ length: 12 }).map((_, i) => (
          <Skeleton key={i} className="h-24 rounded-2xl" />
        ))}
      </div>
    );
  }

  if (total === 0) {
    return (
      <p className="rounded-2xl border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
        تعذّر تحميل الفئات الآن. حاول مرة أخرى بعد قليل، أو{' '}
        <IntentPrefetchLink href={ROUTES.search} className="font-semibold text-primary underline-offset-2 hover:underline" prefetch={false}>
          ابحث مباشرة
        </IntentPrefetchLink>
        .
      </p>
    );
  }

  return (
    <div className="space-y-8">
      {SECTIONS.filter(({ type }) => byType[type].length > 0).map(({ type, title, hint }) => (
        <section key={type} aria-labelledby={`cat-${type}`} className="space-y-3">
          <div className="space-y-0.5">
            <h2 id={`cat-${type}`} className="text-lg font-bold">
              {title}
            </h2>
            <p className="text-xs text-muted-foreground">{hint}</p>
          </div>
          <ul className="grid grid-cols-3 gap-3 sm:grid-cols-4 lg:grid-cols-6">
            {byType[type].map((item) => {
              const Icon = iconFor(item.slug, item.nameAr, item.type);
              return (
                <li key={item.id}>
                  {/*
                    CATEGORIES-A11Y-01: CategoryFollowButton used to be a
                    <button> nested INSIDE the category <a> — invalid
                    nested-interactive HTML and confusing to assistive
                    tech (two activations on one control). The card
                    styling moved to this wrapper; the link and the
                    follow button are now siblings.
                  */}
                  <div className="flex h-full min-h-[5.5rem] flex-col items-center justify-center gap-1.5 rounded-2xl border border-border bg-card px-2 py-3 sm:gap-2 sm:py-3.5 text-center shadow-xs transition-[border-color,box-shadow] duration-200 hover:border-primary/40">
                    <IntentPrefetchLink
                      href={item.href}
                      aria-label={`${item.nameAr} — ${TYPE_LABEL[item.type]}`}
                      className="flex flex-col items-center gap-1.5 rounded-lg active:scale-[0.98] transition-transform duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:gap-2" prefetch={false}
                    >
                      <span className="flex h-11 w-11 items-center justify-center rounded-full bg-primary/10 text-primary">
                        <Icon className="h-5 w-5" aria-hidden />
                      </span>
                      <span className="line-clamp-2 text-xs font-medium leading-tight">{item.nameAr}</span>
                    </IntentPrefetchLink>
                    <CategoryFollowButton name={item.nameAr} categoryId={item.id} categoryType={item.type === 'ad' ? 'AD' : item.type === 'product' ? 'PRODUCT' : 'SERVICE'} />
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
