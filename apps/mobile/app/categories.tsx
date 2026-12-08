import { useMemo } from 'react';
import { Pressable, View } from 'react-native';
import { AppText as Text } from '@/components/ui/AppText';
import { CategoryIcon } from '@/components/CategoryIcon';
import { useAppTheme } from '@/theme/ThemeProvider';
import { pushOnce } from '@/lib/navigation';
import { fetchPublicCategories, type PublicCategory } from '@/features/categories/categories.api';
import { fetchProductCategories, type ProductCategory } from '@/features/commerce/commerce.api';
import { fetchServiceCategoryOptions, type ServiceCategoryOption } from '@/features/services/services.api';
import { EmptyState, ErrorState, LoadingState, Notice, PageShell, SectionHeader } from '@/components/ui';
import { spacing, fontSizes, fontWeights, elevation } from '@/theme/tokens';
import { useAsyncResource } from '@/hooks/useAsyncResource';

type MarketCategoryCatalog = {
  ads: PublicCategory[];
  products: ProductCategory[];
  services: ServiceCategoryOption[];
  unavailable: string[];
};

export default function CategoriesScreen() {
  const { colors } = useAppTheme();
  const resource = useAsyncResource<MarketCategoryCatalog>(async () => {
    const [adsResult, productsResult, servicesResult] = await Promise.allSettled([
      fetchPublicCategories(),
      fetchProductCategories(),
      fetchServiceCategoryOptions(),
    ]);

    const unavailable = [
      adsResult.status === 'rejected' ? 'الإعلانات' : null,
      productsResult.status === 'rejected' ? 'المنتجات' : null,
      servicesResult.status === 'rejected' ? 'الخدمات' : null,
    ].filter((value): value is string => Boolean(value));

    if (unavailable.length === 3) {
      throw new Error('تعذر تحميل تصنيفات السوق. تحقق من الاتصال ثم حاول مرة أخرى.');
    }

    return {
      ads: adsResult.status === 'fulfilled' ? adsResult.value : [],
      products: productsResult.status === 'fulfilled' ? adsafeProducts(productsResult.value) : [],
      services: servicesResult.status === 'fulfilled' ? servicesResult.value : [],
      unavailable,
    };
  }, {
    key: 'public-market-category-catalog-v2',
    tag: 'public-category-catalog',
    mapError: (error) => error instanceof Error && error.message ? error.message : 'تعذر تحميل تصنيفات السوق.',
  });

  const { data, loading, error, reload } = resource;
  const ads = data?.ads ?? [];
  const products = data?.products ?? [];
  const services = data?.services ?? [];
  const hasCategories = ads.length + products.length + services.length > 0;

  const productItems = useMemo(() => products, [products]);
  const serviceItems = useMemo(() => services, [services]);

  return (
    <PageShell title="تصنيفات السوق">
      {loading && !data ? <LoadingState message="جاري تحميل تصنيفات السوق…" /> : null}
      {error && !data ? <ErrorState title="تعذر تحميل التصنيفات" description={error} onAction={() => void reload()} /> : null}
      {data?.unavailable.length ? (
        <Notice tone="warning">تعذر تحميل تصنيفات {data.unavailable.join(' و')}؛ يمكنك تصفح الأقسام المتاحة وإعادة المحاولة لاحقًا.</Notice>
      ) : null}
      {data && !hasCategories ? (
        <EmptyState title="لا توجد تصنيفات نشطة" description="ستظهر تصنيفات الإعلانات والمنتجات والخدمات هنا عند توفرها." />
      ) : null}

      {ads.length ? (
        <View style={{ gap: spacing.md }}>
          <SectionHeader title="تصنيفات الإعلانات" subtitle="تصفح الإعلانات حسب القسم والتصنيف الفرعي." actionLabel="عرض الكل" onAction={() => pushOnce('/ads')} />
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: spacing.md }}>
            {ads.map((category) => (
              <Pressable
                key={`ad-${category.id}`}
                accessibilityRole="button"
                accessibilityLabel={category.nameAr || category.name}
                onPress={() => pushOnce({ pathname: '/categories/[id]', params: { id: category.id } })}
                style={({ pressed }) => [{ width: '31.5%', backgroundColor: colors.surface, borderRadius: 20, paddingVertical: spacing.lg, paddingHorizontal: spacing.xs, alignItems: 'center', gap: spacing.sm, ...elevation.sm }, pressed && { opacity: 0.75 }]}
              >
                <CategoryIcon slug={category.slug} size={60} />
                <Text numberOfLines={2} style={{ color: colors.ink, fontSize: fontSizes[13], fontWeight: fontWeights.semibold, textAlign: 'center' }}>{category.nameAr || category.name}</Text>
              </Pressable>
            ))}
          </View>
        </View>
      ) : null}

      {productItems.length ? (
        <View style={{ gap: spacing.sm, marginTop: spacing.lg }}>
          <SectionHeader title="تصنيفات المنتجات" subtitle="اكتشف المنتجات المعروضة في المتاجر." actionLabel="عرض الكل" onAction={() => pushOnce('/products')} />
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: spacing.md }}>
            {productItems.map((category) => (
              <Pressable
                key={`product-${category.id}`}
                accessibilityRole="button"
                accessibilityLabel={category.nameAr || category.name}
                onPress={() => pushOnce({ pathname: '/products', params: { categoryId: category.id } })}
                style={({ pressed }) => [{ width: '31.5%', backgroundColor: colors.surface, borderRadius: 20, paddingVertical: spacing.lg, paddingHorizontal: spacing.xs, alignItems: 'center', gap: spacing.sm, ...elevation.sm }, pressed && { opacity: 0.75 }]}
              >
                <CategoryIcon slug={category.slug} size={60} />
                <Text numberOfLines={2} style={{ color: colors.ink, fontSize: fontSizes[13], fontWeight: fontWeights.semibold, textAlign: 'center' }}>{category.nameAr || category.name}</Text>
              </Pressable>
            ))}
          </View>
        </View>
      ) : null}

      {serviceItems.length ? (
        <View style={{ gap: spacing.sm, marginTop: spacing.lg }}>
          <SectionHeader title="تصنيفات الخدمات" subtitle="اعثر على الخدمات ومقدميها حسب التخصص." actionLabel="عرض الكل" onAction={() => pushOnce('/services')} />
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: spacing.md }}>
            {serviceItems.map((category) => (
              <Pressable
                key={`service-${category.id}`}
                accessibilityRole="button"
                accessibilityLabel={category.nameAr || category.name}
                onPress={() => pushOnce({ pathname: '/services', params: { categoryId: category.id } })}
                style={({ pressed }) => [{ width: '31.5%', backgroundColor: colors.surface, borderRadius: 20, paddingVertical: spacing.lg, paddingHorizontal: spacing.xs, alignItems: 'center', gap: spacing.sm, ...elevation.sm }, pressed && { opacity: 0.75 }]}
              >
                <CategoryIcon size={60} />
                <Text numberOfLines={2} style={{ color: colors.ink, fontSize: fontSizes[13], fontWeight: fontWeights.semibold, textAlign: 'center' }}>{category.nameAr || category.name}</Text>
              </Pressable>
            ))}
          </View>
        </View>
      ) : null}
    </PageShell>
  );
}

const CATEGORY_GLYPHS: Record<string, string> = { 'books-education': '📚', electronics: '💻', fashion: '👗', furniture: '🛋️', 'kids-toys': '🧸', other: '🏷️', phones: '📱', 'real-estate': '🏠', 'sports-hobbies': '⚽', vehicles: '🚗' };

function adsafeProducts(items: ProductCategory[]): ProductCategory[] {
  return items.filter((item) => item && typeof item.id === 'string' && item.isActive !== false);
}
