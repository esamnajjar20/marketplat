import { memo, useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import type { NotificationCategory } from '@marketplat/contracts';
import type { AppNotification } from '@/features/messaging/messaging.api';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { AccountGlyph } from '@/components/account/AccountVisuals';
import type { GlyphName } from '@/components/Icons';
import { AppText as Text } from '@/components/ui/AppText';
import { SectionHeader } from '@/components/ui';
import { formatRelativeTime } from '@/lib/date-format';
import { useAppTheme } from '@/theme/ThemeProvider';
import { radius, spacing, typography, ux, type ColorPalette } from '@/theme/tokens';
import type { NotificationGroup } from './notification-groups';

const groupLabels: Record<NotificationGroup, string> = { today: 'اليوم', yesterday: 'أمس', older: 'أقدم', undated: 'دون تاريخ مؤكد' };
const categoryTone: Record<NotificationCategory, string> = {
  messages: 'vehicles', favorites: 'fashion', stores: 'phones', services: 'electronics',
  orders: 'furniture', following: 'sports-hobbies', system: 'other', sales: 'books-education',
};

export const NotificationRow = memo(function NotificationRow({ item, group, read, icon, category, typeLabel, onOpen }: {
  item: AppNotification;
  group?: NotificationGroup;
  read: boolean;
  icon: GlyphName;
  category?: NotificationCategory;
  typeLabel?: string;
  onOpen: (item: AppNotification) => void;
}) {
  const { colors } = useAppTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const time = formatRelativeTime(item.createdAt, '');
  return (
    <View style={styles.cell}>
      {group ? <View style={styles.group}><SectionHeader title={groupLabels[group]} /></View> : null}
      <Pressable accessibilityRole="button"
        accessibilityLabel={[read ? 'مقروء' : 'غير مقروء', typeLabel, item.title, item.body, time].filter(Boolean).join('، ')}
        onPress={() => onOpen(item)} style={({ pressed }) => [styles.row, !read && styles.unread, pressed && styles.pressed]}>
        <AccountGlyph icon={icon} tone={category ? categoryTone[category] : 'other'} />
        <View style={styles.copy}>
          <View style={styles.meta}>
            {typeLabel ? <Text tone="muted" size={12}>{typeLabel}</Text> : null}
            {!read ? <Text size={12} strong style={styles.unreadLabel}>غير مقروء</Text> : null}
          </View>
          <Text tone="ink" size={15} strong={!read} style={styles.title}>{item.title}</Text>
          {item.body ? <Text tone="muted" size={13}>{item.body}</Text> : null}
          {time ? <Text tone="muted" size={12}>{time}</Text> : null}
        </View>
      </Pressable>
    </View>
  );
});

const createStyles = (colors: ColorPalette) => StyleSheet.create({
  cell: { gap: spacing.sm },
  group: { marginTop: spacing.md },
  row: {
    minHeight: 72, flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm,
    padding: spacing.md, backgroundColor: colors.surface, borderRadius: radius.card,
    borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border,
  },
  unread: { backgroundColor: colors.brandSoft, borderColor: colors.borderStrong },
  pressed: { opacity: ux.pressedOpacity },
  copy: { flex: 1, minWidth: 0, gap: spacing.xs },
  meta: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.xs },
  title: { lineHeight: typography.bodyStrong.lineHeight },
  unreadLabel: {
    alignSelf: 'flex-start', backgroundColor: colors.surface,
    paddingHorizontal: spacing.sm, paddingVertical: spacing.xxs, borderRadius: radius.pill, color: colors.brandOnSoft,
  },
});
