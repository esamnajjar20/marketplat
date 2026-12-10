import { AppText as Text } from '@/components/ui/AppText';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { useMemo } from 'react';
import { ScrollView, StyleSheet, View, type ViewStyle } from 'react-native';
import { fontSizes, radius, spacing, fontWeights, ux, type ColorPalette } from '@/theme/tokens';
import { useAppTheme } from '@/theme/ThemeProvider';

export type FilterTabOption<Key extends string = string> = {
  key: Key;
  label: string;
  disabled?: boolean;
};

/**
 * شريط فلاتر/تبويبات موحّد بنمط مقسّم (Segmented): حالة مختارة واضحة،
 * أدوار وصول tablist/tab، ومساحة لمس 44dp. يستبدل استخدام Badge كفلتر قابل للضغط.
 */
export function FilterTabs<Key extends string = string>({
  options,
  value,
  onChange,
  style,
  scrollable = false,
}: {
  options: FilterTabOption<Key>[];
  /** مفتاح الخيار المختار حاليًا. */
  value: Key;
  onChange: (key: Key) => void;
  style?: ViewStyle;
  /** للقوائم الطويلة من الخيارات: شريط أفقي قابل للتمرير بدل تقسيم العرض بالتساوي. */
  scrollable?: boolean;
}) {
  const { colors } = useAppTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const tabs = options.map((option) => {
    const selected = option.key === value;
    return (
      <Pressable
        key={option.key}
        accessibilityRole="tab"
        accessibilityLabel={option.label}
        accessibilityState={{ selected, disabled: !!option.disabled }}
        disabled={option.disabled}
        onPress={() => onChange(option.key)}
        style={({ pressed }) => [
          scrollable ? styles.tabScroll : styles.tab,
          selected && styles.tabSelected,
          option.disabled && styles.tabDisabled,
          pressed && !option.disabled && !selected ? { opacity: ux.pressedOpacity } : null,
        ]}
      >
        <Text maxFontSizeMultiplier={1.3} style={[styles.tabText, selected && styles.tabTextSelected]}>{option.label}</Text>
      </Pressable>
    );
  });
  if (scrollable) {
    return (
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        accessibilityRole="tablist"
        style={[styles.container, styles.scrollContainer, style]}
        contentContainerStyle={styles.scrollContent}
      >
        {tabs}
      </ScrollView>
    );
  }
  return (
    <View accessibilityRole="tablist" style={[styles.container, style]}>
      {tabs}
    </View>
  );
}

function createStyles(palette: ColorPalette) {
  return StyleSheet.create({
    container: {
      flexDirection: 'row',
      backgroundColor: palette.surfaceSecondary,
      borderRadius: radius.pill,
      padding: spacing.xxs,
      gap: spacing.xxs,
    },
    tab: {
      flex: 1,
      minHeight: 44,
      paddingHorizontal: spacing.md,
      borderRadius: radius.pill,
      alignItems: 'center',
      justifyContent: 'center',
    },
    tabScroll: {
      minHeight: 44,
      paddingHorizontal: spacing.lg,
      borderRadius: radius.pill,
      alignItems: 'center',
      justifyContent: 'center',
    },
    scrollContainer: {
      // ScrollView في react-native-web يتمدّد لملء الحاوية المرنة؛ نمنع ذلك
      // ليبقى بارتفاع محتواه (وإلا أصبح borderRadius الدائري شكلاً بيضاويًا ضخمًا).
      flexGrow: 0,
      flexShrink: 0,
    },
    scrollContent: {
      gap: spacing.xxs,
    },
    tabSelected: {
      backgroundColor: palette.brand,
    },
    tabDisabled: {
      opacity: ux.disabledOpacity,
    },
    tabText: {
      color: palette.ink,
      fontSize: fontSizes[13],
      fontWeight: fontWeights.bold,
      textAlign: 'center',
    },
    tabTextSelected: {
      color: palette.onBrand,
    },
  });
}
