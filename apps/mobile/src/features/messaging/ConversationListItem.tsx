import { AppText as Text } from '@/components/ui/AppText';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { memo, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import type { ConversationItem } from '@/features/messaging/messaging.api';
import { Avatar } from '@/components/ui/Avatar';
import { AppIcon } from '@/components/Icons';
import { isAllowedMediaUrl } from '@/lib/safe-media-url';
import { categoryTones, fontSizes, radius, sizes, spacing, typography, ux, type ColorPalette, fontWeights } from '@/theme/tokens';
import { useAppTheme } from '@/theme/ThemeProvider';

type ConversationListItemProps = {
  item: ConversationItem;
  currentUserId?: string;
  isOnline?: boolean;
  onPress: (conversationId: string) => void;
  onTogglePin?: (item: ConversationItem) => void;
  onToggleArchive?: (item: ConversationItem) => void;
  onToggleMute?: (item: ConversationItem) => void;
  busy?: boolean;
};

function getConversationPreview(conversation: ConversationItem): string {
  const message = conversation.lastMessage;
  if (!message) {
    const contextTitle = conversation.context?.title || conversation.ad?.title || conversation.serviceRequest?.listing?.title;
    return contextTitle ? `بخصوص: ${contextTitle}` : 'ابدأ المحادثة بإرسال رسالة.';
  }
  if (message.deletedAt) return 'تم حذف هذه الرسالة';
  if (message.body?.trim()) return message.body.trim();
  if (message.imageUrl) return 'صورة مرفقة';
  if (message.audioUrl) return 'رسالة صوتية';
  if (message.fileUrl) return 'ملف مرفق';
  return 'رسالة جديدة';
}

function formatConversationTime(value?: string): string {
  if (!value) return '';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  const now = new Date();
  const isToday = date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  return new Intl.DateTimeFormat('ar-PS', isToday
    ? { hour: '2-digit', minute: '2-digit' }
    : { day: 'numeric', month: 'short' }).format(date);
}

function ConversationListItemView({
  item,
  currentUserId,
  isOnline = false,
  onPress,
  onTogglePin,
  onToggleArchive,
  onToggleMute,
  busy = false,
}: ConversationListItemProps) {
  const other = item.buyerId === currentUserId ? item.seller : item.buyer;
  const unread = item.unreadCount ?? 0;
  const name = other?.name || 'مستخدم';
  const avatarUrl = isAllowedMediaUrl(other?.avatarUrl) ? other.avatarUrl : null;
  const pinned = Boolean(item.mySettings?.pinnedAt);
  const muted = Boolean(item.mySettings?.mutedUntil && Date.parse(item.mySettings.mutedUntil) > Date.now());
  const contextTitle = item.context?.title || item.ad?.title || item.serviceRequest?.listing?.title;
  const timeLabel = formatConversationTime(item.lastMessage?.createdAt || item.updatedAt);
  const preview = getConversationPreview(item);
  const accessibleName = [name, unread > 0 ? `غير مقروءة: ${unread}` : '',
    preview, item.lastMessage ? contextTitle : '', timeLabel, isOnline ? 'متصل الآن' : '',
    pinned ? 'مثبتة' : '', muted ? 'مكتومة' : ''].filter(Boolean).join('، ');
  const { colors } = useAppTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const [actionsOpen, setActionsOpen] = useState(false);

  return (
    <View style={[styles.cardShell, unread > 0 && styles.unread]}>
    <View style={styles.row}>
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibleName}
      accessibilityHint="فتح المحادثة"
      onPress={() => onPress(item.id)}
      style={({ pressed }) => [
        styles.card,
        pressed && styles.pressed,
      ]}
    >
      <View style={styles.avatarWrap}>
        <Avatar uri={avatarUrl} name={other?.name} size="md" fallbackInitial="؟" />
        {isOnline ? <View style={styles.onlineDot} accessible accessibilityRole="image" accessibilityLabel="متصل الآن" /> : null}
      </View>

      <View style={styles.cardBody}>
        <View style={styles.cardTop}>
          <Text style={[styles.name, unread > 0 && styles.nameUnread]} numberOfLines={1}>
            {name}
          </Text>
          <View style={styles.cardMeta}>
            {timeLabel ? <Text style={styles.time} numberOfLines={1}>{timeLabel}</Text> : null}
            {unread > 0 ? (
              <View style={styles.badge} accessibilityLabel={`${unread} رسائل غير مقروءة`}>
                <Text style={styles.badgeText}>{unread > 99 ? '99+' : unread}</Text>
              </View>
            ) : null}
          </View>
        </View>
        <Text style={[styles.preview, unread > 0 && styles.previewUnread]} numberOfLines={1}>
          {preview}
        </Text>
        {contextTitle || pinned || muted ? (
          <View style={styles.adHintRow}>
            {contextTitle ? <View style={styles.contextPill}>
              <AppIcon name="tag" size={12} color={categoryTones.fallback.fg} />
              <Text style={styles.adHint} numberOfLines={1}>{contextTitle}</Text>
            </View> : null}
            {pinned ? (
              <View style={styles.flagChip}>
                <Text style={styles.flagChipText}>مثبتة</Text>
              </View>
            ) : null}
            {muted ? (
              <View style={[styles.flagChip, styles.flagChipMuted]}>
                <Text style={[styles.flagChipText, styles.flagChipTextMuted]}>مكتومة</Text>
              </View>
            ) : null}
          </View>
        ) : null}
      </View>
    </Pressable>
    {onTogglePin || onToggleArchive || onToggleMute ? (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="خيارات المحادثة"
        accessibilityState={{ expanded: actionsOpen }}
        onPress={() => setActionsOpen(value => !value)}
        style={({ pressed }) => [styles.menuButton, pressed && styles.pressed]}
      >
        <AppIcon name="more" size={20} color={colors.muted} />
      </Pressable>
    ) : null}
    </View>
    {actionsOpen && (onTogglePin || onToggleArchive || onToggleMute) ? (
      <View style={styles.actions}>
        {onTogglePin ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={pinned ? 'إلغاء تثبيت المحادثة' : 'تثبيت المحادثة'}
            disabled={busy}
            onPress={() => { setActionsOpen(false); onTogglePin(item); }}
            style={({ pressed }) => [styles.action, pressed && styles.pressed]}
          >
            <Text style={styles.actionText}>{pinned ? 'إلغاء التثبيت' : 'تثبيت'}</Text>
          </Pressable>
        ) : null}
        {onToggleArchive ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={item.mySettings?.archivedAt ? 'إلغاء أرشفة المحادثة' : 'أرشفة المحادثة'}
            disabled={busy}
            onPress={() => { setActionsOpen(false); onToggleArchive(item); }}
            style={({ pressed }) => [styles.action, pressed && styles.pressed]}
          >
            <Text style={styles.actionText}>{item.mySettings?.archivedAt ? 'إلغاء الأرشفة' : 'أرشفة'}</Text>
          </Pressable>
        ) : null}
        {onToggleMute ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={muted ? 'تشغيل إشعارات المحادثة' : 'كتم المحادثة لمدة 8 ساعات'}
            disabled={busy}
            onPress={() => { setActionsOpen(false); onToggleMute(item); }}
            style={({ pressed }) => [styles.action, pressed && styles.pressed]}
          >
            <Text style={styles.actionText}>{muted ? 'تشغيل الإشعارات' : 'كتم 8 ساعات'}</Text>
          </Pressable>
        ) : null}
      </View>
    ) : null}
    </View>
  );
}

