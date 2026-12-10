import { ScrollView, StyleSheet } from 'react-native';
import { AppText as Text } from '@/components/ui/AppText';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { useAppTheme } from '@/theme/ThemeProvider';
import { fontSizes, radius, spacing, fontWeights } from '@/theme/tokens';
import { sorts } from '@/features/discovery/search-options';

export type SortValue = (typeof sorts)[number]['value'];

/**
 * شريط ترتيب ظاهر فوق النتائج (OLX/Haraj: الفرز أداة مألوفة لا تُدفن في لوحة
 * متقدمة). اختيار قيمة يعيد البحث فورًا من الشاشة المضيفة.
 */
export function SortBar({ value, onChange }: { value: SortValue; onChange: (value: SortValue) => void }) {
  const { colors } = useAppTheme();
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row}>
      {sorts.map((entry) => {
        const selected = entry.value === value;
        return (
          <Pressable
            key={entry.value}
            accessibilityRole="button"
            accessibilityLabel={`ترتيب: ${entry.label}`}
            accessibilityState={{ selected }}
            onPress={() => onChange(entry.value)}
            style={({ pressed }) => [
              styles.chip,
              { backgroundColor: selected ? colors.brand : colors.surface, borderColor: selected ? colors.brand : colors.border },
              pressed && { opacity: 0.7 },
            ]}
          >
            <Text style={[styles.chipText, { color: selected ? colors.onBrand : colors.ink }]}>{entry.label}</Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  row: { gap: spacing.sm, paddingBottom: spacing.xs },
  chip: { minHeight: 44, justifyContent: 'center', paddingHorizontal: spacing.md, borderRadius: radius.pill, borderWidth: 1 },
  chipText: { fontSize: fontSizes[13], fontWeight: fontWeights.bold },
});
