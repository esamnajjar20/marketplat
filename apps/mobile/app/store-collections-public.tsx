
import { AppText as Text } from '@/components/ui/AppText';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { View } from 'react-native';
import { BrandRefreshControl } from '@/components/ui/BrandRefreshControl';
import { useLocalSearchParams } from 'expo-router';
import { pushOnce } from '@/lib/navigation';
import { fetchPublicCollections, type StoreCollection } from '@/features/commerce/store-management.api';
import { ErrorState, Notice, PageShell, PrimaryButton, SectionCard } from '@/components/ui';
import { spacing, radius } from '@/theme/tokens';
import { AppImage } from '@/components/AppImage';
import { useAsyncResource } from '@/hooks/useAsyncResource';
import { AppFlashList } from '@/components/ui/AppFlashList';
import { ListGapMd } from '@/components/ui/ListSeparator';

/** عدّاد المنتجات بصيغة عربية صحيحة: 0/1/2/3-10/11+. */
function productsCountLabel(n: number | null | undefined): string {
  const count = typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  if (count === 0) return 'لا منتجات';
  if (count === 1) return 'منتج واحد';
  if (count === 2) return 'منتجان';
  if (count <= 10) return `${count} منتجات`;
  return `${count} منتج`;
}

export default function PublicStoreCollectionsScreen() {

  const p = useLocalSearchParams<{ storeId?: string | string[] }>();
  const storeId = Array.isArray(p.storeId) ? p.storeId[0] : p.storeId;
  const { data, loading, refreshing, error, reload } = useAsyncResource<StoreCollection[]>(
    (signal) => storeId ? fetchPublicCollections(storeId, signal) : Promise.reject(new Error('معرّف المتجر غير صالح.')),
    { key: `public-store-collections:${storeId ?? 'missing'}`, tag: 'public-store-collections' },
  );
  const items = data ?? [];

  return (
    <PageShell title="مجموعات المتجر" scroll={false}>
      <AppFlashList refreshControl={<BrandRefreshControl refreshing={refreshing} onRefresh={() => void reload({ soft: true })} />}
        data={loading && items.length === 0 ? [] : items}
        keyExtractor={(item) => item.id}
        contentContainerStyle={{ paddingBottom: spacing.x4l }}
        ListHeaderComponent={
          <View style={{ gap: spacing.sm, marginBottom: spacing.sm }}>
            {loading ? <Notice tone="muted">جارٍ تحميل المجموعات…</Notice> : null}
            {error && items.length === 0 ? <ErrorState title="تعذر تحميل المجموعات" description={error} onAction={() => void reload()} /> : null}
            {error && items.length > 0 ? <><Notice>{error}</Notice><PrimaryButton label="إعادة المحاولة" variant="secondary" onPress={() => void reload({ soft: true })} /></> : null}
          </View>
        }
        ListEmptyComponent={!loading && !error ? <Notice tone="muted">لم ينشر المتجر مجموعات منتجات بعد.</Notice> : undefined}
        renderItem={({ item }) => (
          <Pressable accessibilityRole="button" onPress={() => pushOnce({ pathname: '/collections/[id]', params: { id: item.id } })}>
            <SectionCard>
              {item.imageUrl ? <AppImage variant="list" uri={item.imageUrl} style={{ width: '100%', height: 140, borderRadius: radius.control }} resizeMode="cover" fallback={null} /> : null}
              <Text tone="ink" strong size={17}>{item.name || 'مجموعة بلا اسم'}</Text>
              <Text tone="muted">{item.description || 'مجموعة منتجات'} · {productsCountLabel(item._count?.products)}</Text>
              <Text tone="brand" strong>عرض المنتجات ←</Text>
            </SectionCard>
          </Pressable>
        )}
        ItemSeparatorComponent={ListGapMd}
      />
    </PageShell>
  );
}
