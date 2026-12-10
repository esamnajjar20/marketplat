import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { AppIcon, type GlyphName } from '@/components/Icons';
import { AppText as Text } from '@/components/ui/AppText';
import { useAppTheme } from '@/theme/ThemeProvider';
import { categoryTones, radius, sizes, spacing } from '@/theme/tokens';

export function AccountGlyph({ icon, tone = 'fallback', large = false }: { icon: GlyphName; tone?: string; large?: boolean }) {
  const { colors, isDark } = useAppTheme();
  const tint = categoryTones[tone] ?? categoryTones.fallback;
  return (
    <View accessible={false} importantForAccessibility="no-hide-descendants" style={[
      styles.glyph,
      large && styles.largeGlyph,
      { backgroundColor: isDark ? colors.brandSoft : tint.bg },
    ]}>
      <AppIcon name={icon} size={large ? 28 : 20} color={isDark ? tint.bg : tint.fg} />
    </View>
  );
}

export function AccountActionRow({ title, description, accessibilityLabel, icon, onPress, expanded, last = false }: {
  title: string;
  description?: string;
  accessibilityLabel?: string;
  icon?: ReactNode;
  onPress: () => void;
  expanded?: boolean;
  last?: boolean;
}) {
  const { colors } = useAppTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? (description ? `${title}. ${description}` : title)}
      accessibilityState={expanded === undefined ? undefined : { expanded }}
      onPress={onPress}
      style={({ pressed }) => [styles.row, {
        backgroundColor: pressed ? colors.brandSoft : colors.surface,
        borderBottomColor: colors.border,
        borderBottomWidth: last ? 0 : StyleSheet.hairlineWidth,
      }]}
    >
      {icon}
      <View style={styles.rowCopy}>
        <Text tone="ink" strong size={15}>{title}</Text>
        {description ? <Text tone="muted" size={13}>{description}</Text> : null}
      </View>
      <AppIcon name={expanded === undefined ? 'forward' : expanded ? 'chevronUp' : 'chevronDown'} color={colors.muted} size={18} />
    </Pressable>
  );
}


const styles = StyleSheet.create({
  glyph: { width: 42, height: 42, borderRadius: radius.control, alignItems: 'center', justifyContent: 'center' },
  largeGlyph: { width: 58, height: 58, borderRadius: radius.card },
  row: { minHeight: sizes.touchTarget, flexDirection: 'row', alignItems: 'center', gap: spacing.md, padding: spacing.md },
  rowCopy: { flex: 1, minWidth: 0, gap: spacing.xxs },
});
