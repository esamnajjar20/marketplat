import { AppText as Text } from '@/components/ui/AppText';
import { Spinner } from '@/components/ui';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { memo, useMemo, useState } from 'react';
import { Modal, StyleSheet, View } from 'react-native';
import { AppImage } from '@/components/AppImage';
import { AppIcon } from '@/components/Icons';
import type { ChatMessage } from '@/features/messaging/messaging.api';
import { CHAT_OUTBOX_MAX_ATTEMPTS } from '@/storage/outbox-manager';
import { fontSizes, elevation, spacing, typography, fontWeights, radius, messageOverlays } from '@/theme/tokens';
import { useAppTheme } from '@/theme/ThemeProvider';
import { isAllowedMediaUrl } from '@/lib/safe-media-url';
import { formatDate } from '@/lib/formatters';
import { showToast } from '@/lib/toast';
import * as WebBrowser from 'expo-web-browser';

export type ConversationScreenMessage = ChatMessage & {
  outboxAttempts?: number;
  outboxLastError?: string | null;
};

type Props = {
  message: ConversationScreenMessage;
  isMine: boolean;
  onLongPress: (message: ConversationScreenMessage) => void;
  onRetry: (message: ConversationScreenMessage) => void;
  onDiscard: (message: ConversationScreenMessage) => void;
  onPlayAudio: (url: string) => void;
  onToggleReaction: (message: ConversationScreenMessage, emoji: string, active: boolean) => void;
  playingAudioUrl?: string | null;
  audioBuffering?: boolean;
  audioPlaying?: boolean;
  audioCurrentTime?: number;
  audioDuration?: number;
};

const AUDIO_WAVEFORM = [4, 8, 12, 7, 15, 10, 6, 13, 17, 9, 5, 12, 16, 8, 11, 6, 14, 9, 5, 12, 7, 15, 9, 5];

