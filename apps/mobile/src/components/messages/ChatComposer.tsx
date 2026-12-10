import type { ReactNode } from 'react';
import { StyleSheet, TextInput, View } from 'react-native';
import { AppText as Text } from '@/components/ui/AppText';
import { IconButton, PrimaryButton } from '@/components/ui';
import { useAppTheme } from '@/theme/ThemeProvider';
import { fontSizes, radius, sizes, spacing } from '@/theme/tokens';

export function ChatComposer({ draft, onDraft, onAttachment, onQuickReplies, onSend, canAttach, recording, sending, signedIn, children }: {
  draft: string;
  onDraft: (text: string) => void;
  onAttachment: () => void;
  onQuickReplies: () => void;
  onSend: () => void;
  canAttach: boolean;
  recording: boolean;
  sending: boolean;
  signedIn: boolean;
  children?: ReactNode;
}) {
  const { colors } = useAppTheme();
  return (
    <View style={[styles.dock, { backgroundColor: colors.surface, borderTopColor: colors.border }]}>
      {children}
      <View style={styles.controls}>
        {recording ? (
          <PrimaryButton label="إيقاف" variant="danger" disabled={!canAttach} onPress={onAttachment} style={styles.send} />
        ) : (
          <IconButton icon="add" label="إضافة صورة أو ملف أو تسجيل صوتي" disabled={!canAttach} onPress={onAttachment} />
        )}
        <IconButton icon="messages" label="الردود السريعة" tone="plain" disabled={!signedIn} onPress={onQuickReplies} />
        <TextInput allowFontScaling maxFontSizeMultiplier={1.3} value={draft} onChangeText={onDraft}
          editable={signedIn} placeholder="اكتب رسالتك…" placeholderTextColor={colors.muted}
          multiline maxLength={2000} textAlign="right" accessibilityLabel="نص الرسالة"
          style={[styles.input, { backgroundColor: colors.canvas, borderColor: colors.controlBorder, color: colors.ink }]} />
        <PrimaryButton label="إرسال" busy={sending} disabled={!signedIn || !draft.trim()} onPress={onSend} style={styles.send} />
      </View>
      {!signedIn ? <Text tone="muted" size={12} style={styles.signedOut}>سجّل الدخول لإرسال رسالة.</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  dock: { borderTopWidth: StyleSheet.hairlineWidth },
  controls: { flexDirection: 'row', alignItems: 'flex-end', gap: spacing.xs, paddingHorizontal: spacing.sm, paddingVertical: spacing.sm },
  input: { flex: 1, minWidth: 0, minHeight: sizes.touchTarget, maxHeight: 120, borderWidth: 1,
    borderRadius: radius.lg, paddingHorizontal: spacing.sm, paddingVertical: spacing.sm, fontSize: fontSizes[15] },
  signedOut: { textAlign: 'right', paddingHorizontal: spacing.md, paddingBottom: spacing.sm },
  send: { minHeight: sizes.touchTarget, paddingHorizontal: spacing.sm, paddingVertical: spacing.xs, borderRadius: radius.pill },
});
