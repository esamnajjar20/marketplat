import { Children, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { AppText as Text } from '@/components/ui/AppText';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { AppIcon, type GlyphName } from '@/components/Icons';
import { categoryTone } from '@/components/CategoryIcon';
import { SectionCard, SectionHeader } from '@/components/ui';
import { useAppTheme } from '@/theme/ThemeProvider';
import { radius, sizes, spacing, typography, ux } from '@/theme/tokens';

export type SettingsTile = 'account' | 'notification' | 'storage' | 'help' | 'information';

const TILE_SLUGS: Record<SettingsTile, string> = {
  account: 'books-education',
  notification: 'electronics',
  storage: 'furniture',
  help: 'phones',
  information: 'other',
};

export function SettingsGlyph({ icon, tile, destructive = false }: {
  icon: GlyphName;
  tile: SettingsTile;
  destructive?: boolean;
}) {
  const { colors } = useAppTheme();
  const tone = categoryTone(TILE_SLUGS[tile]);
  return (
    <View accessible={false} importantForAccessibility="no-hide-descendants" style={[styles.glyph, { backgroundColor: destructive ? colors.dangerSoft : tone.bg }]}>
      <AppIcon name={icon} size={20} color={destructive ? colors.dangerText : tone.fg} />
    </View>
  );
}

export function SettingsRow({ title, description, icon, tile = 'information', onPress, destructive = false, expanded, action = false }: {
  title: string;
  description?: string;
  icon: GlyphName;
  tile?: SettingsTile;
  onPress: () => void;
  destructive?: boolean;
  expanded?: boolean;
  action?: boolean;
}) {
  const { colors } = useAppTheme();
  const trailingIcon = expanded === undefined ? 'forward' : expanded ? 'chevronUp' : 'chevronDown';
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={description ? `${title}. ${description}` : title}
      accessibilityState={expanded === undefined ? undefined : { expanded }}
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && { opacity: ux.pressedOpacity }]}
    >
      <SettingsGlyph icon={icon} tile={tile} destructive={destructive} />
      <View style={styles.textCol}>
        <Text style={[styles.title, { color: destructive ? colors.dangerText : colors.ink }]}>{title}</Text>
        {description ? <Text tone="muted" size={12}>{description}</Text> : null}
      </View>
      {action ? null : <AppIcon name={trailingIcon} size={18} color={colors.muted} />}
    </Pressable>
  );
}

export function SettingsGroup({ title, subtitle, children }: { title: string; subtitle?: string; children: ReactNode }) {
  const { colors } = useAppTheme();
  const rows = Children.toArray(children);
  return (
    <View style={styles.group}>
      <SectionHeader title={title} subtitle={subtitle} />
      <SectionCard style={styles.groupCard}>
        {rows.map((row, index) => (
          <View key={index}>
            {index > 0 ? <View style={[styles.separator, { backgroundColor: colors.border }]} /> : null}
            {row}
          </View>
        ))}
      </SectionCard>
    </View>
  );
}

const styles = StyleSheet.create({
  group: { gap: spacing.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: sizes.touchTarget, paddingVertical: spacing.sm },
  glyph: { width: sizes.touchTarget, height: sizes.touchTarget, borderRadius: radius.control, alignItems: 'center', justifyContent: 'center' },
  textCol: { flex: 1, minWidth: 0, gap: spacing.xxs },
  title: { textAlign: 'right', ...typography.bodyStrong },
  groupCard: { paddingVertical: spacing.xxs, gap: 0 },
  separator: { height: StyleSheet.hairlineWidth, marginStart: sizes.touchTarget + spacing.md },
});
