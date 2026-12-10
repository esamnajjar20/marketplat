import type { ColorPalette } from '@/theme/tokens';
import { useAppTheme } from '@/theme/ThemeProvider';
import { AppText as Text } from '@/components/ui/AppText';
import { memo, useCallback, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { AppIcon } from '@/components/Icons';
import { BrandRefreshControl } from '@/components/ui/BrandRefreshControl';
import { AppFlashList } from '@/components/ui/AppFlashList';
import { ListGapMd } from '@/components/ui/ListSeparator';
import { ScreenFrame } from '@/components/ui/ScreenFrame';

import { pushOnce } from '@/lib/navigation';
import { fetchStores, type StoreSummary } from '@/features/commerce/commerce.api';
import { usePaginatedList } from '@/hooks/usePaginatedList';
import { toPaginatedResponse } from '@/lib/pagination';
import {
  AppHeader,
  Avatar,
  Badge,
  EmptyState,
  ErrorState,
  LoadingState,
  PrimaryButton,
  SearchBar,
  SectionHeader,
} from '@/components/ui';
import { radius, spacing, typography, ux } from '@/theme/tokens';
import { resultCountLabel } from '@/lib/result-count';

const StoreRow = memo(function StoreRow({
  store,
  onOpen,
  styles,
  colors,
}: {
  store: StoreSummary;
  onOpen: (id: string) => void;
  styles: ReturnType<typeof createThemeStyles>;
  colors: ColorPalette;
}) {
  const rating = store.sellerProfile?.averageRating;
  const totalRatings = store.sellerProfile?.totalRatings ?? 0;
  const score = totalRatings > 0 && rating != null && Number.isFinite(Number(rating))
    ? Number(rating).toFixed(1)
    : null;
  const facts = [
    typeof store._count?.products === 'number' ? `${store._count.products} منتج` : null,
    typeof store._count?.followers === 'number' && store._count.followers > 0
      ? `${store._count.followers} متابع`
      : null,
    score ? `★ ${score}` : null,
  ].filter(Boolean).join(' · ');
  const city = store.city || 'الموقع غير محدد';
  const label = [
    store.name,
    city,
    store.sellerProfile?.verified ? 'موثّق' : null,
    store.isOpen === true ? 'مفتوح الآن' : null,
    facts,
  ].filter(Boolean).join('، ');

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint="يفتح صفحة المتجر"
      onPress={() => onOpen(store.id)}
      style={({ pressed }) => [styles.storeCard, pressed && styles.pressed]}
    >
      <View style={styles.storeTop}>
        <Avatar name={store.name} uri={store.logoUrl} size="lg" />
        <View style={styles.storeIdentity}>
          <Text style={styles.storeName}>{store.name}</Text>
          <View style={styles.cityRow}>
            <AppIcon name="pin" size={14} color={colors.muted} />
            <Text style={styles.city}>{city}</Text>
          </View>
        </View>
        <AppIcon name="forward" size={19} color={colors.muted} />
      </View>
      {store.description ? <Text numberOfLines={2} style={styles.description}>{store.description}</Text> : null}
      {store.sellerProfile?.verified || store.isOpen === true || facts ? (
        <View style={styles.storeFacts}>
          {store.sellerProfile?.verified ? <Badge label="موثّق" /> : null}
          {store.isOpen === true ? <Badge label="مفتوح الآن" tone="success" /> : null}
          {facts ? <Text style={styles.factsText}>{facts}</Text> : null}
        </View>
      ) : null}
    </Pressable>
  );
});

