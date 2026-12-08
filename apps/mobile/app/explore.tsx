import { useAppTheme } from '@/theme/ThemeProvider';
import { AppText as Text } from '@/components/ui/AppText';
import { ScrollView, View } from 'react-native';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { useMemo } from 'react';

import { pushOnce } from '@/lib/navigation';
import { toAppHref } from '@/lib/typed-navigation';
import { PageShell } from '@/components/ui';
import { AppIcon, type GlyphName } from '@/components/Icons';
import { AppImage } from '@/components/AppImage';
import { elevation, fontSizes, fontWeights, radius, spacing, typography } from '@/theme/tokens';
import { useAsyncResource } from '@/hooks/useAsyncResource';
import { fetchMixedRecommendations, type RecommendationItem } from '@/features/discovery/discovery.api';
import { formatPrice } from '@/features/discovery/homeFormatters';

type Destination = { title: string; description: string; path: string; icon: GlyphName };

/**
 * Keep mobile discovery aligned with frontend/lib/navigation.ts BROWSE_LINKS.
 * The web's home destination is intentionally excluded because it has its own
 * bottom-tab destination. Do not add account/workspace destinations here.
 */
const items: Destination[] = [
  { title: 'البحث', description: 'ابحث في الإعلانات والمنتجات والخدمات والمتاجر', path: '/search', icon: 'search' },
  { title: 'الإعلانات', description: 'تصفح الإعلانات المنشورة في السوق', path: '/ads', icon: 'ads' },
  { title: 'المنتجات', description: 'تصفح المنتجات المعروضة للبيع', path: '/products', icon: 'product' },
  { title: 'الخدمات', description: 'اكتشف الخدمات المتاحة', path: '/services', icon: 'service' },
  { title: 'سوق الطلبات', description: 'اعرف ما يبحث عنه الآخرون وقدّم عرضك', path: '/requests', icon: 'clipboard' },
  { title: 'المتاجر', description: 'اكتشف المتاجر المحلية وتابعها', path: '/stores', icon: 'store' },
  { title: 'مقدمو الخدمة', description: 'اعثر على مقدم الخدمة المناسب', path: '/service-providers', icon: 'user' },
  { title: 'أفضل البائعين', description: 'تعرّف على البائعين الأعلى ترتيبًا', path: '/sellers-ranking', icon: 'chart' },
  { title: 'الرائج', description: 'الإعلانات والمنتجات والخدمات الرائجة الآن', path: '/trending', icon: 'star' },
  { title: 'مخصص لك', description: 'اقتراحات مبنية على اهتماماتك', path: '/for-you', icon: 'favorite' },
];

type TrendingRow = { item: RecommendationItem; kind: 'ad' | 'product' | 'service' };
const KIND_LABEL: Record<TrendingRow['kind'], string> = { ad: 'إعلان', product: 'منتج', service: 'خدمة' };
const KIND_ROUTE: Record<TrendingRow['kind'], string> = { ad: '/ads', product: '/products', service: '/services' };

/** شريط «الرائج الآن»: معاينة أفقية من توصيات السوق العامة تقود لصفحة الرائج (نمط استكشاف OLX/dubizzle).
 *  يختفي عند التعذّر أو غياب البيانات حتى لا يعطّل الصفحة. */
function ExploreTrendingStrip() {
  const { colors } = useAppTheme();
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
    <View style={{ gap: spacing.sm }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <Text style={{ color: colors.ink, ...typography.bodyStrong }}>الرائج الآن</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="عرض كل الرائج" onPress={() => pushOnce(toAppHref('/trending'))}>
          <Text style={{ color: colors.brand, ...typography.caption, fontWeight: fontWeights.bold }}>عرض الكل</Text>
        </Pressable>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: spacing.md, paddingHorizontal: 2, paddingVertical: spacing.xs }}>
        {rows.map(({ item, kind }) => {
          const title = item.title || item.name || 'عنصر في MarketPlat';
          const imageUri = item.images?.[0] || item.image || null;
          return (
            <Pressable
              key={`${kind}-${item.id}`}
              accessibilityRole="button"
              accessibilityLabel={`${KIND_LABEL[kind]}: ${title}`}
              onPress={() => pushOnce(`${KIND_ROUTE[kind]}/${encodeURIComponent(item.id)}`)}
              style={({ pressed }) => ({ width: 132, gap: spacing.xs, opacity: pressed ? 0.85 : 1 })}
            >
              {imageUri ? (
                <AppImage
                  uri={imageUri}
                  variant="list"
                  style={{ width: 132, height: 96, borderRadius: radius.md, backgroundColor: colors.surface }}
                  accessibilityLabel={title}
                  fallback={
                    <View style={{ width: 132, height: 96, borderRadius: radius.md, backgroundColor: colors.brandSoft, alignItems: 'center', justifyContent: 'center' }}>
                      <AppIcon name="image" size={22} color={colors.brandOnSoft} />
                    </View>
                  }
                />
              ) : (
                <View style={{ width: 132, height: 96, borderRadius: radius.md, backgroundColor: colors.brandSoft, alignItems: 'center', justifyContent: 'center' }}>
                  <AppIcon name="image" size={22} color={colors.brandOnSoft} />
                </View>
              )}
              <Text numberOfLines={2} style={{ color: colors.ink, fontSize: fontSizes[12], fontWeight: fontWeights.medium, lineHeight: 17 }}>{title}</Text>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs }}>
                <Text numberOfLines={1} style={{ color: colors.brand, fontSize: fontSizes[12], fontWeight: fontWeights.bold, flexShrink: 1 }}>{formatPrice(item.price ?? null)}</Text>
                <Text style={{ color: colors.muted, fontSize: fontSizes[12] }}>{KIND_LABEL[kind]}</Text>
              </View>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

export default function ExploreScreen() {
  const { colors } = useAppTheme();

  return (
    <PageShell title="استكشف السوق">
      <Pressable
        accessibilityRole="search"
        accessibilityLabel="ابحث في السوق"
        onPress={() => pushOnce(toAppHref('/search'))}
        style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, backgroundColor: colors.surface, borderRadius: radius.control, padding: spacing.lg, ...elevation.sm }}
      >
        <AppIcon name="search" size={20} color={colors.muted} />
        <Text style={{ color: colors.muted, ...typography.body }}>ابحث عن إعلان أو منتج أو خدمة أو متجر…</Text>
      </Pressable>
      <ExploreTrendingStrip />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: spacing.md }}>
        {items.map((item) => (
          <Pressable
            key={item.path}
            accessibilityRole="button"
            accessibilityLabel={item.title}
            accessibilityHint={item.description}
            onPress={() => pushOnce(toAppHref(item.path))}
            style={({ pressed }) => ({ width: '48.5%', backgroundColor: colors.surface, borderRadius: radius.card, padding: spacing.lg, gap: spacing.sm, alignItems: 'flex-start', opacity: pressed ? 0.85 : 1, ...elevation.md })}
          >
            <View style={{ width: 44, height: 44, borderRadius: 14, backgroundColor: colors.brandSoft, alignItems: 'center', justifyContent: 'center' }}>
              <AppIcon name={item.icon} size={22} color={colors.brand} />
            </View>
            <Text style={{ color: colors.ink, ...typography.bodyStrong }}>{item.title}</Text>
            <Text numberOfLines={2} style={{ color: colors.muted, ...typography.caption }}>{item.description}</Text>
          </Pressable>
        ))}
      </View>
    </PageShell>
  );
}
