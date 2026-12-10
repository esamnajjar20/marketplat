import type { ColorPalette } from '@/theme/tokens';
import { useAppTheme } from '@/theme/ThemeProvider';
import { formatDate } from '@/lib/formatters';
import { AppText as Text } from '@/components/ui/AppText';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { memo, useMemo, type Dispatch, type SetStateAction } from 'react';

import { pushOnce } from '@/lib/navigation';
import { ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { CategoryIcon } from '@/components/CategoryIcon';
import { fetchPublicCategories } from '@/features/categories/categories.api';
import { useAsyncResource } from '@/hooks/useAsyncResource';

import { Chip, Spinner, EmptyState, ErrorState, SectionHeader, SkeletonList } from '@/components/ui';

import { fontSizes, radius, sizes, spacing, ux, fontWeights, elevation } from '@/theme/tokens';
import { AppIcon } from '@/components/Icons';
import { HorizontalAdCard } from '@/components/MarketCards';
import { AppImage } from '@/components/AppImage';
import { useAuthUser } from '@/features/auth/AuthContext';

import { formatPrice } from '@/features/discovery/homeFormatters';

import { pickAnyImageUri } from '@/lib/list-image';

import type { AdListItem } from '@/features/ads/ads.api';
import { type RecentlyViewedAd } from '@/features/ads/recently-viewed';

import { type HomeListRow } from '@/features/discovery/homeListRows';
import { HomeHero } from '@/components/home/HomeHero';

// يعاد تصديرها من هنا حفاظًا على استيرادات الشاشة القائمة.
export { HOME_LIST_ROWS, buildHomeListRows, homeRowKey } from '@/features/discovery/homeListRows';
export type { HomeListRow } from '@/features/discovery/homeListRows';

export type AuthUser = ReturnType<typeof useAuthUser>['user'];

/* ───────────────────────── رأس الصفحة + البحث ───────────────────────── */

export type HomeSearchHeaderProps = {
  user: AuthUser;
  isRestoring: boolean;
  query: string;
  onChangeQuery: (value: string) => void;
  onSubmit: () => void;
  onClear: () => void;
};

export const HomeSearchHeader = memo(function HomeSearchHeader({
  user,
  isRestoring,
  query,
  onChangeQuery,
  onSubmit,
  onClear,
}: HomeSearchHeaderProps) {
  const { colors } = useAppTheme();
  const styles = useMemo(() => createThemeStyles(colors), [colors]);
  const quickLinks = [
    { key: 'trending', label: 'الرائج', a11y: 'الإعلانات والمنتجات والخدمات الرائجة الآن', icon: 'star' as const, route: '/trending', bg: colors.accentSoft, fg: colors.accent },
    { key: 'for-you', label: 'مخصص لك', a11y: 'محتوى مخصص لك', icon: 'service' as const, route: '/for-you', bg: colors.infoSoft, fg: colors.info },
    { key: 'stores', label: 'المتاجر', a11y: 'استعراض المتاجر', icon: 'store' as const, route: '/stores', bg: colors.brandSoft, fg: colors.brand },
  ];
  return (
    <View style={styles.headerBlock}>
      <HomeHero
        user={user}
        isRestoring={isRestoring}
        query={query}
        onChangeQuery={onChangeQuery}
        onSubmit={onSubmit}
        onClear={onClear}
      />

      <HomeCategoryStrip />

      {/* اختصارات بلاطات باستيل واضحة (نمط Mudah/dubizzle) */}
      <View style={styles.quickActions}>
        {quickLinks.map((link) => (
          <Pressable
            key={link.key}
            accessibilityRole="button"
            accessibilityLabel={link.a11y}
            onPress={() => pushOnce(link.route)}
            style={({ pressed }) => [styles.quickChip, pressed && styles.pressed]}
          >
            <View style={[styles.quickIconWrap, { backgroundColor: link.bg }]}>
              <AppIcon name={link.icon} size={18} color={link.fg} />
            </View>
            <Text maxFontSizeMultiplier={1.25} style={styles.quickChipTitle}>{link.label}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
});

/** شريط التصنيفات الأفقي (دوائر أيقونات) كما في OLX / dubizzle / Haraj. */
const HomeCategoryStrip = memo(function HomeCategoryStrip() {
  const { colors } = useAppTheme();
  const styles = useMemo(() => createThemeStyles(colors), [colors]);
  const { data } = useAsyncResource(async () => fetchPublicCategories(), {
    key: 'home-category-strip',
    tag: 'public-categories',
    mapError: () => 'تعذر تحميل التصنيفات.',
  });
  const items = data ?? [];
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.catStrip}>
      <Pressable accessibilityRole="button" accessibilityLabel="كل التصنيفات" onPress={() => pushOnce('/categories')} style={({ pressed }) => [styles.catItem, pressed && styles.pressed]}>
        <View style={styles.catAll}>
          <AppIcon name="menu" size={24} color={colors.onBrand} />
        </View>
        <Text numberOfLines={1} style={styles.catLabel}>الكل</Text>
      </Pressable>
      {items.map((category) => (
        <Pressable
          key={category.id}
          accessibilityRole="button"
          accessibilityLabel={category.nameAr || category.name}
          onPress={() => pushOnce({ pathname: '/categories/[id]', params: { id: category.id } })}
          style={({ pressed }) => [styles.catItem, pressed && styles.pressed]}
        >
          <CategoryIcon slug={category.slug} size={58} />
          <Text numberOfLines={1} style={styles.catLabel}>{category.nameAr || category.name}</Text>
        </Pressable>
      ))}
    </ScrollView>
  );
});

/* ───────────────────────── واصل التصفح (شوهد مؤخرًا) ───────────────────────── */

export type HomeRecentlyViewedProps = {
  items: RecentlyViewedAd[];
  onOpenAd: (id: string) => void;
};

/** شريط «واصل التصفح»: آخر الإعلانات التي فتحها المستخدم (نمط Recently viewed في Facebook Marketplace / Mudah).
 *  القراءة في الشاشة الأم؛ الصف نفسه لا يُدرج في القائمة عند عدم وجود سجل حتى لا يترك فراغًا. */
export const HomeRecentlyViewed = memo(function HomeRecentlyViewed({ items, onOpenAd }: HomeRecentlyViewedProps) {
  const { colors } = useAppTheme();
  const styles = useMemo(() => createThemeStyles(colors), [colors]);
  if (items.length === 0) return null;
  return (
    <View style={styles.recentBlock}>
      <SectionHeader title="واصل التصفح" subtitle="إعلانات شاهدتها مؤخرًا" />
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.recentRow}>
        {items.map((item) => (
          <Pressable
            key={item.id}
            accessibilityRole="button"
            accessibilityLabel={item.title}
            onPress={() => onOpenAd(item.id)}
            style={({ pressed }) => [styles.recentCard, pressed && styles.pressed]}
          >
            {item.image ? (
              <AppImage
                uri={item.image}
                variant="list"
                style={styles.recentImage}
                accessibilityLabel={item.title}
                fallback={
                  <View style={[styles.recentImage, styles.recentImageFallback]}>
                    <AppIcon name="image" size={22} color={colors.brandOnSoft} />
                  </View>
                }
              />
            ) : (
              <View style={[styles.recentImage, styles.recentImageFallback]}>
                <AppIcon name="image" size={22} color={colors.brandOnSoft} />
              </View>
            )}
            <Text numberOfLines={2} style={styles.recentTitle}>{item.title}</Text>
            <Text numberOfLines={1} style={styles.recentPrice}>{formatPrice(item.price)}</Text>
          </Pressable>
        ))}
      </ScrollView>
    </View>
  );
});

/* ───────────────────────── عنوان الإعلانات + الفلاتر ───────────────────────── */

export type HomeAdsHeaderProps = {
  showFilters: boolean;
  setShowFilters: Dispatch<SetStateAction<boolean>>;
  cityInput: string;
  setCityInput: (value: string) => void;
  minPriceInput: string;
  setMinPriceInput: (value: string) => void;
  maxPriceInput: string;
  setMaxPriceInput: (value: string) => void;
  filterError: string | null;
  applyFilters: () => unknown;
  clearFilters: () => void;
  sortBy: 'createdAt' | 'price' | 'views';
  setSortBy: (value: 'createdAt' | 'price' | 'views') => void;
  setSortOrder: (value: 'asc' | 'desc') => void;
};

export const HomeAdsHeader = memo(function HomeAdsHeader({
  showFilters,
  setShowFilters,
  cityInput,
  setCityInput,
  minPriceInput,
  setMinPriceInput,
  maxPriceInput,
  setMaxPriceInput,
  filterError,
  applyFilters,
  clearFilters,
  sortBy,
  setSortBy,
  setSortOrder,
}: HomeAdsHeaderProps) {
  const { colors } = useAppTheme();
  const styles = useMemo(() => createThemeStyles(colors), [colors]);
  return (
    <View style={styles.adsHeaderBlock}>
      <View style={styles.adsHeaderRow}>
        <View style={styles.adsHeaderText}>
          <SectionHeader title="أحدث الإعلانات" subtitle="من السوق المحلي" actionLabel="عرض الكل" onAction={() => pushOnce('/ads')} />
        </View>
        <View style={styles.sectionActions}>
          <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: showFilters }}
          onPress={() => setShowFilters((value) => !value)}
          style={({ pressed }) => [styles.filterToggle, pressed && styles.pressed]}
        >
          <Text style={styles.link}>{showFilters ? 'إخفاء الفلاتر' : 'فلاتر'}</Text>
        </Pressable>
        </View>
      </View>
    {showFilters ? (
      <View style={styles.filtersPanel}>
        <TextInput
          allowFontScaling
          accessibilityLabel="المدينة"
          maxFontSizeMultiplier={1.3}
          value={cityInput}
          onChangeText={setCityInput}
          placeholder="المدينة"
          placeholderTextColor={colors.muted}
          textAlign="right"
          style={styles.filterInput}
        />
        <View style={styles.priceRow}>
          <TextInput
            allowFontScaling
            accessibilityLabel="أقل سعر"
            maxFontSizeMultiplier={1.3}
            value={minPriceInput}
            onChangeText={(value) => setMinPriceInput(value)}
            keyboardType="decimal-pad"
            placeholder="أقل سعر"
            placeholderTextColor={colors.muted}
            textAlign="right"
            style={[styles.filterInput, styles.priceInput]}
          />
          <TextInput
            allowFontScaling
            accessibilityLabel="أعلى سعر"
            maxFontSizeMultiplier={1.3}
            value={maxPriceInput}
            onChangeText={(value) => setMaxPriceInput(value)}
            keyboardType="decimal-pad"
            placeholder="أعلى سعر"
            placeholderTextColor={colors.muted}
            textAlign="right"
            style={[styles.filterInput, styles.priceInput]}
          />
        </View>
        {filterError ? (
          <Text style={styles.filterError} accessibilityLiveRegion="polite">{filterError}</Text>
        ) : null}
        <View style={styles.sortRow}>
          <Text style={styles.filterCaption}>الترتيب:</Text>
          <Chip label="الأحدث" selected={sortBy === 'createdAt'} onPress={() => { setSortBy('createdAt'); setSortOrder('desc'); }} />
          <Chip label="الأقل سعرًا" selected={sortBy === 'price'} onPress={() => { setSortBy('price'); setSortOrder('asc'); }} />
          <Chip label="الأكثر مشاهدة" selected={sortBy === 'views'} onPress={() => { setSortBy('views'); setSortOrder('desc'); }} />
        </View>
        <View style={styles.filterActions}>
          <Pressable
            accessibilityRole="button"
            onPress={() => { clearFilters(); setSortBy('createdAt'); setSortOrder('desc'); }}
            style={styles.clearFiltersButton}
          >
            <Text style={styles.clearFiltersText}>مسح</Text>
          </Pressable>
          <Pressable accessibilityRole="button" onPress={applyFilters} style={styles.applyFiltersButton}>
            <Text style={styles.applyFiltersText}>تطبيق الفلاتر</Text>
          </Pressable>
        </View>
      </View>
    ) : null}
    </View>
  );
});

