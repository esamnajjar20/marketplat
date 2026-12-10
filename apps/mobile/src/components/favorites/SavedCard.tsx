import { memo, useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { AppImage } from '@/components/AppImage';
import { AppIcon, type GlyphName } from '@/components/Icons';
import { AppText as Text } from '@/components/ui/AppText';
import { Avatar, Badge, Spinner } from '@/components/ui';
import { useAppTheme } from '@/theme/ThemeProvider';
import { radius, sizes, spacing, ux, type ColorPalette } from '@/theme/tokens';

export const SavedCard = memo(function SavedCard({
  title,
  price,
  meta,
  imageUri,
  icon,
  isStore,
  negotiable,
  removing,
  removalLocked,
  onOpen,
  onRemove,
}: {
  title: string;
  price?: string;
  meta?: string;
  imageUri?: string | null;
  icon: GlyphName;
  isStore?: boolean;
  negotiable?: boolean;
  removing: boolean;
  removalLocked: boolean;
  onOpen: () => void;
  onRemove: () => void;
}) {
  const { colors } = useAppTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const placeholder = (
    <View style={styles.placeholder}>
      <AppIcon name={icon} size={28} color={colors.brandOnSoft} />
    </View>
  );
  return (
    <View style={styles.card}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={[title, price, meta, negotiable ? 'قابل للتفاوض' : null]
          .filter(Boolean)
          .join('، ')}
        onPress={onOpen}
        style={({ pressed }) => [styles.main, pressed && styles.pressed]}
      >
        <View
          style={styles.media}
          accessible={false}
          importantForAccessibility="no-hide-descendants"
        >
          {isStore ? (
            <View style={styles.placeholder}>
              <Avatar name={title} uri={imageUri} size="lg" />
            </View>
          ) : imageUri ? (
            <AppImage
              uri={imageUri}
              variant="list"
              style={StyleSheet.absoluteFill}
              fallback={placeholder}
            />
          ) : (
            placeholder
          )}
        </View>
        <View style={styles.body}>
          <Text tone="ink" strong size={15}>
            {title}
          </Text>
          {price ? (
            <Text tone="brand" strong size={14}>
              {price}
            </Text>
          ) : null}
          {meta ? (
            <Text tone="muted" size={12}>
              {meta}
            </Text>
          ) : null}
          {negotiable ? (
            <View style={styles.badge}>
              <Badge tone="accent" label="قابل للتفاوض" />
            </View>
          ) : null}
        </View>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`إزالة ${title} من المفضلة`}
        accessibilityState={{ busy: removing, disabled: removalLocked }}
        onPress={onRemove}
        disabled={removalLocked}
        style={({ pressed }) => [
          styles.remove,
          pressed && styles.pressed,
          removalLocked && !removing && styles.disabled,
        ]}
      >
        {removing ? (
          <Spinner />
        ) : (
          <AppIcon name="favoriteActive" size={20} color={colors.dangerText} />
        )}
      </Pressable>
    </View>
  );
});

function createStyles(colors: ColorPalette) {
  return StyleSheet.create({
    card: {
      flex: 1,
      minWidth: 0,
      position: 'relative',
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: radius.card,
      backgroundColor: colors.surface,
      overflow: 'hidden',
    },
    main: { flex: 1 },
    media: {
      width: '100%',
      aspectRatio: 1.5,
      maxHeight: 224,
      backgroundColor: colors.surfaceSecondary,
    },
    placeholder: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.brandSoft,
    },
    body: { gap: spacing.xs, padding: spacing.md },
    badge: { alignSelf: 'flex-start' },
    remove: {
      position: 'absolute',
      top: spacing.sm,
      end: spacing.sm,
      minHeight: sizes.touchTarget,
      minWidth: sizes.touchTarget,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.borderStrong,
      borderRadius: radius.pill,
    },
    pressed: { opacity: ux.pressedOpacity },
    disabled: { opacity: ux.disabledOpacity },
  });
}
