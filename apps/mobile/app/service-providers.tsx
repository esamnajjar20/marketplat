import { useAppTheme } from '@/theme/ThemeProvider';
import { AppText as Text } from '@/components/ui/AppText';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { memo, useCallback, useState } from 'react';
import { View } from 'react-native';
import { BrandRefreshControl } from '@/components/ui/BrandRefreshControl';
import { Spinner, Field, Notice, Badge, EmptyState, PageShell, PrimaryButton, SectionCard, SkeletonList } from '@/components/ui';
import { AppIcon } from '@/components/Icons';
import { AppImage } from '@/components/AppImage';

import { pushOnce } from '@/lib/navigation';
import { fetchServiceProviders, type ProviderSummary } from '@/features/services/providers.api';
import { radius, spacing } from '@/theme/tokens';
import { ListGapMd } from '@/components/ui/ListSeparator';
import { usePaginatedList } from '@/hooks/usePaginatedList';
import { toPaginatedResponse } from '@/lib/pagination';
import { RatingStars } from '@/components/ui/RatingStars';
import { AppFlashList } from '@/components/ui/AppFlashList';
import { providerCountLabel } from '@/lib/result-count';

const providerKey = (item: ProviderSummary) => item.id;
const AVAILABILITY_LABELS: Record<string, string> = { AVAILABLE: 'متاح', BUSY: 'مشغول', UNAVAILABLE: 'غير متاح' };
const availabilityTone = (status?: string): 'success' | 'accent' | 'muted' => (status === 'AVAILABLE' ? 'success' : status === 'BUSY' ? 'accent' : 'muted');

/** صف مقدم خدمة — memo حتى لا يُعاد رسمه عند تغيّر حالة الشاشة (تحميل/خطأ/فلتر). */
const ProviderRow = memo(function ProviderRow({ provider: p }: { provider: ProviderSummary }) {
  const { colors } = useAppTheme();
  const name = p.businessName || p.sellerProfile?.displayName || 'مقدم خدمة';
  const onPress = useCallback(() => pushOnce({ pathname: '/service-providers/[id]', params: { id: p.id } }), [p.id]);
  return (
    <Pressable accessibilityRole="button" onPress={onPress}>
            <SectionCard>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
                {p.logoUrl ? <AppImage uri={p.logoUrl} variant="list" style={{ width: 56, height: 56, borderRadius: radius.md, backgroundColor: colors.border }} fallback={<View style={{ width: 56, height: 56, borderRadius: radius.md, backgroundColor: colors.brandSoft, alignItems: 'center', justifyContent: 'center' }}><AppIcon name="service" size={26} color={colors.brandOnSoft} /></View>} /> : <View style={{ width: 56, height: 56, borderRadius: radius.md, backgroundColor: colors.brandSoft, alignItems: 'center', justifyContent: 'center' }}><AppIcon name="service" size={26} color={colors.brandOnSoft} /></View>}
                <View style={{ flex: 1, minWidth: 0, gap: spacing.xs }}>
                  <Text tone="ink" strong size={17}>
                    {name}
                  </Text>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs }}>
                    {p.sellerProfile?.verified ? <Badge label="موثّق" tone="success" /> : undefined}
                    {p.availabilityStatus ? <Badge label={AVAILABILITY_LABELS[p.availabilityStatus] ?? p.availabilityStatus} tone={availabilityTone(p.availabilityStatus)} /> : undefined}
                    {typeof p._count?.serviceListings === 'number' ? <Badge label={`${p._count.serviceListings} خدمة`} tone="muted" /> : undefined}
                  </View>
                </View>
              </View>
              {p.description ? <Text tone="muted" style={{ lineHeight: 21 }} numberOfLines={3}>{p.description}</Text> : null}
              <RatingStars score={p.sellerProfile?.averageRating} count={p.sellerProfile?.totalRatings} />
              <Text tone="muted" size={13}>
                مناطق الخدمة: {p.serviceAreaCities?.join('، ') || 'غير محددة'}
              </Text>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs }}><Text tone="brand" strong>عرض الملف والخدمات</Text><AppIcon name="forward" size={15} color={colors.brand} /></View>
            </SectionCard>
          </Pressable>
  );
});

export default function ServiceProvidersScreen() {
  const { colors } = useAppTheme();

  const [city, setCity] = useState('');
  const [appliedCity, setAppliedCity] = useState('');
  const list = usePaginatedList<ProviderSummary>({
    key: `service-providers:${appliedCity}`,
    pageSize: 30,
    fetchPage: async (page) => toPaginatedResponse(await fetchServiceProviders({ city: appliedCity, page, limit: 30 })),
    getItemKey: (item) => item.id,
    mapError: (e) => (e instanceof Error && e.message ? e.message : 'تعذر تحميل مقدمي الخدمات.'),
  });
  const { items, loading, refreshing, loadingMore, error, loadMoreError, hasNextPage, refresh, retry, loadMore } = list;
  const onRefresh = useCallback(() => { void refresh(); }, [refresh]);
  const onRetry = useCallback(() => { void retry(); }, [retry]);
  const onLoadMore = useCallback(() => { void loadMore(); }, [loadMore]);
  const renderItem = useCallback(({ item }: { item: ProviderSummary }) => <ProviderRow provider={item} />, []);

  return (
    <PageShell title="مقدمو الخدمات" scroll={false}>
      <AppFlashList
        keyboardShouldPersistTaps="handled"
        data={items}
        keyExtractor={providerKey}
        refreshControl={<BrandRefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
        contentContainerStyle={{ paddingBottom: spacing.x4l }}
        ListHeaderComponent={
          <View style={{ gap: spacing.md, marginBottom: spacing.sm }}>
            <Field label="تصفية حسب المدينة" value={city} onChangeText={setCity} placeholder="اسم المدينة" />
            <PrimaryButton label="تطبيق الفلتر" onPress={() => setAppliedCity(city.trim())} />
            {loading && items.length > 0 ? <Spinner color={colors.brand} /> : null}
            {error && items.length === 0 ? (
              <>
                <Notice>{error}</Notice>
                <PrimaryButton label="إعادة المحاولة" variant="secondary" onPress={onRetry} />
              </>
            ) : null}
            {!loading && items.length > 0 ? (
              <Text tone="muted">{providerCountLabel(items.length)}</Text>
            ) : null}
          </View>
        }
        ListEmptyComponent={
          loading ? <SkeletonList count={4} /> : !error ? <EmptyState icon="service" title={appliedCity ? 'لا يوجد مقدمو خدمة مطابقون' : 'لا يوجد مقدمو خدمات بعد'} description={appliedCity ? 'جرّب اسم مدينة آخر أو امسح الفلتر.' : undefined} /> : undefined
        }
        renderItem={renderItem}
        ItemSeparatorComponent={ListGapMd}
        ListFooterComponent={
          <View style={{ gap: spacing.sm }}>
            {(loadMoreError || (error && items.length > 0)) ? <Notice>{loadMoreError ?? error}</Notice> : null}
            {hasNextPage ? (
              <PrimaryButton
                label="تحميل المزيد"
                busyPhase="loadingMore"
                variant="secondary"
                busy={loadingMore}
                onPress={onLoadMore}
              />
            ) : null}
          </View>
        }
      />
    </PageShell>
  );
}
