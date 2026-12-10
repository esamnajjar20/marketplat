import { StyleSheet, View } from 'react-native';
import { AppText, Avatar, SectionCard } from '@/components/ui';
import { spacing } from '@/theme/tokens';

export function SettingsAccountSummary({ name, email, avatarUrl }: {
  name?: string;
  email?: string;
  avatarUrl?: string | null;
}) {
  return (
    <SectionCard>
      <View style={styles.row}>
        <Avatar name={name} uri={avatarUrl} size="md" />
        <View style={styles.text}>
          <AppText tone="brand" size={12} strong>الحساب الحالي</AppText>
          <AppText tone="ink" size={17} strong>{name?.trim() || 'حسابي'}</AppText>
          {email ? <AppText tone="muted" size={13} selectable>{email}</AppText> : null}
        </View>
      </View>
    </SectionCard>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  text: { flex: 1, minWidth: 0, gap: spacing.xxs },
});