function formatAudioTime(value: number): string {
  if (!Number.isFinite(value) || value < 0) return '0:00';
  const seconds = Math.floor(value);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function formatMessageTime(value: string): string {
  try {
    return formatDate(value, 'time');
  } catch {
    return '';
  }
}

const ConversationMessageRow = memo(function ConversationMessageRow({
  message,
  isMine,
  onLongPress,
  onRetry,
  onDiscard,
  onPlayAudio,
  onToggleReaction,
  playingAudioUrl,
  audioBuffering = false,
  audioPlaying = false,
  audioCurrentTime = 0,
  audioDuration = 0,
}: Props) {
  const { colors } = useAppTheme();
  const [imagePreviewOpen, setImagePreviewOpen] = useState(false);
  const [imagePreviewFailed, setImagePreviewFailed] = useState(false);
  const styles = useMemo(() => createStyles(colors), [colors]);
  const pending = message.id.startsWith('pending-');
  const permanentlyFailed = pending
    && message.outboxAttempts !== undefined
    && message.outboxAttempts >= CHAT_OUTBOX_MAX_ATTEMPTS;
  const safeImageUrl = !message.deletedAt && isAllowedMediaUrl(message.imageUrl)
    ? message.imageUrl
    : null;
  const body = message.deletedAt
    ? 'تم حذف هذه الرسالة'
    : (message.imageUrl && !safeImageUrl
      ? 'تعذر عرض الصورة'
      : message.body || (message.imageUrl
      ? 'صورة مرفقة'
      : message.audioUrl
        ? 'رسالة صوتية'
        : message.fileUrl
          ? 'ملف مرفق'
          : 'رسالة'));
  const normalizedBody = message.body?.trim() ?? '';
  const hasVisibleBody = Boolean(normalizedBody && normalizedBody !== '📷' && normalizedBody !== '🎤 رسالة صوتية');
  const imageOnly = Boolean(safeImageUrl) && !hasVisibleBody && !message.audioUrl && !message.fileUrl;
  const audioProgress = audioDuration > 0 ? Math.max(0, Math.min(1, audioCurrentTime / audioDuration)) : 0;
  const isCurrentAudio = playingAudioUrl === message.audioUrl;
  const metadataIconColor = imageOnly ? colors.brandOnSoft : isMine ? colors.onBrand : colors.muted;

  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`رسالة من ${isMine ? 'أنت' : 'الطرف الآخر'}: ${body}`}
        accessibilityHint="اضغط مطولًا لعرض خيارات الرسالة"
        onLongPress={() => onLongPress(message)}
        delayLongPress={350}
        style={[styles.bubble, isMine ? styles.mine : styles.theirs, imageOnly && styles.imageOnlyBubble]}
      >
        {message.replyToMessageId ? (
          <View style={[styles.replyPreview, isMine && !imageOnly && styles.replyPreviewMine, imageOnly && styles.replyPreviewOnMedia]}>
            <Text style={[styles.replyLabel, isMine && !imageOnly && styles.mineText]}>رد على رسالة</Text>
            <Text numberOfLines={2} style={[styles.replyBody, isMine && !imageOnly && styles.mineText]}>{message.replyToMessage?.deletedAt ? 'رسالة محذوفة' : message.replyToMessage?.body || 'رسالة أو مرفق'}</Text>
          </View>
        ) : null}
        {safeImageUrl ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="معاينة الصورة بالحجم الكامل"
            accessibilityHint="يفتح الصورة داخل المحادثة"
            onPress={() => {
              setImagePreviewFailed(false);
              setImagePreviewOpen(true);
            }}
          >
            <AppImage
              uri={safeImageUrl}
              resizeMode="cover"
              variant="list"
              placeholderColor="transparent"
              style={styles.messageImage}
              accessibilityLabel="صورة مرفقة في المحادثة"
              fallback={
                <View style={[styles.messageImage, styles.messageImageFallback]}>
                  <Text style={styles.messageImageFallbackText}>تعذّر تحميل الصورة</Text>
                </View>
              }
            />
          </Pressable>
        ) : null}

        {message.audioUrl && !message.deletedAt ? (
          <View style={[styles.audioPlayer, isMine ? styles.audioPlayerMine : styles.audioPlayerTheirs]}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={audioBuffering && isCurrentAudio ? 'جارٍ تحميل التسجيل الصوتي' : audioPlaying && isCurrentAudio ? 'إيقاف التسجيل الصوتي مؤقتًا' : 'تشغيل التسجيل الصوتي'}
              accessibilityState={{ busy: audioBuffering && isCurrentAudio }}
              style={[styles.audioPlayButton, isMine ? styles.audioPlayButtonMine : styles.audioPlayButtonTheirs]}
              onPress={() => {
                if (!isAllowedMediaUrl(message.audioUrl)) {
                  showToast('رابط مرفق غير موثوق', 'رفض التطبيق تشغيل هذا الرابط لأن مصدره غير مسموح.', 'warning');
                  return;
                }
                onPlayAudio(message.audioUrl);
              }}
            >
              {audioBuffering && isCurrentAudio
                ? <Spinner size="small" color={isMine ? colors.onBrand : colors.brand} />
                : <AppIcon name={audioPlaying && isCurrentAudio ? 'pause' : 'play'} size={18} color={isMine ? colors.onBrand : colors.brandOnSoft} />}
            </Pressable>
            <View style={styles.audioDetails}>
              <View style={styles.audioLabelRow}>
                <AppIcon name="audio" size={13} color={isMine ? colors.onBrand : colors.brandOnSoft} />
                <Text style={[styles.audioLabel, isMine && styles.mineText]}>رسالة صوتية</Text>
                <Text style={[styles.audioDuration, isMine && styles.mineTime]}>{audioDuration > 0 ? formatAudioTime(audioDuration) : '--:--'}</Text>
              </View>
              <View style={styles.audioWaveform} accessibilityElementsHidden>
                {AUDIO_WAVEFORM.map((height, index) => (
                  <View
                    key={index}
                    style={[
                      styles.audioWaveBar,
                      { height },
                      isMine
                        ? (index / AUDIO_WAVEFORM.length < audioProgress ? styles.audioWaveBarPlayedMine : styles.audioWaveBarMine)
                        : (index / AUDIO_WAVEFORM.length < audioProgress ? styles.audioWaveBarPlayedTheirs : styles.audioWaveBarTheirs),
                    ]}
                  />
                ))}
              </View>
              <View style={styles.audioTimeRow}>
                <Text style={[styles.audioTimeText, isMine && styles.mineTime]}>{formatAudioTime(isCurrentAudio ? audioCurrentTime : 0)}</Text>
                <Text style={[styles.audioHint, isMine && styles.mineTime]}>{audioBuffering && isCurrentAudio ? 'جارٍ التحميل…' : audioPlaying && isCurrentAudio ? 'قيد التشغيل' : 'اضغط للاستماع'}</Text>
              </View>
            </View>
          </View>
        ) : null}

        {message.fileUrl && !message.deletedAt ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="فتح الملف المرفق"
            style={styles.mediaAction}
            onPress={() => {
              if (!isAllowedMediaUrl(message.fileUrl)) {
                showToast('رابط مرفق غير موثوق', 'رفض التطبيق فتح هذا الرابط لأن مصدره غير مسموح.', 'warning');
                return;
              }
              void WebBrowser.openBrowserAsync(message.fileUrl).catch(() => {
                showToast('تعذر فتح الملف', 'تحقق من الاتصال وحاول مرة أخرى.', 'error');
              });
            }}
          >
            <View style={styles.mediaActionContent}>
              <AppIcon name="file" size={17} color={colors.brandOnSoft} />
              <Text style={styles.mediaActionText}>معاينة الملف داخل التطبيق</Text>
            </View>
          </Pressable>
        ) : null}

        {hasVisibleBody || (!safeImageUrl && !message.audioUrl && !message.fileUrl) ? (
          <Text style={[styles.messageText, isMine && styles.mineText]}>{body}</Text>
        ) : null}
        <View style={[styles.metadataRow, imageOnly && styles.imageOnlyMetadata]}>
          <Text style={[styles.time, isMine && !imageOnly && styles.mineTime]}>{formatMessageTime(message.createdAt)}</Text>
          {message.isPinned ? <AppIcon name="pin" size={12} color={metadataIconColor} /> : null}
          {message.isStarredByMe ? <AppIcon name="star" size={12} color={metadataIconColor} /> : null}
          {isMine && !pending && !message.deletedAt ? (
            <AppIcon
              name={message.readAt ? 'checkDouble' : 'check'}
              size={12}
              color={imageOnly ? colors.brandOnSoft : message.readAt ? colors.brandOnSoft : (isMine ? colors.onBrand : colors.muted)}
              style={{ marginStart: 2 }}
            />
          ) : null}
          {pending ? (
              <Text style={[styles.time, isMine && !imageOnly && styles.mineTime]}>
              {permanentlyFailed ? 'تعذّر الإرسال' : 'بانتظار المزامنة'}
            </Text>
          ) : null}
        </View>

        {permanentlyFailed ? (
          <View style={styles.failedActions}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="إعادة محاولة إرسال الرسالة"
              style={styles.failedActionButton}
              onPress={() => onRetry(message)}
            >
              <Text style={styles.failedAction}>إعادة المحاولة</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="حذف الرسالة الفاشلة من قائمة الإرسال"
              style={styles.failedActionButton}
              onPress={() => onDiscard(message)}
            >
              <Text style={styles.failedDelete}>حذف</Text>
            </Pressable>
          </View>
        ) : null}
      </Pressable>
      {!message.deletedAt && (message.reactions?.length ?? 0) > 0 ? (
        <View style={[styles.reactions, isMine ? styles.reactionsMine : styles.reactionsTheirs]}>
          {message.reactions?.map((reaction) => (
            <Pressable key={reaction.emoji} accessibilityRole="button" accessibilityLabel={`تفاعل ${reaction.emoji}، العدد ${reaction.count}`} accessibilityState={{ selected: reaction.reactedByMe }} style={[styles.reactionChip, reaction.reactedByMe && styles.reactionChipActive]} onPress={() => onToggleReaction(message, reaction.emoji, !reaction.reactedByMe)}>
              <Text style={styles.reactionText}>{reaction.emoji} {reaction.count}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}

      <Modal
        visible={imagePreviewOpen && Boolean(safeImageUrl)}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setImagePreviewOpen(false)}
      >
        <View style={styles.imagePreviewBackdrop}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="إغلاق معاينة الصورة"
            onPress={() => setImagePreviewOpen(false)}
            style={styles.imagePreviewClose}
          >
            <Text style={styles.imagePreviewCloseText}>×</Text>
          </Pressable>
          {safeImageUrl && !imagePreviewFailed ? (
            <AppImage
              uri={safeImageUrl}
              resizeMode="contain"
              variant="detail"
              placeholderColor="transparent"
              onError={() => setImagePreviewFailed(true)}
              key={safeImageUrl}
              style={styles.imagePreview}
              accessibilityLabel="الصورة بالحجم الكامل"
            />
          ) : null}
          {imagePreviewFailed ? (
            <View style={styles.imagePreviewError}>
              <Text style={styles.imagePreviewErrorText}>تعذّر تحميل الصورة. تحقق من الاتصال وحاول مجددًا.</Text>
              <Pressable accessibilityRole="button" accessibilityLabel="إعادة تحميل الصورة" onPress={() => setImagePreviewFailed(false)} style={styles.imagePreviewRetry}>
                <Text style={styles.imagePreviewRetryText}>إعادة المحاولة</Text>
              </Pressable>
            </View>
          ) : null}
        </View>
      </Modal>
    </>
  );
});

