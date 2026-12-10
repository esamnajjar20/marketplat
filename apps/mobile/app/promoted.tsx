import { useAppTheme } from '@/theme/ThemeProvider';
import { formatMoney } from '@/lib/formatters';
import { AppText as Text } from '@/components/ui/AppText';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { useCallback } from 'react';
import { View } from 'react-native';
import { BrandRefreshControl } from '@/components/ui/BrandRefreshControl';
import { ListEmpty, ListStaleError, PaginatedFooter, PageShell, SectionCard } from '@/components/ui';
import { AppImage } from '@/components/AppImage';
import { AppIcon } from '@/components/Icons';
import { statusTone, statusToneColor } from '@/lib/status-tone';

import { pushOnce } from '@/lib/navigation';
import { fetchProducts, type ProductSummary } from '@/features/commerce/commerce.api';
import { getProductPricing } from '@/features/commerce/product-pricing';
import { fontSizes, spacing, fontWeights, radius } from '@/theme/tokens';
import { usePaginatedList } from '@/hooks/usePaginatedList';
import { AppFlashList } from '@/components/ui/AppFlashList';
import { ListGapMd } from '@/components/ui/ListSeparator';

function price(p: ProductSummary): string {
  const value = getProductPricing(p).currentPrice;
  const amount = Number(value);
  return value != null && value !== '' && Number.isFinite(amount)
    ? formatMoney(amount)
    : 'السعر عند التواصل';
}

export default function PromotedScreen() {
  const { colors } = useAppTheme();

  const fetchPage = useCallback(async (page: number, signal: AbortSignal) => {
    const result = await fetchProducts({
      page,
      limit: 24,
      hasPromotion: true,
      sortBy: 'createdAt',
      sortOrder: 'desc',
      signal,
    });
    return { items: result.items, meta: { page: result.page, totalPages: result.totalPages, total: result.total } };
  }, []);
  const list = usePaginatedList<ProductSummary>({
    key: 'promoted-products',
    pageSize: 24,
    fetchPage,
    getItemKey: (item) => item.id,
    mapError: () => 'تعذر تحميل المنتجات المروّجة. حاول مرة أخرى.',
  });

  return (
    <PageShell title="العروض والمنتجات المروجة" scroll={false}>
      <AppFlashList ItemSeparatorComponent={ListGapMd}
        numColumns={2}
        data={list.items}
        keyExtractor={(item) => item.id}
        contentContainerStyle={{ paddingBottom: spacing.x4l }}
        refreshControl={<BrandRefreshControl refreshing={list.refreshing} onRefresh={() => void list.refresh()} />}
        ListHeaderComponent={
          <View style={{ gap: spacing.md, marginBottom: spacing.sm }}>
            <Text style={{ textAlign: 'right', color: colors.muted, lineHeight: 21 }}>
              منتجات مرتبطة بعروض ترويجية نشطة أو مجدولة حسب بيانات الخادم.
            </Text>
            <ListStaleError list={list} />
          </View>
        }
        ListEmptyComponent={<ListEmpty list={list} loadingMessage="جاري تحميل المنتجات المروجة…" errorTitle="تعذر تحميل المنتجات المروجة" emptyTitle="لا توجد منتجات مروجة حاليًا" />}
        renderItem={({ item }) => {
          const pricing = getProductPricing(item);
          const availabilityColor = statusToneColor(colors, statusTone('productAvailability', item.availability));
          return (
          <Pressable accessibilityRole="button" style={{ flex: 1, paddingHorizontal: spacing.xs }} onPress={() => pushOnce(`/products/${encodeURIComponent(item.id)}`)}>
            <SectionCard style={{ flex: 1 }}>
              <View>
                {item.images?.[0] ? (
                  <AppImage variant="list" uri={item.images[0]} style={{ width: '100%', aspectRatio: 1, borderRadius: radius.button, backgroundColor: colors.border }} resizeMode="cover" />
                ) : (
                  <View style={{ width: '100%', aspectRatio: 1, borderRadius: radius.button, backgroundColor: colors.brandSoft, alignItems: 'center', justifyContent: 'center' }}>
                    <AppIcon name="product" size={26} color={colors.brandOnSoft} />
                  </View>
                )}
                {pricing.discountPercentage != null ? (
                  <View style={{ position: 'absolute', top: spacing.sm, start: spacing.sm, backgroundColor: colors.successSoft, borderRadius: radius.pill, paddingHorizontal: spacing.sm, paddingVertical: 2 }}>
                    <Text style={{ color: colors.successText, fontSize: fontSizes[12], fontWeight: fontWeights.bold }}>خصم {pricing.discountPercentage}%</Text>
                  </View>
                ) : null}
              </View>
              <View style={{ alignItems: 'flex-start', gap: spacing.sm, paddingTop: spacing.sm }}>
                <Text tone="ink" strong size={15} numberOfLines={2}>{item.name}</Text>
                <Text tone="muted" size={12} numberOfLines={1}>{[item.store?.name || 'متجر', item.store?.city].filter(Boolean).join(' · ')}</Text>
                <Text style={{ color: colors.brand, fontWeight: fontWeights.bold }}>{price(item)}</Text>
                {pricing.hasDiscount ? <Text style={{ color: colors.muted, fontSize: fontSizes[12], textDecorationLine: 'line-through' }}>{formatMoney(Number(pricing.originalPrice))}</Text> : null}
                <Text style={{ color: availabilityColor, fontSize: fontSizes[12] }}>{item.availability === 'OUT_OF_STOCK' ? 'غير متوفر' : item.availability === 'LIMITED' ? 'كمية محدودة' : 'عرض ترويجي'}</Text>
              </View>
            </SectionCard>
          </Pressable>
          );
        }}
        ListFooterComponent={<PaginatedFooter list={list} />}
      />
    </PageShell>
  );
}