/* ───────────────────────── صف شبكة الإعلانات (عمودان) ───────────────────────── */

export type HomeAdGridRowProps = {
  pair: AdListItem[];
  favoriteIds: string[];
  failedImageIds: string[];
  onOpenAd: (id: string) => void;
  onToggleFavorite: (id: string) => void;
  onImageError: (id: string) => void;
};

/**
 * صف واحد من شبكة الإعلانات. كل صف خلية مستقلة في FlatList الخارجية للرئيسية
 * فيبقى العرض virtualized مهما كبرت الصفحات المحمّلة (سابقًا كانت الشبكة كلها
 * View واحدة داخل خلية وحيدة فتكبر مع كل صفحة).
 */
export const HomeAdGridRow = memo(function HomeAdGridRow({
  pair,
  favoriteIds,
  failedImageIds,
  onOpenAd,
  onToggleFavorite,
  onImageError,
}: HomeAdGridRowProps) {
  // Set بدل includes: بحث O(1) لكل بطاقة بدل مسح المصفوفة كاملة في كل renderItem.
  const favoriteSet = useMemo(() => new Set(favoriteIds), [favoriteIds]);
  const failedImageSet = useMemo(() => new Set(failedImageIds), [failedImageIds]);
  return (
    <View style={gridStyle}>
      {pair.map((ad) => (
        <View key={ad.id} style={gridCellStyle}>
          <HorizontalAdCard
            id={ad.id}
            title={ad.title}
            price={formatPrice(ad.price)}
            meta={[ad.city, ad.category?.nameAr || ad.category?.name].filter(Boolean).join(' · ') || 'إعلان محلي'}
            imageUri={failedImageSet.has(ad.id) ? undefined : pickAnyImageUri(ad.images)}
            isFavorite={favoriteSet.has(ad.id)}
            isNegotiable={Boolean(ad.isNegotiable)}
            fluid
            onPressItem={onOpenAd}
            onToggleFavoriteItem={onToggleFavorite}
            onImageErrorItem={onImageError}
          />
        </View>
      ))}
    </View>
  );
});

