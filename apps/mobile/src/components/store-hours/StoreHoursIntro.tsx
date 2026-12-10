import { StyleSheet, View } from 'react-native';
import { AccountGlyph } from '@/components/account/AccountVisuals';
import { AppText as Text } from '@/components/ui/AppText';
import { SectionCard, SectionHeader } from '@/components/ui';
import { spacing } from '@/theme/tokens';

export function StoreHoursIntro({ storeName }: { storeName: string }) {
  return (
    <SectionCard>
      <View style={styles.row}>
        <AccountGlyph icon="time" tone="electronics" />
        <View style={styles.copy}>
          <SectionHeader title={storeName} subtitle="جدول الدوام الأسبوعي" />
        </View>
      </View>
      <Text tone="muted" size={14}>تُستخدم هذه الساعات لعرض حالة «مفتوح الآن» للزوار عند توفر البيانات. اترك اليوم مغلقًا إذا لم يكن هناك دوام.</Text>
    </SectionCard>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  copy: { flex: 1, minWidth: 0 },
});
