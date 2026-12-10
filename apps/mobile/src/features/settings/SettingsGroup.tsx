import { Children, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { AppText as Text } from '@/components/ui/AppText';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { AppIcon } from '@/components/Icons';
import { SectionCard } from '@/components/ui';
import { useAppTheme } from '@/theme/ThemeProvider';
import { fontSizes, spacing, typography } from '@/theme/tokens';

/**
 * صف قائمة إعدادات بنمط iOS داخل مجموعة مجمّعة: بلاطة أيقونة (نفس مظهر
 * ListRow: brandSoft 52px) + عنوان ووصف + سهم تنقّل أو عنصر لاحق مخصص.
 * مخصص لشاشة الإعدادات؛ ListRow المشترك يبقى بطاقة منفصلة لبقية الشاشات.
 */
export function SettingsRow({
  title,
  description,
  glyph,
  onPress,
  right,
  destructive = false,
  expanded,
}: {
  title: string;
  description?: string;
  glyph?: ReactNode;
  onPress?: () => void;
  /** عنصر لاحق مخصص (مثل سهم طيّ)؛ إن غاب وكان الصف قابلًا للضغط يظهر سهم التنقل. */
  right?: ReactNode;
  /** نمط هدّام (تسجيل الخروج): العنوان بلون الخطر. */
  destructive?: boolean;
  /** حالة التوسيع لصفوف الطيّ (تُمرر إلى accessibilityState). */
  expanded?: boolean;
}) {
  const { colors } = useAppTheme();
  const content = (
    <View style={styles.inner}>
      {glyph ? <View style={[styles.glyph, { backgroundColor: colors.brandSoft }]}>{glyph}</View> : null}
      <View style={styles.textCol}>
        <Text style={[styles.title, { color: destructive ? colors.danger : colors.ink }]}>{title}</Text>
        {description ? <Text style={[styles.description, { color: colors.muted }]}>{description}</Text> : null}
      </View>
      {right ?? (onPress ? <AppIcon name="forward" size={20} color={colors.mutedSoft} /> : null)}
    </View>
  );
  if (onPress) {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={description ? `${title}. ${description}` : title}
        accessibilityState={expanded === undefined ? undefined : { expanded }}
        onPress={onPress}
        style={({ pressed }) => [pressed && { opacity: 0.6 }]}
      >
        {content}
      </Pressable>
    );
  }
  return content;
}

/**
 * مجموعة إعدادات مجمّعة بنمط iOS: بطاقة واحدة تحتوي الصفوف وتفصل بينها
 * بخطوط شعرية بدل بطاقات منفصلة متباعدة.
 */
export function SettingsGroup({ children, footer }: { children: ReactNode; footer?: string }) {
  const { colors } = useAppTheme();
  const rows = Children.toArray(children).filter(Boolean);
  return (
    <View style={{ gap: spacing.xs }}>
      <SectionCard style={styles.groupCard}>
        {rows.map((row, index) => (
          <View key={index}>
            {index > 0 ? <View style={[styles.separator, { backgroundColor: colors.border }]} /> : null}
            {row}
          </View>
        ))}
      </SectionCard>
      {footer ? <Text style={[styles.footer, { color: colors.muted }]}>{footer}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  inner: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: spacing.sm },
  glyph: { width: 52, height: 52, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  textCol: { flex: 1, gap: spacing.xs },
  title: { textAlign: 'right', ...typography.bodyStrong },
  description: { textAlign: 'right', ...typography.caption },
  groupCard: { paddingVertical: spacing.xs },
  separator: { height: StyleSheet.hairlineWidth, marginStart: 52 + spacing.md },
  footer: { textAlign: 'right', fontSize: fontSizes[12], paddingHorizontal: spacing.sm },
});
