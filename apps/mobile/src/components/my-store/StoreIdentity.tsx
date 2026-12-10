import { StyleSheet, View } from 'react-native';
import { AppText as Text } from '@/components/ui/AppText';
import { Avatar, Badge, PrimaryButton, SectionCard } from '@/components/ui';
import type { StoreSummary } from '@/features/commerce/commerce.api';
import { statusLabel } from '@/lib/status-labels';
import { statusTone } from '@/lib/status-tone';
import { spacing } from '@/theme/tokens';

export function StoreIdentity({ store, onPreview }: { store: StoreSummary; onPreview?: () => void }) {
  return (
    <SectionCard>
      <View style={styles.identity}>
        <Avatar uri={store.logoUrl} name={store.name} size="lg" />
        <View style={styles.copy}>
          <Text tone="ink" strong size={18} numberOfLines={2} style={styles.rtl}>{store.name}</Text>
          {store.city ? <Text tone="muted" numberOfLines={1} style={styles.rtl}>{store.city}</Text> : null}
          {store.status ? <View style={styles.status}><Badge label={statusLabel(store.status)} tone={statusTone('store', store.status)} /></View> : null}
        </View>
      </View>
      {onPreview ? <PrimaryButton label="معاينة صفحة المتجر" variant="secondary" onPress={onPreview} /> : null}
    </SectionCard>
  );
}
const styles = StyleSheet.create({
  identity: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  copy: { flex: 1, minWidth: 0, gap: spacing.xs },
  rtl: { textAlign: 'right' },
  status: { alignSelf: 'flex-start' },
});
