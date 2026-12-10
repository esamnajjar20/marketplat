import { StyleSheet, View } from 'react-native';
import { AppIcon } from '@/components/Icons';
import { AppImage } from '@/components/AppImage';
import { AppText as Text } from '@/components/ui/AppText';
import { SectionCard } from '@/components/ui';
import { isAllowedMediaUrl } from '@/lib/safe-media-url';
import { pushOnce } from '@/lib/navigation';
import { useAppTheme } from '@/theme/ThemeProvider';
import { categoryTones, radius, spacing } from '@/theme/tokens';
import type { getConversationContext } from './conversation-presentation';

export function ConversationContextCard({ context }: { context: NonNullable<ReturnType<typeof getConversationContext>> }) {
  const { colors } = useAppTheme();
  const tone = categoryTones.fallback;
  const { href, image, title, label } = context;
  return (
    <SectionCard
      style={styles.card}
      accessibilityLabel={href ? `عرض ${label}: ${title}` : undefined}
      onPress={href ? () => pushOnce(href) : undefined}
    >
      <View style={[styles.tile, { backgroundColor: tone.bg }]}>
        <AppIcon name="tag" size={18} color={tone.fg} />
        {isAllowedMediaUrl(image) ? <AppImage uri={image} variant="list" resizeMode="cover" style={StyleSheet.absoluteFill} /> : null}
      </View>
      <View style={styles.text}>
        <Text size={11} tone="muted" style={styles.copy}>بخصوص {label}</Text>
        <Text strong numberOfLines={1} style={styles.copy}>{title}</Text>
      </View>
      {href ? <AppIcon name="forward" size={18} color={colors.muted} /> : null}
    </SectionCard>
  );
}

const styles = StyleSheet.create({
  card: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginHorizontal: spacing.md, marginVertical: spacing.xs, padding: spacing.sm },
  tile: { width: 44, height: 44, borderRadius: radius.sm, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  text: { flex: 1, minWidth: 0 },
  copy: { textAlign: 'right' },
});