export default ConversationMessageRow;

function createStyles(colors: import('@/theme/tokens').ColorPalette) {
  return StyleSheet.create({
  bubble: {
    maxWidth: '82%',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
    borderRadius: radius.md,
    gap: spacing.sm,
    marginVertical: spacing.xs,
  },
  imageOnlyBubble: {
    paddingHorizontal: 0,
    paddingVertical: 0,
    gap: 0,
    backgroundColor: 'transparent',
    borderWidth: 0,
    elevation: 0,
    shadowOpacity: 0,
  },
  mine: {
    alignSelf: 'flex-end',
    backgroundColor: colors.brand,
    borderBottomEndRadius: radius.xs,
  },
  theirs: {
    alignSelf: 'flex-start',
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    borderBottomStartRadius: radius.xs,
    ...elevation.xs,
  },
  replyPreview: {
    borderStartWidth: 3,
    borderStartColor: colors.brandOnSoft,
    borderRadius: radius.xs,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    backgroundColor: messageOverlays.quoteTintDark,
    gap: spacing.xxs,
  },
  replyPreviewMine: { borderStartColor: colors.onBrand },
  // Image-only bubbles are transparent, so the quote needs its own surface.
  replyPreviewOnMedia: { backgroundColor: colors.surface, marginBottom: spacing.xs },
  replyLabel: { color: colors.brandOnSoft, fontSize: fontSizes[10], fontWeight: fontWeights.bold, textAlign: 'right' },
  replyBody: { color: colors.ink, fontSize: fontSizes[11], textAlign: 'right' },
  reactions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs, marginTop: -spacing.xs, marginBottom: spacing.xs },
  reactionsMine: { justifyContent: 'flex-end' },
  reactionsTheirs: { justifyContent: 'flex-start' },
  reactionChip: { minHeight: 32, minWidth: 44, paddingHorizontal: spacing.sm, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center' },
  reactionChipActive: { borderColor: colors.brand, backgroundColor: colors.brandSoft },
  reactionText: { color: colors.ink, fontSize: fontSizes[11], fontWeight: fontWeights.bold },
  messageText: {
    ...typography.body,
    color: colors.ink,
    textAlign: 'right',
    lineHeight: 22,
  },
  mineText: {
    color: colors.onBrand,
  },
  metadataRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginTop: spacing.xxs,
  },
  imageOnlyMetadata: {
    alignSelf: 'flex-end',
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xxs,
    marginTop: spacing.xxs,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  time: {
    fontSize: fontSizes[10],
    color: colors.muted,
  },
  mineTime: {
    color: colors.onBrand,
  },
  messageImage: {
    width: 200,
    height: 160,
    borderRadius: radius.control,
    backgroundColor: 'transparent',
  },
  messageImageFallback: {
    backgroundColor: colors.brandSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  messageImageFallbackText: {
    color: colors.brandOnSoft,
    fontSize: fontSizes[13],
    textAlign: 'center',
  },
  audioPlayer: {
    width: 236,
    maxWidth: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    padding: spacing.sm,
    borderRadius: radius.control,
  },
  audioPlayerMine: {
    backgroundColor: messageOverlays.onBrandSoft,
  },
  audioPlayerTheirs: {
    backgroundColor: colors.brandSoft,
  },
  audioPlayButton: {
    width: 42,
    height: 42,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  audioPlayButtonMine: {
    backgroundColor: messageOverlays.onBrandMedium,
  },
  audioPlayButtonTheirs: {
    backgroundColor: colors.surface,
  },
  audioDetails: {
    flex: 1,
    minWidth: 0,
    gap: 5,
  },
  audioLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  audioLabel: {
    flex: 1,
    color: colors.brandOnSoft,
    fontSize: fontSizes[10],
    fontWeight: fontWeights.bold,
  },
  audioDuration: {
    color: colors.muted,
    fontSize: fontSizes[10],
    fontVariant: ['tabular-nums'],
  },
  audioWaveform: {
    height: 22,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.xxs,
  },
  audioWaveBar: {
    width: 3,
    borderRadius: radius.pill,
  },
  audioWaveBarMine: {
    backgroundColor: messageOverlays.onBrandStrong,
  },
  audioWaveBarPlayedMine: {
    backgroundColor: colors.onBrand,
  },
  audioWaveBarTheirs: {
    backgroundColor: colors.border,
  },
  audioWaveBarPlayedTheirs: {
    backgroundColor: colors.brand,
  },
  audioTimeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  audioTimeText: {
    color: colors.muted,
    fontSize: fontSizes[10],
    fontVariant: ['tabular-nums'],
  },
  audioHint: {
    color: colors.muted,
    fontSize: fontSizes[10],
  },
  imagePreviewBackdrop: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: spacing.md,
    backgroundColor: colors.fullscreenBackdrop,
  },
  imagePreview: {
    width: '100%',
    height: '84%',
    borderRadius: radius.control,
  },
  imagePreviewError: {
    width: '100%',
    maxWidth: 320,
    minHeight: 180,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.md,
    padding: spacing.lg,
    borderRadius: radius.control,
    backgroundColor: messageOverlays.onBrandFaint,
  },
  imagePreviewErrorText: {
    color: colors.white,
    textAlign: 'center',
    fontSize: fontSizes[13],
  },
  imagePreviewRetry: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: spacing.lg,
    borderRadius: radius.pill,
    backgroundColor: colors.brand,
  },
  imagePreviewRetryText: {
    color: colors.onBrand,
    fontWeight: fontWeights.bold,
  },
  imagePreviewClose: {
    position: 'absolute',
    top: spacing.x4l,
    end: spacing.lg,
    zIndex: 2,
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.pill,
    backgroundColor: colors.mediaCloseOverlay,
  },
  imagePreviewCloseText: {
    color: colors.white,
    fontSize: fontSizes[30],
    lineHeight: 34,
  },
  mediaAction: {
    minHeight: 44,
    borderRadius: radius.control,
    backgroundColor: colors.brandSoft,
    paddingHorizontal: spacing.sm,
    justifyContent: 'center',
  },
  mediaActionContent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  mediaActionText: {
    ...typography.captionStrong,
    color: colors.brandOnSoft,
    textAlign: 'right',
  },
  failedActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: spacing.md,
    marginTop: spacing.xs,
  },
  failedActionButton: {
    minWidth: 44,
    minHeight: 44,
    paddingHorizontal: spacing.xs,
    alignItems: 'center',
    justifyContent: 'center',
  },
  failedAction: {
    fontSize: fontSizes[12],
    fontWeight: fontWeights.bold,
    color: colors.onBrand,
  },
  failedDelete: {
    fontSize: fontSizes[12],
    fontWeight: fontWeights.bold,
    color: colors.onBrand,
  },
  });
}
