import { AppImage } from '@/components/AppImage';
import { AppIcon } from '@/components/Icons';
import { AppText as Text } from '@/components/ui/AppText';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { useMemo, useState } from 'react';
import { StyleSheet, View, type ViewStyle } from 'react-native';
import { elevation, radius, sizes, spacing, typography, ux, type ColorPalette } from '@/theme/tokens';
import { useAppTheme } from '@/theme/ThemeProvider';
import { formatMoney } from '@/lib/formatters';
import { getProductPricing } from '@/features/commerce/product-pricing';

export type ProductCardData = {
  id: string;
  name: string;
  price?: number | string | null;
  discountPrice?: number | string | null;
  effectivePrice?: { price?: number | string | null; amount?: number | string | null; originalPrice?: number | string | null; discountPrice?: number | string | null; discountPercentage?: number | null; hasActivePromotion?: boolean } | null;
  images?: string[] | null;
  category?: { name?: string; nameAr?: string | null } | null;
  /** حالة التوفر — تُظهر شارة «نفد المخزون» / «كمية محدودة» عند تمريرها. */
  availability?: 'IN_STOCK' | 'LIMITED' | 'OUT_OF_STOCK' | null;
};

function priceLabel(value: unknown): string {
  if (value === null || value === undefined || value === '') return 'السعر عند التواصل';
  const amount = Number(value);
  return Number.isFinite(amount) ? formatMoney(amount) : 'السعر عند التواصل';
}

/** بطاقة منتج قابلة لإعادة الاستخدام — row أو grid — مُحسَّنة بصريًا */
export function ProductCard({
  product,
  layout = 'row',
  onPress,
  style,
}: {
  product: ProductCardData;
  layout?: 'row' | 'grid';
  onPress: () => void;
  style?: ViewStyle;
}) {
  const { colors } = useAppTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  // عند فشل تحميل الصورة يظهر العنصر البديل بدل مربع فارغ؛ يُصفَّر تلقائيًا عند تغيّر الرابط.
  const [failedUri, setFailedUri] = useState<string | null>(null);
  const image = Array.isArray(product.images)
    ? product.images.find((url) => typeof url === 'string' && /^https?:/i.test(url))
    : undefined;
  const pricing = getProductPricing(product);
  const amount = pricing.currentPrice;
  const grid = layout === 'grid';
  const hasDiscount = pricing.hasDiscount;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`عرض المنتج ${product.name}`}
      onPress={onPress}
      style={({ pressed }) => [
        grid ? styles.gridCard : styles.rowCard,
        pressed && styles.pressed,
        style,
      ]}
    >
      {image && failedUri !== image ? (
        <AppImage
          uri={image}
          variant="list"
          style={grid ? styles.gridImage : styles.rowImage}
          resizeMode="cover"
          onError={() => setFailedUri(image)}
        />
      ) : (
        <View style={[grid ? styles.gridImage : styles.rowImage, styles.placeholder]}>
          <AppIcon name="product" size={26} color={colors.brandOnSoft} />
        </View>
      )}
      <View style={grid ? styles.gridBody : styles.rowBody}>
        <Text numberOfLines={2} style={styles.name}>
          {product.name}
        </Text>
        {product.category?.nameAr || product.category?.name ? (
          <Text numberOfLines={1} style={styles.category}>
            {product.category.nameAr || product.category.name}
          </Text>
        ) : null}
        <View style={styles.priceRow}>
          <Text style={styles.price}>{priceLabel(amount)}</Text>
          {hasDiscount ? (
            <View style={styles.discountBadge}>
              <Text style={styles.discountText}>خصم</Text>
            </View>
          ) : null}
          {product.availability === 'OUT_OF_STOCK' ? (
            <View style={styles.stockBadge}>
              <Text style={styles.stockBadgeText}>نفد المخزون</Text>
            </View>
          ) : product.availability === 'LIMITED' ? (
            <View style={styles.limitedBadge}>
              <Text style={styles.limitedBadgeText}>كمية محدودة</Text>
            </View>
          ) : null}
        </View>
      </View>
    </Pressable>
  );
}

function createStyles(palette: ColorPalette) {
  return StyleSheet.create({
  rowCard: {
    width: '100%',
    flexDirection: 'row',
    gap: spacing.md,
    padding: spacing.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: palette.border,
    borderRadius: radius.card,
    backgroundColor: palette.surface,
    ...elevation.sm,
  },
  gridCard: {
    width: 168,
    flexDirection: 'column',
    gap: spacing.sm,
    padding: spacing.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: palette.border,
    borderRadius: radius.card,
    backgroundColor: palette.surface,
    ...elevation.sm,
  },
  pressed: { opacity: ux.pressedOpacity, transform: [{ scale: 0.985 }] },
  rowImage: {
    width: sizes.cardImageRow,
    height: sizes.cardImageRow,
    borderRadius: radius.control,
    backgroundColor: palette.borderSubtle,
  },
  gridImage: {
    width: '100%',
    height: sizes.cardImageGrid,
    borderRadius: radius.control,
    backgroundColor: palette.borderSubtle,
  },
  placeholder: {
    backgroundColor: palette.brandSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowBody: { flex: 1, alignItems: 'flex-start', gap: spacing.xs, justifyContent: 'center' },
  gridBody: { alignItems: 'flex-start', gap: spacing.xs, paddingHorizontal: spacing.xxs, paddingBottom: spacing.xxs },
  name: {
    ...typography.bodyStrong,
    color: palette.ink,
    textAlign: 'right',
    width: '100%',
  },
  category: {
    ...typography.caption,
    color: palette.muted,
    textAlign: 'right',
    width: '100%',
  },
  priceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginTop: spacing.xxs,
  },
  price: {
    ...typography.price,
    color: palette.brand,
    textAlign: 'right',
  },
  discountBadge: {
    backgroundColor: palette.accentSoft,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
  },
  discountText: {
    ...typography.overline,
    color: palette.accent,
  },
  stockBadge: {
    backgroundColor: palette.dangerSoft,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
  },
  stockBadgeText: {
    ...typography.overline,
    color: palette.dangerText,
  },
  limitedBadge: {
    backgroundColor: palette.warningSoft,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
  },
  limitedBadgeText: {
    ...typography.overline,
    color: palette.warningText,
  },
});
}
