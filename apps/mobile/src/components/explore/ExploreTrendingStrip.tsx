import { memo, useMemo } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { AppIcon } from '@/components/Icons';
import { AppImage } from '@/components/AppImage';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { AppText as Text } from '@/components/ui/AppText';
import { SectionHeader } from '@/components/ui';
import { fetchMixedRecommendations, type RecommendationItem } from '@/features/discovery/discovery.api';
import { formatPrice } from '@/features/discovery/homeFormatters';
import { useAsyncResource } from '@/hooks/useAsyncResource';
import { pushOnce } from '@/lib/navigation';
import { toAppHref } from '@/lib/typed-navigation';
import { useAppTheme } from '@/theme/ThemeProvider';
import { fontSizes, fontWeights, radius, spacing, ux, type ColorPalette } from '@/theme/tokens';

type TrendingRow = { item: RecommendationItem; kind: 'ad' | 'product' | 'service' };
const KIND_LABEL: Record<TrendingRow['kind'], string> = { ad: 'إعلان', product: 'منتج', service: 'خدمة' };
const KIND_ROUTE: Record<TrendingRow['kind'], string> = { ad: '/ads', product: '/products', service: '/services' };

/** شريط «الرائج الآن»: معاينة أفقية من توصيات السوق العامة تقود لصفحة الرائج (نمط استكشاف OLX/dubizzle).
 *  يختفي عند التعذّر أو غياب البيانات حتى لا يعطّل الصفحة. */
export const ExploreTrendingStrip = memo(function ExploreTrendingStrip() {
  const { colors } = useAppTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const { data } = useAsyncResource(async () => fetchMixedRecommendations(8, null), {
    key: 'explore-trending',
    tag: 'recommendations',
    mapError: () => 'تعذر تحميل الرائج.',
  });
  const rows = useMemo<TrendingRow[]>(() => {
    if (!data) return [];
    const out: TrendingRow[] = [];
    const push = (list: RecommendationItem[] | null, kind: TrendingRow['kind'], take: number) => {
      (list ?? []).slice(0, take).forEach((item) => out.push({ item, kind }));
    };
    push(data.ads, 'ad', 4);
    push(data.products, 'product', 2);
    push(data.services, 'service', 2);
    return out;
  }, [data]);
  if (rows.length === 0) return null;
  return (
    <View style={styles.block}>
      <SectionHeader
        title="الرائج الآن"
        subtitle="الأكثر تفاعلًا في السوق"
        actionLabel="عرض الكل"
        onAction={() => pushOnce(toAppHref('/trending'))}
      />
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row}>
        {rows.map(({ item, kind }) => {
          const title = item.title || item.name || 'عنصر في سوق غزة';
          const imageUri = item.images?.[0] || item.image || null;
          return (
            <Pressable
              key={`${kind}-${item.id}`}
              accessibilityRole="button"
              accessibilityLabel={`${KIND_LABEL[kind]}: ${title}`}
              onPress={() => pushOnce(`${KIND_ROUTE[kind]}/${encodeURIComponent(item.id)}`)}
              style={({ pressed }) => [styles.card, pressed && styles.pressed]}
            >
              {imageUri ? (
                <AppImage
                  uri={imageUri}
                  variant="list"
                  style={styles.cardImage}
                  accessibilityLabel={title}
                  fallback={
                    <View style={[styles.cardImage, styles.cardImageFallback]}>
                      <AppIcon name="image" size={22} color={colors.brandOnSoft} />
                    </View>
                  }
                />
              ) : (
                <View style={[styles.cardImage, styles.cardImageFallback]}>
                  <AppIcon name="image" size={22} color={colors.brandOnSoft} />
                </View>
              )}
              <Text numberOfLines={2} style={styles.cardTitle}>{title}</Text>
              <View style={styles.cardMeta}>
                <Text numberOfLines={1} style={styles.cardPrice}>{formatPrice(item.price ?? null)}</Text>
                <Text style={styles.cardKind}>{KIND_LABEL[kind]}</Text>
              </View>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
});

const createStyles = (colors: ColorPalette) => StyleSheet.create({
  pressed: { opacity: ux.pressedOpacity },
  block: { gap: spacing.sm },
  row: { gap: spacing.md, paddingHorizontal: 2, paddingVertical: spacing.xs },
  card: { width: 132, gap: spacing.xs },
  cardImage: { width: 132, height: 96, borderRadius: radius.md, backgroundColor: colors.surface },
  cardImageFallback: { backgroundColor: colors.brandSoft, alignItems: 'center', justifyContent: 'center' },
  cardTitle: {
    color: colors.ink,
    fontSize: fontSizes[13],
    fontWeight: fontWeights.medium,
    lineHeight: 19,
    textAlign: 'right',
  },
  cardMeta: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  cardPrice: { color: colors.brand, fontSize: fontSizes[12], fontWeight: fontWeights.bold, flexShrink: 1 },
  cardKind: { color: colors.muted, fontSize: fontSizes[12] },
});
