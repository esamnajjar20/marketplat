import { StyleSheet, View } from 'react-native';
import { AppIcon } from '@/components/Icons';
import { AppText as Text, Avatar, Badge, SectionCard, SectionHeader } from '@/components/ui';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import type { AdDetail } from '@/features/ads/ads.api';
import { formatNumber } from '@/lib/formatters';
import { isAllowedMediaUrl } from '@/lib/safe-media-url';
import { useAppTheme } from '@/theme/ThemeProvider';
import { radius, spacing, ux } from '@/theme/tokens';
import { getSellerRating } from './presentation';

export function AdSellerCard({ ad, isOwner, onProfile }: { ad: AdDetail; isOwner: boolean; onProfile?: () => void }) {
  const { colors } = useAppTheme();
  const name = ad.user?.name?.trim() || 'بائع على سوق غزة';
  const city = ad.user?.city?.trim();
  const store = ad.store?.name?.trim();
  const verified = ad.sellerProfile?.verified === true;
  const rating = getSellerRating(ad.sellerProfile?.averageRating, ad.sellerProfile?.totalRatings);
  const identity = (
    <>
      <Avatar name={name} uri={isAllowedMediaUrl(ad.user?.avatarUrl) ? ad.user?.avatarUrl : null} size="lg" />
      <View style={styles.identity}>
        <Text tone="ink" strong size={16}>{name}</Text>
        {store ? <Text tone="ink" size={13}>{store}</Text> : null}
        {city ? <Text tone="muted" size={13}>{city}</Text> : null}
        {onProfile ? <Text tone="brand" strong size={13}>عرض الملف الشخصي</Text> : null}
      </View>
      {onProfile ? <View importantForAccessibility="no-hide-descendants"><AppIcon name="forward" color={colors.brand} size={20} /></View> : null}
    </>
  );
  return (
    <SectionCard>
      <SectionHeader title={isOwner ? 'معلومات البائع · أنت' : 'معلومات البائع'} />
      {onProfile ? (
        <Pressable accessibilityRole="button" accessibilityLabel={['عرض الملف الشخصي', name, store, city].filter(Boolean).join('، ')}
          onPress={onProfile} style={({ pressed }) => [styles.identityRow, { backgroundColor: colors.surfaceSecondary }, pressed && styles.pressed]}>
          {identity}
        </Pressable>
      ) : <View style={[styles.identityRow, { backgroundColor: colors.surfaceSecondary }]}>{identity}</View>}
      {verified || rating ? (
        <View style={styles.signals}>
          {verified ? <Badge label="بائع موثّق" tone="success" /> : null}
          {rating ? <Badge label={`تقييم البائع: ${formatNumber(rating.average, 1)} من ٥ · ${formatNumber(rating.total)} تقييم`} tone="muted" /> : null}
        </View>
      ) : null}
      {!isOwner && onProfile ? <Text tone="muted" size={13}>راسل البائع داخل التطبيق للاتفاق على التفاصيل.</Text> : null}
    </SectionCard>
  );
}

const styles = StyleSheet.create({
  identityRow: { direction: 'rtl', flexDirection: 'row', alignItems: 'center', gap: spacing.md, borderRadius: radius.control, padding: spacing.md },
  identity: { flex: 1, minWidth: 0, gap: spacing.xxs },
  signals: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  pressed: { opacity: ux.pressedOpacity },
});
