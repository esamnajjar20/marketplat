import { useMemo, useState } from 'react';
import { View } from 'react-native';
import { pushOnce } from '@/lib/navigation';
import { fetchPublicCategories } from '@/features/categories/categories.api';
import { fetchProductCategories } from '@/features/commerce/commerce.api';
import { fetchServiceCategoryOptions } from '@/features/services/services.api';
import {
  EmptyState,
  ErrorState,
  FilterTabs,
  LoadingState,
  Notice,
  PageShell,
  PrimaryButton,
  SectionHeader,
} from '@/components/ui';
import { useAsyncResource } from '@/hooks/useAsyncResource';
import { spacing } from '@/theme/tokens';
import { CategoryGrid, CategoryNameSearch } from '@/components/categories/CategoryDirectoryUI';
import {
  buildDirectory,
  categoryTargets,
  hasCategoryQuery,
  selectCategories,
  unavailableCategories,
  type CategoryDomain,
  type CategoryScope,
} from '@/components/categories/category-directory';

const SECTIONS = {
  ads: { label: 'الإعلانات', subtitle: 'تصفّح الأقسام والتصنيفات الفرعية.' },
  products: { label: 'المنتجات', subtitle: 'اكتشف المنتجات المعروضة في المتاجر.' },
  services: { label: 'الخدمات', subtitle: 'اعثر على الخدمات حسب التخصص.' },
} satisfies Record<CategoryDomain, { label: string; subtitle: string }>;

const FILTERS: { key: CategoryScope; label: string }[] = [
  { key: 'all', label: 'الكل' },
  { key: 'ads', label: 'الإعلانات' },
  { key: 'products', label: 'المنتجات' },
  { key: 'services', label: 'الخدمات' },
];

function browse(domain: CategoryDomain, categoryId?: string) {
  if (domain === 'ads') {
    if (categoryId) pushOnce({ pathname: '/categories/[id]', params: { id: categoryId } });
    else pushOnce('/ads');
    return;
  }
  const pathname = domain === 'products' ? '/products' : '/services';
  if (categoryId) pushOnce({ pathname, params: { categoryId } });
  else pushOnce(pathname);
}

export default function CategoriesScreen() {
  const [scope, setScope] = useState<CategoryScope>('all');
  const [query, setQuery] = useState('');
  const { data, loading, error, reload } = useAsyncResource(
    async () => {
      const [ads, products, services] = await Promise.allSettled([
        fetchPublicCategories(),
        fetchProductCategories(),
        fetchServiceCategoryOptions(),
      ]);
      const unavailable: CategoryDomain[] = [];
      if (ads.status === 'rejected') unavailable.push('ads');
      if (products.status === 'rejected') unavailable.push('products');
      if (services.status === 'rejected') unavailable.push('services');
      if (unavailable.length === 3) throw new Error('تحقق من الاتصال ثم حاول مرة أخرى.');
      return {
        directory: buildDirectory(
          ads.status === 'fulfilled' ? ads.value : [],
          products.status === 'fulfilled' ? products.value : [],
          services.status === 'fulfilled' ? services.value : [],
        ),
        unavailable,
      };
    },
    { key: 'public-market-category-catalog-v2', tag: 'public-category-catalog' },
  );

  const results = useMemo(
    () =>
      data
        ? categoryTargets(scope)
            .map((domain) => ({
              domain,
              items: selectCategories(data.directory[domain], query),
            }))
            .filter(({ items }) => items.length > 0)
        : [],
    [data, scope, query],
  );
  const searching = hasCategoryQuery(query);
  const scopedUnavailable = unavailableCategories(scope, data?.unavailable ?? []);
  const retry = () => {
    if (!loading) void reload();
  };

  return (
    <PageShell title="تصنيفات السوق">
      {!data ? (
        error ? (
          <ErrorState title="تعذر تحميل التصنيفات" description={error} onAction={retry} />
        ) : (
          <LoadingState message="جارٍ تحميل تصنيفات السوق…" />
        )
      ) : (
        <>
          <View style={{ gap: spacing.sm }}>
            <SectionHeader title="تصفّح حسب التصنيف" />
            <CategoryNameSearch value={query} onChange={setQuery} />
            <FilterTabs options={FILTERS} value={scope} onChange={setScope} scrollable />
          </View>
          {scopedUnavailable.length || error ? (
            <View style={{ gap: spacing.sm }}>
              <Notice tone="warning">
                {error
                  ? 'تعذر تحديث التصنيفات. المعروض هو آخر ما تم تحميله.'
                  : `تعذر تحميل تصنيفات ${scopedUnavailable.map((domain) => SECTIONS[domain].label).join(' و')}.`}
              </Notice>
              <PrimaryButton
                variant="secondary"
                label="إعادة المحاولة"
                onPress={retry}
                busy={loading}
              />
            </View>
          ) : null}
          {results.length === 0 && scopedUnavailable.length === 0 && !error ? (
            searching ? (
              <EmptyState
                icon="search"
                title="لا توجد تصنيفات مطابقة"
                description="جرّب اسمًا آخر أو غيّر القسم."
                actionLabel="مسح البحث"
                onAction={() => setQuery('')}
              />
            ) : (
              <EmptyState
                icon="tag"
                title="لا توجد تصنيفات نشطة"
                description={
                  scope === 'all'
                    ? 'ستظهر التصنيفات هنا عند توفرها.'
                    : 'اختر قسمًا آخر للاطّلاع على التصنيفات المتاحة.'
                }
              />
            )
          ) : null}
          {results.map(({ domain, items }) => (
            <View key={domain} style={{ gap: spacing.md }}>
              <SectionHeader
                title={SECTIONS[domain].label}
                subtitle={searching ? undefined : SECTIONS[domain].subtitle}
              />
              <CategoryGrid items={items} onOpen={(id) => browse(domain, id)} />
              {!searching ? (
                <PrimaryButton
                  label={`عرض كل ${SECTIONS[domain].label}`}
                  variant="secondary"
                  onPress={() => browse(domain)}
                />
              ) : null}
            </View>
          ))}
        </>
      )}
    </PageShell>
  );
}
