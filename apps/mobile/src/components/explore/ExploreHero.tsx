import { memo, useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { AppIcon } from '@/components/Icons';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { AppText as Text } from '@/components/ui/AppText';
import { pushOnce } from '@/lib/navigation';
import { toAppHref } from '@/lib/typed-navigation';
import { useAppTheme } from '@/theme/ThemeProvider';
import { elevation, fontSizes, fontWeights, radius, spacing, ux, type ColorPalette } from '@/theme/tokens';

/**
 * ترويسة الاستكشاف: امتداد بصري لترويسة الرئيسية (الدفعة الأولى) بنفس لغة
 * الشريط brandSoft الممتد طرف-لطرف والبحث بحبة واحدة، لكن بصيغة أخف
 * (بلا ترحيب شخصي ولا دعوة بيع — هنا وظيفة الصفحة التصفح).
 * ملاحظة: تكرار تنسيق الشريط هنا متعمد؛ استخراج PageBand مشترك مقترح للمنسّق.
 */
export const ExploreHero = memo(function ExploreHero() {
  const { colors } = useAppTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  return (
    <View style={styles.band}>
      <View style={styles.titleBlock}>
        <Text style={styles.title}>استكشف السوق</Text>
        <Text style={styles.subtitle}>كل الإعلانات والمنتجات والخدمات والمتاجر في مكان واحد</Text>
      </View>
      <Pressable
        accessibilityRole="search"
        accessibilityLabel="ابحث في السوق"
        onPress={() => pushOnce(toAppHref('/search'))}
        style={({ pressed }) => [styles.searchPill, pressed && styles.pressed]}
      >
        <AppIcon name="search" size={20} color={colors.muted} />
        <Text style={styles.searchPlaceholder}>ابحث عن إعلان أو منتج أو خدمة أو متجر…</Text>
      </Pressable>
    </View>
  );
});

const createStyles = (colors: ColorPalette) => StyleSheet.create({
  pressed: { opacity: ux.pressedOpacity },
  band: {
    backgroundColor: colors.brandSoft,
    marginHorizontal: -spacing.lg,
    marginTop: -spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.lg,
    borderBottomLeftRadius: radius.hero,
    borderBottomRightRadius: radius.hero,
    gap: spacing.md,
  },
  titleBlock: { gap: spacing.xxs },
  title: {
    color: colors.ink,
    fontSize: fontSizes[20],
    fontWeight: fontWeights.bold,
    textAlign: 'right',
  },
  subtitle: {
    color: colors.brandOnSoft,
    fontSize: fontSizes[13],
    textAlign: 'right',
  },
  searchPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    backgroundColor: colors.surface,
    borderRadius: radius.pill,
    paddingHorizontal: spacing.md,
    minHeight: 52,
    ...elevation.md,
  },
  searchPlaceholder: {
    flex: 1,
    color: colors.muted,
    fontSize: fontSizes[15],
    textAlign: 'right',
  },
});
