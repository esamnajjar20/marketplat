import { StyleSheet, View } from 'react-native';
import { useAppTheme } from '@/theme/ThemeProvider';
import { AppIcon } from '@/components/Icons';
import { AppText as Text } from '@/components/ui/AppText';
import { EmptyState, ErrorState, PageShell, SectionCard, SkeletonList } from '@/components/ui';
import { pushOnce } from '@/lib/navigation';
import { fetchProductCategories, type ProductCategory } from '@/features/commerce/commerce.api';
import { spacing } from '@/theme/tokens';
import { useAsyncResource } from '@/hooks/useAsyncResource';

const EMPTY_CATEGORIES: ProductCategory[] = [];

export default function ProductCategoriesScreen() {
  const { colors } = useAppTheme();
  const resource = useAsyncResource<ProductCategory[]>(() => fetchProductCategories(), {
    tag: 'product-categories',
    mapError: (e) => (e instanceof Error && e.message ? e.message : 'تعذر تحميل تصنيفات المنتجات.'),
  });
  const { loading, reload: load } = resource;
  const items = resource.data ?? EMPTY_CATEGORIES;
  const error = resource.error ?? '';

  return (
    <PageShell title="تصنيفات المنتجات">
      <Text tone="muted" size={14}>اختر تصنيفًا لعرض المنتجات المرتبطة به.</Text>
      <SectionCard accessibilityLabel="عرض جميع المنتجات" onPress={() => pushOnce('/products')}>
        <View style={styles.row}>
          <Text tone="brand" strong style={styles.rowText}>جميع المنتجات</Text>
          <AppIcon name="forward" size={18} color={colors.brand} />
        </View>
      </SectionCard>
      {loading ? <SkeletonList count={4} /> : error ? (
        <ErrorState title="تعذر تحميل التصنيفات" description={error} onAction={() => void load()} />
      ) : items.length === 0 ? (
        <EmptyState title="لا توجد تصنيفات نشطة حاليًا" />
      ) : (
        <View style={styles.list}>
          {items.map((category) => (
            <SectionCard
              key={category.id}
              accessibilityLabel={`عرض منتجات تصنيف ${category.nameAr || category.name}`}
              onPress={() => pushOnce({ pathname: '/products', params: { categoryId: category.id } })}
            >
              <View style={styles.row}>
                <View style={styles.rowText}>
                  <Text tone="ink" strong size={17}>{category.nameAr || category.name}</Text>
                  <Text tone="muted" size={12}>{category.nameAr && category.name !== category.nameAr ? category.name : 'تصفح منتجات هذا التصنيف'}</Text>
                </View>
                <AppIcon name="forward" size={18} color={colors.muted} />
              </View>
            </SectionCard>
          ))}
        </View>
      )}
    </PageShell>
  );
}

const styles = StyleSheet.create({
  list: { gap: spacing.md },
  row: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  rowText: { flex: 1, minWidth: 0, gap: spacing.xs },
});
