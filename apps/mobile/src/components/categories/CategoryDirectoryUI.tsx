import { AppIcon } from '@/components/Icons';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { CategoryIcon } from '@/components/CategoryIcon';
import { AppText as Text } from '@/components/ui/AppText';
import { useAppTheme } from '@/theme/ThemeProvider';
import { layout, radius, sizes, spacing } from '@/theme/tokens';
import { StyleSheet, TextInput, View, useWindowDimensions } from 'react-native';
import { categoryName, type DirectoryItem } from './category-directory';

export function CategoryNameSearch({
  value,
  onChange,
}: {
  value: string;
  onChange: (query: string) => void;
}) {
  const { colors } = useAppTheme();
  return (
    <View
      style={[
        styles.search,
        { backgroundColor: colors.surface, borderColor: colors.controlBorder },
      ]}
    >
      <View accessible={false} importantForAccessibility="no-hide-descendants">
        <AppIcon name="search" size={20} color={colors.muted} />
      </View>
      <TextInput
        accessibilityLabel="ابحث باسم التصنيف"
        placeholder="ابحث باسم التصنيف"
        placeholderTextColor={colors.muted}
        value={value}
        onChangeText={onChange}
        returnKeyType="done"
        autoCorrect={false}
        style={[styles.input, { color: colors.ink }]}
      />
      {value ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="مسح البحث"
          onPress={() => onChange('')}
          style={styles.clear}
        >
          <AppIcon name="close" size={20} color={colors.muted} />
        </Pressable>
      ) : null}
    </View>
  );
}

export function CategoryGrid({
  items,
  onOpen,
}: {
  items: DirectoryItem[];
  onOpen: (id: string) => void;
}) {
  const { colors } = useAppTheme();
  const { width, fontScale } = useWindowDimensions();
  const available = (width - 2 * layout.pageHorizontal) / Math.max(1, fontScale);
  const tileWidth = available >= 344 ? '32%' : available >= 230 ? '49%' : '100%';
  return (
    <View style={styles.grid}>
      {items.map((item) => {
        const name = categoryName(item);
        const meta =
          item.parentName ??
          (item.childCount ? `تصنيفات فرعية: ${item.childCount.toLocaleString('ar')}` : undefined);
        return (
          <Pressable
            key={item.id}
            accessibilityRole="button"
            accessibilityLabel={meta ? `${name}، ${meta}` : name}
            onPress={() => onOpen(item.id)}
            style={({ pressed }) => [
              styles.tile,
              {
                width: tileWidth,
                borderColor: colors.border,
                backgroundColor: pressed ? colors.surfaceSecondary : colors.surface,
              },
            ]}
          >
            <View accessible={false} importantForAccessibility="no-hide-descendants">
              <CategoryIcon slug={item.slug} size={48} />
            </View>
            <Text tone="ink" strong size={13} style={styles.label}>
              {name}
            </Text>
            {meta ? (
              <Text tone="muted" size={12} style={styles.label}>
                {meta}
              </Text>
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  search: {
    minHeight: sizes.touchTarget,
    flexDirection: 'row',
    alignItems: 'center',
    paddingStart: spacing.md,
    paddingEnd: spacing.xs,
    gap: spacing.sm,
    borderWidth: 1,
    borderRadius: radius.control,
  },
  input: { flex: 1, minWidth: 0, minHeight: sizes.touchTarget, textAlign: 'right' },
  clear: {
    minWidth: sizes.touchTarget,
    minHeight: sizes.touchTarget,
    alignItems: 'center',
    justifyContent: 'center',
  },
  grid: { flexDirection: 'row', flexWrap: 'wrap', columnGap: '2%', rowGap: spacing.sm },
  tile: {
    minHeight: 106,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.sm,
    gap: spacing.xs,
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: radius.card,
  },
  label: { textAlign: 'center', alignSelf: 'stretch' },
});