export default function StoresScreen() {
  const { colors } = useAppTheme();
  const styles = useMemo(() => createThemeStyles(colors), [colors]);

  const [query, setQuery] = useState('');
  const [submitted, setSubmitted] = useState('');
  const list = usePaginatedList<StoreSummary>({
    key: `public-stores:${submitted}`,
    pageSize: 30,
    fetchPage: async (page, signal) => toPaginatedResponse(await fetchStores({ page, limit: 30, search: submitted, signal })),
    getItemKey: (item) => item.id,
    mapError: (e) => (e instanceof Error && e.message ? e.message : 'تعذر تحميل المتاجر.'),
  });
  const { items, loading, refreshing, loadingMore, error, loadMoreError, hasNextPage } = list;
  const { refresh, retry, loadMore } = list;
  const onRefresh = useCallback(() => { void refresh(); }, [refresh]);
  const onRetry = useCallback(() => { void retry(); }, [retry]);
  const onLoadMore = useCallback(() => { void loadMore(); }, [loadMore]);

  const openStore = useCallback((id: string) => pushOnce(`/stores/${encodeURIComponent(id)}`), []);
  const keyExtractor = useCallback((item: StoreSummary) => item.id, []);
  const renderItem = useCallback(
    ({ item }: { item: StoreSummary }) => (
      <StoreRow store={item} onOpen={openStore} styles={styles} colors={colors} />
    ),
    [colors, openStore, styles],
  );

  return (
    <ScreenFrame>
      <AppHeader title="المتاجر" />
      <AppFlashList
        data={items}
        keyExtractor={keyExtractor}
        renderItem={renderItem}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <BrandRefreshControl refreshing={refreshing} onRefresh={onRefresh} />
        }
        ListHeaderComponent={
          <View style={styles.listHeader}>
            <View style={styles.hero}>
              <View style={styles.heroIcon}>
                <AppIcon name="store" size={25} color={colors.brandOnSoft} />
              </View>
              <View style={styles.heroCopy}>
                <Text accessibilityRole="header" style={styles.heroTitle}>دليل المتاجر</Text>
                <Text style={styles.heroSubtitle}>اكتشف المتاجر المحلية وتصفّح منتجاتها.</Text>
              </View>
            </View>
            <SearchBar
              value={query}
              onChangeText={setQuery}
              onSubmit={() => setSubmitted(query.trim())}
              onClear={() => setSubmitted('')}
              placeholder="ابحث باسم المتجر أو وصفه…"
              accessibilityLabel="ابحث عن متجر"
            />
            {loading ? (
              <LoadingState message="جاري تحميل المتاجر…" />
            ) : error ? (
              <ErrorState title="تعذر تحميل المتاجر" description={error} onAction={onRetry} />
            ) : (
              <SectionHeader
                title={submitted ? 'نتائج البحث' : 'المتاجر المتاحة'}
                subtitle={resultCountLabel(list.totalCount)}
              />
            )}
          </View>
        }
        ListEmptyComponent={
          !loading && !error && items.length === 0 ? (
            <EmptyState
              icon="store"
              title={submitted ? 'لا توجد متاجر مطابقة' : 'لا توجد متاجر بعد'}
              description={submitted ? 'جرّب اسمًا أو وصفًا آخر، أو اسحب الشاشة للتحديث.' : 'اسحب الشاشة للتحديث.'}
            />
          ) : undefined
        }
        ItemSeparatorComponent={ListGapMd}
        ListFooterComponent={
          !loading && items.length > 0 ? (
            <View style={styles.listFooter}>
              {loadMoreError ? <ErrorState title="تعذر تحميل المزيد" description={loadMoreError} onAction={onRetry} /> : null}
              {!loadMoreError && hasNextPage ? (
                <PrimaryButton label="تحميل المزيد" busyPhase="loadingMore" onPress={onLoadMore} busy={loadingMore} variant="secondary" />
              ) : null}
            </View>
          ) : undefined
        }
      />
    </ScreenFrame>
  );
}

const createThemeStyles = (colors: ColorPalette) => StyleSheet.create({
  // FlashList: padding فقط (لا gap).
  content: { padding: spacing.lg, paddingBottom: spacing.x4l },
  listHeader: { gap: spacing.md, marginBottom: spacing.md },
  listFooter: { gap: spacing.sm, marginTop: spacing.md },
  hero: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.md,
    padding: spacing.lg, backgroundColor: colors.brandSoft, borderRadius: radius.xl,
  },
  heroIcon: {
    width: 46, height: 46, borderRadius: radius.lg,
    alignItems: 'center', justifyContent: 'center', backgroundColor: colors.brandSoftActive,
  },
  heroCopy: { flex: 1, minWidth: 0, gap: spacing.xs },
  heroTitle: { ...typography.title, color: colors.ink, textAlign: 'right' },
  heroSubtitle: { ...typography.caption, color: colors.brandOnSoft, textAlign: 'right' },
  storeCard: {
    padding: spacing.md, gap: spacing.sm, borderWidth: 1, borderColor: colors.border,
    borderRadius: radius.lg, backgroundColor: colors.surface,
  },
  pressed: { opacity: ux.pressedOpacity },
  storeTop: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  storeIdentity: { flex: 1, minWidth: 0, gap: spacing.xs },
  storeName: { ...typography.subtitle, color: colors.ink, textAlign: 'right' },
  cityRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  city: { ...typography.caption, color: colors.muted, flexShrink: 1, textAlign: 'right' },
  description: { ...typography.body, color: colors.inkSecondary, textAlign: 'right' },
  storeFacts: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.xs },
  factsText: { ...typography.caption, color: colors.muted, flexShrink: 1, textAlign: 'right' },
});
