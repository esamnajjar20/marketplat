import { memo, useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { CategoryIcon } from '@/components/CategoryIcon';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { AppText as Text } from '@/components/ui/AppText';
import { SectionHeader } from '@/components/ui';
import { fetchPublicCategories } from '@/features/categories/categories.api';
import { useAsyncResource } from '@/hooks/useAsyncResource';
import { pushOnce } from '@/lib/navigation';
import { useAppTheme } from '@/theme/ThemeProvider';
import { fontSizes, fontWeights, radius, spacing, ux, type ColorPalette } from '@/theme/tokens';

/** عدد التصنيفات الظاهرة في الشبكة (صفان × 3، و«الكل» يقود للقائمة الكاملة). */
const GRID_TAKE = 8;

/**
 * شبكة «تصفح حسب التصنيف»: صفحات الاكتشاف في OLX/dubizzle/Haraj كلها
 * category-first — شبكة تصنيفات مرئية بأيقونات قبل أي قسم آخر.
 * تستخدم CategoryIcon (ألوان categoryTones الباستيل) كما في شريط الرئيسية.
 * تختفي عند التعذّر أو غياب البيانات حتى لا تعطّل الصفحة.
 */
export const ExploreCategoryGrid = memo(function ExploreCategoryGrid() {
  const { colors } = useAppTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const { data } = useAsyncResource(async () => fetchPublicCategories(), {
    key: 'explore-category-grid',
    tag: 'public-categories',
    mapError: () => 'تعذر تحميل التصنيفات.',
  });
  const categories = useMemo(() => (data ?? []).slice(0, GRID_TAKE), [data]);
  if (categories.length === 0) return null;
  return (
    <View style={styles.block}>
      <SectionHeader
        title="تصفح حسب التصنيف"
        subtitle="أسرع طريق لما تحتاجه"
        actionLabel="عرض الكل"
        onAction={() => pushOnce('/categories')}
      />
      <View style={styles.grid}>
        {categories.map((category) => (
          <Pressable
            key={category.id}
            accessibilityRole="button"
            accessibilityLabel={category.nameAr || category.name}
            onPress={() => pushOnce({ pathname: '/categories/[id]', params: { id: category.id } })}
            style={({ pressed }) => [styles.cell, pressed && styles.pressed]}
          >
            <CategoryIcon slug={category.slug} size={52} />
            <Text numberOfLines={1} style={styles.label}>{category.nameAr || category.name}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
});

const createStyles = (colors: ColorPalette) => StyleSheet.create({
  pressed: { opacity: ux.pressedOpacity },
  block: { gap: spacing.sm },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    rowGap: spacing.md,
  },
  cell: {
    width: '31.5%',
    alignItems: 'center',
    gap: spacing.xs,
    paddingVertical: spacing.sm,
    borderRadius: radius.md,
  },
  label: {
    color: colors.ink,
    fontSize: fontSizes[12],
    fontWeight: fontWeights.medium,
    textAlign: 'center',
  },
});
