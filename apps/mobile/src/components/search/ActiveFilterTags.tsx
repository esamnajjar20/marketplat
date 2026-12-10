import { ScrollView, StyleSheet } from 'react-native';
import { AppText as Text } from '@/components/ui/AppText';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { AppIcon } from '@/components/Icons';
import { useAppTheme } from '@/theme/ThemeProvider';
import { fontSizes, radius, spacing, fontWeights } from '@/theme/tokens';
import type { ActiveFilterTag } from './active-filter-tags';

/**
 * شريط وسوم الفلاتر المطبّقة (نمط OLX: clear tags for selected filters):
 * كل وسم يعرض الفلتر ويزيله بعلامة ×، دون فتح لوحة الفلاتر المتقدمة.
 */
export function ActiveFilterTags({
  tags,
  onRemove,
}: {
  tags: ActiveFilterTag[];
  onRemove: (key: ActiveFilterTag['key']) => void;
}) {
  const { colors } = useAppTheme();
  if (tags.length === 0) return null;
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row}>
      {tags.map((tag) => (
        <Pressable
          key={tag.key}
          accessibilityRole="button"
          accessibilityLabel={`إزالة فلتر ${tag.label}`}
          onPress={() => onRemove(tag.key)}
          style={({ pressed }) => [styles.tag, { backgroundColor: colors.brandSoft, borderColor: colors.brandSoftActive }, pressed && { opacity: 0.6 }]}
        >
          <Text numberOfLines={1} style={[styles.tagText, { color: colors.brandOnSoft }]}>{tag.label}</Text>
          <AppIcon name="close" size={16} color={colors.brandOnSoft} />
        </Pressable>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  row: { gap: spacing.sm, paddingBottom: spacing.xs },
  tag: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, borderRadius: radius.pill, borderWidth: 1, paddingHorizontal: spacing.md, minHeight: 44, maxWidth: 240 },
  tagText: { fontSize: fontSizes[13], fontWeight: fontWeights.bold, flexShrink: 1 },
});
