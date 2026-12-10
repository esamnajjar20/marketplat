
import { usePullRefresh } from '@/hooks/usePullRefresh';
import { formatMoney } from '@/lib/formatters';
import { getProductPricing } from '@/features/commerce/product-pricing';
import { AppText as Text } from '@/components/ui/AppText';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { View } from 'react-native';
import { BrandRefreshControl } from '@/components/ui/BrandRefreshControl';
import { useLocalSearchParams } from 'expo-router';
import { pushOnce } from '@/lib/navigation';
import { fetchPublicCollectionProducts } from '@/features/commerce/store-management.api';
import type { ProductSummary } from '@/features/commerce/commerce.api';
import { ErrorState, Notice, Badge, PageShell, PrimaryButton, SectionCard } from '@/components/ui';
import { AppIcon } from '@/components/Icons';
import { spacing, radius } from '@/theme/tokens';
import { AppImage } from '@/components/AppImage';
import { AppFlashList } from '@/components/ui/AppFlashList';
import { ListGapMd } from '@/components/ui/ListSeparator';
import { useAsyncResource } from '@/hooks/useAsyncResource';
import { useAppTheme } from '@/theme/ThemeProvider';

const EMPTY_PRODUCTS: ProductSummary[] = [];
const availabilityTone = (availability?: string): 'danger' | 'accent' | 'muted' => (availability === 'OUT_OF_STOCK' ? 'danger' : availability === 'LIMITED' ? 'accent' : 'muted');
const availabilityLabel = (availability?: string) => (availability === 'OUT_OF_STOCK' ? 'غير متوفر' : availability === 'LIMITED' ? 'كمية محدودة' : availability === 'IN_STOCK' ? 'متوفر' : 'حالة التوفر غير محددة');


export default function CollectionProductsScreen() {
  const { colors } = useAppTheme();

  const p = useLocalSearchParams<{ id: string | string[] }>();
  const id = Array.isArray(p.id) ? p.id[0] : p.id;
  const resource = useAsyncResource<ProductSummary[]>(
    () => fetchPublicCollectionProducts(id as string),
    {
      key: id ?? '',
      manual: !id,
      tag: 'collection-products',
      mapError: (e) => (e instanceof Error && e.message ? e.message : 'تعذر تحميل المنتجات.'),
    },
  );
  const { loading, reload } = resource;
  const items = resource.data ?? EMPTY_PRODUCTS;
  const error = resource.error ?? (id ? '' : 'معرّف المجموعة غير صالح.');
  // السحب للتحديث يبقي العناصر الحالية ظاهرة بدل تفريغ القائمة (soft reload).
  const { refreshing: pullRefreshing, onRefresh: onPullRefresh } = usePullRefresh(() => reload({ soft: true }));

  return (
    <PageShell title="منتجات المجموعة" scroll={false}>
      <AppFlashList refreshControl={<BrandRefreshControl refreshing={pullRefreshing} onRefresh={() => void onPullRefresh()} />}
        data={loading && items.length === 0 ? [] : items}
        keyExtractor={(item) => item.id}
        contentContainerStyle={{ paddingBottom: spacing.x4l }}
        ListHeaderComponent={
          <View style={{ gap: spacing.sm, marginBottom: spacing.sm }}>
            {loading ? <Notice tone="muted">جارٍ تحميل المنتجات…</Notice> : null}
            {error && items.length === 0 ? <ErrorState title="تعذر تحميل المنتجات" description={error} onAction={id ? () => void reload() : undefined} /> : null}
            {error && items.length > 0 ? <><Notice>{error}</Notice><PrimaryButton label="إعادة المحاولة" variant="secondary" onPress={() => void reload({ soft: true })} /></> : null}
          </View>
        }
        ListEmptyComponent={
          !loading && !error ? <Notice tone="muted">لا توجد منتجات متاحة في هذه المجموعة.</Notice> : undefined
        }
        renderItem={({ item }) => (
          <Pressable accessibilityRole="button" style={({ pressed }) => ({ opacity: pressed ? 0.88 : 1 })} onPress={() => pushOnce({ pathname: '/products/[id]', params: { id: item.id } })}>
            <SectionCard>
              {item.images?.[0] ? (
                <AppImage variant="list" uri={item.images[0]} style={{ width: '100%', height: 160, borderRadius: radius.control }} resizeMode="cover" />
              ) : (
                <View style={{ width: '100%', height: 160, borderRadius: radius.control, backgroundColor: colors.brandSoft, borderWidth: 1, borderColor: colors.border, alignItems: 'center', justifyContent: 'center' }}><AppIcon name="product" size={36} color={colors.brandOnSoft} /></View>
              )}
              <Text tone="ink" strong size={17}>{item.name}</Text>
              {item.store?.name ? <Text tone="muted" size={13}>{item.store.name}</Text> : null}
              {(() => { const pricing = getProductPricing(item); const rawPrice = pricing.currentPrice ?? item.price; const value = rawPrice == null || (typeof rawPrice === 'string' && rawPrice.trim() === '') ? NaN : Number(rawPrice); return (
                <>
                  <Text tone="brand" strong size={18}>
                    {Number.isFinite(value) ? formatMoney(value) : 'السعر غير متاح'}
                  </Text>
                  {pricing.hasDiscount && pricing.originalPrice != null ? (
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs }}>
                      <Text tone="muted" size={12} style={{ textDecorationLine: 'line-through' }}>{formatMoney(pricing.originalPrice)}</Text>
                      {pricing.discountPercentage != null ? <Badge label={`خصم ${pricing.discountPercentage}%`} tone="brand" /> : null}
                    </View>
                  ) : null}
                </>
              ); })()}
              <View style={{ flexDirection: 'row' }}>
                <Badge label={availabilityLabel(item.availability)} tone={availabilityTone(item.availability)} />
              </View>
            </SectionCard>
          </Pressable>
        )}
        ItemSeparatorComponent={ListGapMd}
      />
    </PageShell>
  );
}
