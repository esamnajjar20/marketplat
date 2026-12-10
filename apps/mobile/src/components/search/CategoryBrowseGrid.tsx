import { StyleSheet, View } from 'react-native';
import { AppText as Text } from '@/components/ui/AppText';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { CategoryIcon } from '@/components/CategoryIcon';
import { SectionHeader } from '@/components/ui';
import { useAppTheme } from '@/theme/ThemeProvider';
import { fontSizes, spacing } from '@/theme/tokens';
import type { PublicCategory } from '@/features/categories/categories.api';

/**
 * شبكة «تصفّح حسب التصنيف» في الحالة الخاملة (نمط OLX/Haraj: دعوة للاستكشاف
 * قبل الكتابة). بلاطات باستيل من categoryTones عبر CategoryIcon الموحد؛
 * الضغط على تصنيف يبدأ بحث إعلانات عليه مباشرة.
 */
export function CategoryBrowseGrid({
  categories,
  onSelect,
}: {
  categories: PublicCategory[];
  onSelect: (category: PublicCategory) => void;
}) {
  const { colors } = useAppTheme();
  if (categories.length === 0) return null;
  return (
    <View style={styles.block}>
      <SectionHeader title="تصفّح حسب التصنيف" subtitle="ابدأ من تصنيف بدل الكتابة." />
      <View style={styles.grid}>
        {categories.map((category) => (
          <Pressable
            key={category.id}
            accessibilityRole="button"
            accessibilityLabel={`البحث في تصنيف ${category.nameAr || category.name}`}
            onPress={() => onSelect(category)}
            style={({ pressed }) => [styles.cell, pressed && { opacity: 0.7 }]}
          >
            <CategoryIcon slug={category.slug} size={52} />
            <Text numberOfLines={2} style={[styles.label, { color: colors.ink }]}>{category.nameAr || category.name}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  block: { gap: spacing.sm },
  grid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-start', rowGap: spacing.md },
  cell: { width: '25%', paddingHorizontal: spacing.xs, alignItems: 'center', gap: spacing.xs },
  label: { fontSize: fontSizes[12], textAlign: 'center' },
});
