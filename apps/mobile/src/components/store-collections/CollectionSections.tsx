import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { AccountGlyph } from '@/components/account/AccountVisuals';
import { Badge, SectionHeader } from '@/components/ui';
import { AppText as Text } from '@/components/ui/AppText';
import { useAppTheme } from '@/theme/ThemeProvider';
import { spacing } from '@/theme/tokens';

export function CollectionHeading({ title, description, active, productCount }: {
  title: string;
  description?: string | null;
  active?: boolean;
  productCount?: number;
}) {
  return (
    <View style={styles.section}>
      <View style={styles.row}>
        <AccountGlyph icon="product" tone="fashion" />
        <View style={styles.copy}>
          <SectionHeader title={title} subtitle={description || undefined} />
        </View>
      </View>
      {active !== undefined ? (
        <View style={styles.badges}>
          <Badge label={active ? 'ظاهرة للزوار' : 'مخفية'} tone={active ? 'success' : 'muted'} />
          {productCount !== undefined ? <Badge label={`المنتجات: ${productCount}`} tone="muted" /> : null}
        </View>
      ) : null}
    </View>
  );
}

export function CollectionSection({ title, children }: { title: string; children: ReactNode }) {
  const { colors } = useAppTheme();
  return (
    <View style={[styles.section, styles.divided, { borderTopColor: colors.border }]}>
      <Text accessibilityRole="header" tone="ink" strong size={15}>{title}</Text>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: spacing.sm },
  divided: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: spacing.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  copy: { flex: 1, minWidth: 0 },
  badges: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
});
