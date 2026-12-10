import { useAppTheme } from '@/theme/ThemeProvider';
import { AppText as Text } from '@/components/ui/AppText';
import { View } from 'react-native';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { useMemo } from 'react';

import { pushOnce } from '@/lib/navigation';
import { toAppHref } from '@/lib/typed-navigation';
import { PageShell, SectionHeader } from '@/components/ui';
import { AppIcon, type GlyphName } from '@/components/Icons';
import { StyleSheet } from 'react-native';
import { elevation, fontSizes, fontWeights, radius, spacing, ux, type ColorPalette } from '@/theme/tokens';
import { ExploreHero } from '@/components/explore/ExploreHero';
import { ExploreCategoryGrid } from '@/components/explore/ExploreCategoryGrid';
import { ExploreTrendingStrip } from '@/components/explore/ExploreTrendingStrip';

type Destination = {
  title: string;
  description: string;
  path: string;
  icon: GlyphName;
  /** زوج باستيل من التوكنات (خلفية الدائرة/لون الأيقونة). */
  tone: 'brand' | 'accent' | 'info' | 'success' | 'warning';
};

/**
 * Keep mobile discovery aligned with frontend/lib/navigation.ts BROWSE_LINKS.
 * The web's home destination is intentionally excluded because it has its own
 * bottom-tab destination. Do not add account/workspace destinations here.
 */
const items: Destination[] = [
  { title: 'البحث', description: 'ابحث في الإعلانات والمنتجات والخدمات والمتاجر', path: '/search', icon: 'search', tone: 'brand' },
  { title: 'الإعلانات', description: 'تصفح الإعلانات المنشورة في السوق', path: '/ads', icon: 'ads', tone: 'brand' },
  { title: 'المنتجات', description: 'تصفح المنتجات المعروضة للبيع', path: '/products', icon: 'product', tone: 'accent' },
  { title: 'الخدمات', description: 'اكتشف الخدمات المتاحة', path: '/services', icon: 'service', tone: 'info' },
  { title: 'سوق الطلبات', description: 'اعرف ما يبحث عنه الآخرون وقدّم عرضك', path: '/requests', icon: 'clipboard', tone: 'warning' },
  { title: 'المتاجر', description: 'اكتشف المتاجر المحلية وتابعها', path: '/stores', icon: 'store', tone: 'brand' },
  { title: 'مقدمو الخدمة', description: 'اعثر على مقدم الخدمة المناسب', path: '/service-providers', icon: 'user', tone: 'info' },
  { title: 'أفضل البائعين', description: 'تعرّف على البائعين الأعلى ترتيبًا', path: '/sellers-ranking', icon: 'chart', tone: 'success' },
  { title: 'الرائج', description: 'الإعلانات والمنتجات والخدمات الرائجة الآن', path: '/trending', icon: 'star', tone: 'accent' },
  { title: 'مخصص لك', description: 'اقتراحات مبنية على اهتماماتك', path: '/for-you', icon: 'favorite', tone: 'warning' },
];

export default function ExploreScreen() {
  const { colors } = useAppTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const tonePair = (tone: Destination['tone']) =>
    tone === 'accent' ? { bg: colors.accentSoft, fg: colors.accent }
      : tone === 'info' ? { bg: colors.infoSoft, fg: colors.info }
        : tone === 'success' ? { bg: colors.successSoft, fg: colors.success }
          : tone === 'warning' ? { bg: colors.warningSoft, fg: colors.warning }
            : { bg: colors.brandSoft, fg: colors.brandOnSoft };

  return (
    <PageShell title="استكشف السوق">
      <ExploreHero />
      <ExploreCategoryGrid />
      <ExploreTrendingStrip />
      <View style={styles.destBlock}>
        <SectionHeader title="كل أقسام السوق" subtitle="وجهات التصفح الرئيسية" />
        <View style={styles.destGrid}>
          {items.map((item) => {
            const tone = tonePair(item.tone);
            return (
              <Pressable
                key={item.path}
                accessibilityRole="button"
                accessibilityLabel={item.title}
                accessibilityHint={item.description}
                onPress={() => pushOnce(toAppHref(item.path))}
                style={({ pressed }) => [styles.destTile, pressed && styles.pressed]}
              >
                <View style={[styles.destIconWrap, { backgroundColor: tone.bg }]}>
                  <AppIcon name={item.icon} size={20} color={tone.fg} />
                </View>
                <Text numberOfLines={1} style={styles.destTitle}>{item.title}</Text>
                <AppIcon name="forward" size={16} color={colors.mutedSoft} />
              </Pressable>
            );
          })}
        </View>
      </View>
    </PageShell>
  );
}

const createStyles = (colors: ColorPalette) => StyleSheet.create({
  pressed: { opacity: ux.pressedOpacity },
  destBlock: { gap: spacing.sm },
  destGrid: { gap: spacing.sm },
  destTile: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    paddingHorizontal: spacing.md,
    minHeight: 60,
    ...elevation.xs,
  },
  destIconWrap: {
    width: 40,
    height: 40,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  destTitle: {
    flex: 1,
    color: colors.ink,
    fontSize: fontSizes[15],
    fontWeight: fontWeights.semibold,
    textAlign: 'right',
  },
});