const gridStyle = { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: spacing.md } as const;
const gridCellStyle = { width: '48.5%' } as const;

/* ───────────────────────── تذييل: حالة الكاش / الأخطاء / تحميل المزيد ───────────────────────── */

export type HomeAdsFooterProps = {
  adsSavedAt: number | null;
  adsFromCache: boolean;
  loading: boolean;
  errorMessage: string | null;
  adsCount: number;
  page: number;
  totalPages: number;
  loadingMore: boolean;
  loadMoreError: string | null;
  loadAds: (isRefresh?: boolean) => Promise<void>;
  loadMoreAds: () => Promise<void>;
};

export const HomeAdsFooter = memo(function HomeAdsFooter({
  adsSavedAt,
  adsFromCache,
  loading,
  errorMessage,
  adsCount,
  page,
  totalPages,
  loadingMore,
  loadMoreError,
  loadAds,
  loadMoreAds,
}: HomeAdsFooterProps) {
  const { colors } = useAppTheme();
  const styles = useMemo(() => createThemeStyles(colors), [colors]);
  return (
    <View style={styles.adsBlock}>
      {adsSavedAt !== null && !loading ? (
        <View style={styles.cacheStatus} accessibilityLiveRegion="polite">
          <Text style={styles.cacheStatusText}>
            {adsFromCache ? 'نسخة محفوظة على الجهاز' : 'تمت مزامنة الإعلانات'}
            {' · '}
            {formatDate(adsSavedAt, 'dateTime')}
          </Text>
        </View>
      ) : null}

      {loading && adsCount === 0 ? <SkeletonList count={4} /> : null}
      {errorMessage && adsCount === 0 ? (
        <ErrorState title="لم نتمكن من تحميل الإعلانات" description={errorMessage} onAction={() => { void loadAds(); }} />
      ) : null}
      {!loading && !errorMessage && adsCount === 0 ? (
        <EmptyState title="لا توجد إعلانات مطابقة" description="جرّب كلمة بحث أخرى أو اسحب الشاشة للأسفل للتحديث." />
      ) : null}
      {errorMessage && adsCount > 0 ? (
        <ErrorState title="تعذر تحديث الإعلانات" description={errorMessage} onAction={() => { void loadAds(true); }} />
      ) : null}

      {loadingMore ? (
        <View style={styles.loadMoreRow}>
          <Spinner color={colors.brand} />
          <Text style={styles.link}>تحميل المزيد…</Text>
        </View>
      ) : null}
      {!loadingMore && loadMoreError && adsCount > 0 ? (
        <ErrorState title="تعذر تحميل المزيد من الإعلانات" description={loadMoreError} onAction={() => { void loadMoreAds(); }} />
      ) : null}
      {!loadingMore && !loading && !errorMessage && !loadMoreError && adsCount > 0 && page < totalPages ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => { void loadMoreAds(); }}
          style={({ pressed }) => [styles.loadMoreButton, pressed && styles.pressed]}
        >
          <Text style={styles.loadMoreText}>تحميل المزيد من الإعلانات</Text>
        </Pressable>
      ) : null}
    </View>
  );
});

