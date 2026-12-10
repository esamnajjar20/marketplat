import { StyleSheet, View } from 'react-native';
import { AppImage } from '@/components/AppImage';
import { AppIcon } from '@/components/Icons';
import { categoryTone } from '@/components/CategoryIcon';
import { AppText, Avatar, Badge } from '@/components/ui';
import { adPriceLabel } from '@/lib/ad-price';
import { formatNumber } from '@/lib/formatters';
import { useAppTheme } from '@/theme/ThemeProvider';
import { colors as lightColors, radius, spacing } from '@/theme/tokens';
import type { buildAdEditorPreview } from './preview-model';

export function AdEditorPreview({ preview, category, condition, publisher }: {
  preview: ReturnType<typeof buildAdEditorPreview>;
  category?: { label: string; slug: string };
  condition?: string;
  publisher?: { name: string; avatar?: string | null };
}) {
  const { colors } = useAppTheme();
  const tone = categoryTone(category?.slug);
  const coverFallback = (
    <View style={[styles.cover, styles.placeholder, { backgroundColor: tone.bg }]}>
      <AppIcon name="image" size={30} color={tone.fg} />
      <AppText strong size={13} style={{ color: lightColors.ink }}>
        {preview.cover ? 'تعذّر عرض صورة الغلاف' : 'لم تُضف صورة غلاف بعد'}
      </AppText>
    </View>
  );
  const priceLabel = preview.price.kind === 'invalid' ? 'راجع حقل السعر' : adPriceLabel(preview.price.kind === 'amount' ? preview.price.value : null);
  return (
    <View style={[styles.preview, { borderColor: colors.border, backgroundColor: colors.surfaceSecondary }]}>
      {preview.cover ? <AppImage uri={preview.cover} style={styles.cover} resizeMode="cover" accessibilityLabel="صورة غلاف الإعلان" fallback={coverFallback} /> : coverFallback}
      <View style={styles.body}>
        <AppText tone="brand" strong size={20}>{priceLabel}</AppText>
        <AppText tone="ink" strong size={17} accessibilityRole="header">{preview.title}</AppText>
        <View style={styles.facts}>
          {preview.city ? <Badge label={preview.city} tone="muted" /> : null}
          {category ? <Badge label={category.label} tone="muted" /> : null}
          {condition ? <Badge label={condition} tone="muted" /> : null}
          {preview.isNegotiable ? <Badge label="قابل للتفاوض" tone="brand" /> : null}
          {preview.imageCount > 0 ? <Badge label={`عدد الصور: ${formatNumber(preview.imageCount, 0)}`} tone="muted" /> : null}
        </View>
        {preview.description ? <AppText tone="ink" size={14} style={styles.description}>{preview.description}</AppText> : null}
        {publisher ? (
          <View style={styles.publisher}>
            <Avatar name={publisher.name} uri={publisher.avatar} size="sm" />
            <AppText tone="muted" size={13} style={styles.publisherName}>النشر باسم: {publisher.name}</AppText>
          </View>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  preview: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.card, overflow: 'hidden' },
  cover: { width: '100%', aspectRatio: 1.65 },
  placeholder: { justifyContent: 'center', alignItems: 'center', gap: spacing.sm },
  body: { padding: spacing.md, gap: spacing.sm },
  facts: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
  description: { lineHeight: 22 },
  publisher: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  publisherName: { flexShrink: 1 },
});