function createStyles(colors: ColorPalette) {
  return StyleSheet.create({
  cardShell: {
    backgroundColor: colors.surface,
    borderRadius: radius.card ?? radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    overflow: 'hidden',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  card: {
    flex: 1,
    flexDirection: 'row',
    gap: spacing.md,
    padding: spacing.md,
  },
  unread: {
    borderColor: colors.brandSoftActive ?? colors.borderStrong,
    backgroundColor: colors.brandSoft,
  },
  pressed: { opacity: ux.pressedOpacity },
  avatarWrap: { width: sizes.avatarMd, height: sizes.avatarMd },
  onlineDot: {
    position: 'absolute',
    right: 0,
    bottom: 0,
    width: 11,
    height: 11,
    borderRadius: 6,
    backgroundColor: colors.success,
    borderWidth: 2,
    borderColor: colors.surface,
  },
  cardBody: { flex: 1, minWidth: 0, gap: spacing.xs, justifyContent: 'center' },
  cardTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  cardMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    flexShrink: 0,
  },
  time: {
    color: colors.muted,
    fontSize: fontSizes[11],
    fontVariant: ['tabular-nums'],
  },
  name: {
    flex: 1,
    ...typography.bodyStrong,
    color: colors.ink,
    textAlign: 'right',
  },
  nameUnread: { fontWeight: fontWeights.bold },
  preview: {
    ...typography.caption,
    color: colors.muted,
    textAlign: 'right',
    lineHeight: 18,
  },
  previewUnread: {
    color: colors.inkSecondary ?? colors.ink,
    fontWeight: fontWeights.medium,
  },
  adHintRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  contextPill: { flexShrink: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: spacing.xs, borderRadius: radius.pill, paddingHorizontal: spacing.sm, backgroundColor: categoryTones.fallback.bg },
  adHint: {
    ...typography.caption,
    color: categoryTones.fallback.fg,
    textAlign: 'right',
    flexShrink: 1,
  },
  flagChip: {
    backgroundColor: colors.brandSoft,
    borderRadius: radius.pill,
    paddingHorizontal: spacing.sm,
    paddingVertical: 1,
  },
  flagChipMuted: {
    backgroundColor: colors.canvasElevated,
  },
  flagChipText: {
    ...typography.caption,
    color: colors.brandOnSoft,
  },
  flagChipTextMuted: {
    color: colors.muted,
  },
  badge: {
    minWidth: 22,
    height: 22,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.sm,
    backgroundColor: colors.brand,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: {
    color: colors.onBrand,
    fontSize: fontSizes[11],
    fontWeight: fontWeights.bold,
  },
  menuButton: {
    minWidth: sizes.touchTarget,
    minHeight: sizes.touchTarget,
    alignItems: 'center',
    justifyContent: 'center',
    marginEnd: spacing.xs,
    borderRadius: radius.md,
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.md,
  },
  action: {
    minHeight: 44,
    minWidth: 44,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.controlBorder,
    backgroundColor: colors.surface,
  },
  actionText: {
    color: colors.brand,
    fontSize: fontSizes[12],
    fontWeight: fontWeights.semibold,
  },
  });
}

export default memo(ConversationListItemView);