/* ───────────────────────── فواصل الصفوف ───────────────────────── */

export function HomeRowSeparator({ leadingItem }: { leadingItem?: unknown }) {
  const rowType = leadingItem && typeof leadingItem === 'object' && 'type' in leadingItem ? (leadingItem as HomeListRow).type : null;
  // بعد صف الشبكة (أو علامته) فاصل أضيق بقدر rowGap الشبكة؛ ما عداه فاصل أوسع.
  const afterAdsGrid = rowType === 'adsCarousel' || rowType === 'adsRow';
  return <View style={{ height: afterAdsGrid ? spacing.md : spacing.lg }} />;
}

export const createThemeStyles = (colors: ColorPalette) => StyleSheet.create({
  pressed: { opacity: ux.pressedOpacity },
  deferredSectionsPlaceholder: { minHeight: 1 },
  sectionsSkeleton: { minHeight: 240 },
  content: {
    paddingHorizontal: spacing.lg,
    paddingBottom: sizes.bottomNavHeight + spacing.xxxl,
    gap: spacing.lg,
    paddingTop: spacing.sm,
  },

  // —— أعلى الصفحة ——
  headerBlock: {
    gap: spacing.md,
    marginBottom: spacing.sm,
  },

  // اختصارات مضغوطة
  quickActions: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  quickChip: {
    flex: 1,
    minHeight: 60,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.sm,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    ...elevation.xs,
  },
  quickIconWrap: {
    width: 34,
    height: 34,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  quickChipTitle: {
    color: colors.ink,
    fontSize: fontSizes[12],
    fontWeight: fontWeights.semibold,
  },
  catStrip: { gap: spacing.md, paddingVertical: spacing.xs, paddingHorizontal: 2 },

  // واصل التصفح (شوهد مؤخرًا)
  recentBlock: { gap: spacing.sm, marginTop: spacing.md },
  recentRow: { gap: spacing.md, paddingHorizontal: 2, paddingVertical: spacing.xs },
  recentCard: { width: 132, gap: spacing.xs },
  recentImage: { width: 132, height: 96, borderRadius: radius.md, backgroundColor: colors.surface },
  recentImageFallback: { backgroundColor: colors.brandSoft, alignItems: 'center', justifyContent: 'center' },
  recentTitle: { color: colors.ink, fontSize: fontSizes[12], fontWeight: fontWeights.medium, lineHeight: 17 },
  recentPrice: { color: colors.brand, fontSize: fontSizes[12], fontWeight: fontWeights.bold },
  catItem: { width: 66, alignItems: 'center', gap: 6 },
  catAll: { width: 58, height: 58, borderRadius: 19, backgroundColor: colors.brand, alignItems: 'center', justifyContent: 'center' },
  catLabel: { color: colors.inkSecondary, fontSize: fontSizes[12], fontWeight: fontWeights.medium, textAlign: 'center', width: 66 },

  // أقسام المجتمع والسوق
  sectionsBlock: {
    gap: spacing.xl,
    paddingTop: spacing.lg,
    paddingBottom: spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },

  // كتلة الإعلانات
  adsBlock: {
    gap: spacing.md,
    paddingBottom: spacing.sm,
  },
  adsHeaderBlock: { gap: spacing.sm },
  adsHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  adsHeaderText: { flex: 1 },
  sectionActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  filterToggle: {
    minHeight: sizes.touchTarget,
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
    borderRadius: radius.pill,
    backgroundColor: colors.brandSoft,
  },
  link: {
    color: colors.brand,
    fontSize: fontSizes[12],
    fontWeight: fontWeights.semibold,
  },

  // فلاتر
  filtersPanel: {
    gap: spacing.sm,
    padding: spacing.md,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
  },
  filterInput: {
    minHeight: 44,
    borderWidth: 1,
    borderColor: colors.controlBorder,
    borderRadius: radius.input,
    backgroundColor: colors.canvas,
    paddingHorizontal: spacing.md,
    color: colors.ink,
    fontSize: fontSizes[14],
  },
  priceRow: { flexDirection: 'row', gap: spacing.sm },
  priceInput: { flex: 1 },
  filterError: {
    color: colors.dangerText,
    fontSize: fontSizes[12],
    textAlign: 'right',
  },
  sortRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: spacing.sm,
  },
  filterCaption: {
    color: colors.muted,
    fontSize: fontSizes[12],
    fontWeight: fontWeights.semibold,
  },
  filterActions: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginTop: spacing.xs,
  },
  clearFiltersButton: {
    flex: 1,
    minHeight: sizes.touchTarget,
    borderRadius: radius.control,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  clearFiltersText: {
    color: colors.ink,
    fontWeight: fontWeights.semibold,
    fontSize: fontSizes[13],
  },
  applyFiltersButton: {
    flex: 2,
    minHeight: sizes.touchTarget,
    borderRadius: radius.control,
    backgroundColor: colors.brand,
    alignItems: 'center',
    justifyContent: 'center',
  },
  applyFiltersText: {
    color: colors.onBrand,
    fontWeight: fontWeights.bold,
    fontSize: fontSizes[13],
  },

  cacheStatus: {
    alignSelf: 'flex-start',
    backgroundColor: colors.successSoft,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
  },
  cacheStatusText: {
    color: colors.brandDark,
    fontSize: fontSizes[11],
    fontWeight: fontWeights.semibold,
    textAlign: 'right',
  },

  loadMoreRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: spacing.sm,
    padding: spacing.md,
  },
  loadMoreButton: {
    minHeight: 48,
    borderRadius: radius.md,
    backgroundColor: colors.brandSoft,
    borderWidth: 1,
    borderColor: colors.brandSoftActive,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: spacing.sm,
  },
  loadMoreText: {
    color: colors.brandOnSoft,
    fontWeight: fontWeights.bold,
    fontSize: fontSizes[14],
  },
});

