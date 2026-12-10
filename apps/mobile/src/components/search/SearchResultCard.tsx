import { memo, useCallback, useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { AppText as Text } from '@/components/ui/AppText';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { AppIcon } from '@/components/Icons';
import { AppImage } from '@/components/AppImage';
import { Avatar } from '@/components/ui';
import { useAppTheme } from '@/theme/ThemeProvider';
import { formatMoney } from '@/lib/formatters';
import { formatRelativeTime } from '@/lib/date-format';
import { fontSizes, radius, spacing, typography, fontWeights } from '@/theme/tokens';
import { typeLabel } from '@/features/discovery/search-options';
import type { SearchResult } from '@/features/discovery/discovery.api';

/**
 * بطاقة نتيجة بحث — مصممة للمسح السريع (Haraj: الحكم على الإعلان في ثوانٍ):
 * صورة، عنوان، سعر بارز، مدينة + وقت نسبي، وبائع بـ Avatar الموحد مع ✓ التوثيق.
 * memo: تُعاد فقط عند تغيّر العنصر نفسه (لا عند الكتابة في حقل البحث).
 */
export const SearchResultCard = memo(function SearchResultCard({
  item,
  onOpen,
}: {
  item: SearchResult;
  onOpen: (item: SearchResult) => void;
}) {
  const { colors } = useAppTheme();
  const [imageFailed, setImageFailed] = useState(false);
  useEffect(() => setImageFailed(false), [item.image]);
  const handlePress = useCallback(() => onOpen(item), [item, onOpen]);
  const timeLabel = item.createdAt ? formatRelativeTime(item.createdAt, '') : '';
  const price = item.price ? formatMoney(item.price) : '';
  const rating = !price && item.rating > 0 ? item.rating.toFixed(1) : '';
  const summary = [item.title, typeLabel(item.type), price || (rating ? `التقييم ${rating} من 5` : ''),
    item.city, timeLabel, item.seller?.name, item.seller?.verified ? 'موثّق' : ''].filter(Boolean).join('، ');
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={summary}
      accessibilityHint="عرض تفاصيل النتيجة"
      onPress={handlePress}
      style={({ pressed }) => [styles.card, { backgroundColor: colors.surface }, pressed && { opacity: 0.7 }]}
    >
      <View style={[styles.imageFrame, { backgroundColor: colors.surfaceSecondary }]}>
        {item.image && !imageFailed ? (
          <AppImage
            uri={item.image}
            variant="list"
            style={styles.image}
            resizeMode="cover"
            accessibilityLabel={`صورة ${item.title}`}
            onError={() => setImageFailed(true)}
          />
        ) : (
          <View style={styles.imagePlaceholder}>
            <Text style={[styles.imagePlaceholderText, { color: colors.muted }]}>بدون صورة</Text>
          </View>
        )}
      </View>
      <View style={styles.body}>
        <Text style={[styles.price, { color: colors.brand }]}>
          {price || (rating ? `★ ${rating}` : (item.type === 'store' ? 'بلا تقييمات' : 'السعر غير مذكور'))}
        </Text>
        <Text style={[styles.title, { color: colors.ink }]} numberOfLines={2}>
          {item.title}
        </Text>
        <View style={styles.metaRow}>
          <AppIcon name="pin" size={14} color={colors.muted} />
          <Text style={[styles.metaText, { color: colors.muted }]} numberOfLines={1}>
            {item.city || 'الموقع غير محدد'}
            {timeLabel ? ` · ${timeLabel}` : ''}
          </Text>
          <View style={[styles.typeBadge, { backgroundColor: colors.brandSoft }]}>
            <Text style={[styles.typeBadgeText, { color: colors.brandOnSoft }]}>{typeLabel(item.type)}</Text>
          </View>
        </View>
        <View style={styles.sellerRow}>
          <Avatar name={item.seller?.name} size="xs" fallbackInitial="؟" />
          <Text style={[styles.sellerName, { color: colors.muted }]} numberOfLines={1}>
            {item.seller?.name || 'بائع'}
          </Text>
          {item.seller?.verified ? (
            <Text style={[styles.verified, { color: colors.success }]}>✓ موثّق</Text>
          ) : null}
        </View>
      </View>
      <AppIcon name="forward" size={20} color={colors.muted} />
    </Pressable>
  );
});

const styles = StyleSheet.create({
  card: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, borderRadius: radius.card, padding: spacing.md },
  imageFrame: { width: 92, height: 92, borderRadius: radius.button, overflow: 'hidden' },
  image: { width: '100%', height: '100%' },
  imagePlaceholder: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  imagePlaceholderText: { fontSize: fontSizes[12] },
  body: { flex: 1, minWidth: 0, alignItems: 'flex-start', gap: spacing.xs },
  price: { ...typography.bodyStrong, textAlign: 'right', fontWeight: fontWeights.bold },
  title: { ...typography.body, textAlign: 'right' },
  metaRow: { width: '100%', flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  metaText: { fontSize: fontSizes[12], flexShrink: 1 },
  typeBadge: { borderRadius: radius.pill, paddingHorizontal: spacing.sm, paddingVertical: 2 },
  typeBadgeText: { fontSize: fontSizes[12], fontWeight: fontWeights.bold },
  sellerRow: { width: '100%', flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  sellerName: { fontSize: fontSizes[12], flexShrink: 1 },
  verified: { fontSize: fontSizes[12], fontWeight: fontWeights.bold },
});
