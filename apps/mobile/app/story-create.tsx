import type { ColorPalette } from '@/theme/tokens';
import { useAppTheme } from '@/theme/ThemeProvider';
import { AppText as Text } from '@/components/ui/AppText';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { useState, useMemo, useRef } from 'react';
import { router } from 'expo-router';
import { ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { ScreenFrame } from '@/components/ui/ScreenFrame';
import { AppHeader } from '@/components/ui';
import { useAuthSession } from '@/features/auth/AuthContext';
import { createStory } from '@/features/stories/stories.api';
import { fontSizes, radius, spacing, fontWeights, typography } from '@/theme/tokens';
export default function StoryCreateScreen() {
  const { colors } = useAppTheme();
  const styles = useMemo(() => createThemeStyles(colors), [colors]);
  const { accessToken, csrfToken } = useAuthSession();
  const [text, setText] = useState('');
  const [visibility, setVisibility] = useState<'FOLLOWERS' | 'PUBLIC'>('FOLLOWERS');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // قفل متزامن ضد الضغط المزدوج: حالة busy لا تكفي لأن نقرتين في نفس
  // الإطار تمرّان قبل إعادة الرسم، فيُرسَل createStory مرتين. نفس نمط
  // sendingRef في تدفق البلاغات. (لم يُختبر — لا توجد بيئة رسم للمكوّنات.)
  const sendingRef = useRef(false);
  const submit = async () => {
    if (sendingRef.current) return;
    if (!accessToken) {
      router.push('/login');
      return;
    }
    if (!text.trim()) {
      setError('اكتب نص القصة أولًا (لا يمكن نشر قصة فارغة).');
      return;
    }
    sendingRef.current = true;
    setBusy(true);
    setError('');
    try {
      const story = await createStory({
        text: text.trim(), visibility, background: colors.brand
      }, null, accessToken, csrfToken);
      router.replace({
        pathname: '/stories/[id]', params: {
          id: story.id, userId: story.userId
        }
      });
    }
    catch (e) {
      setError(e instanceof Error ? e.message : 'تعذر نشر القصة.');
    }
    finally {
      sendingRef.current = false;
      setBusy(false);
    }
  };
  return <ScreenFrame keyboardAvoiding><AppHeader title="قصة نصية" right={<Pressable accessibilityRole="button" accessibilityLabel="نشر القصة" accessibilityState={{ disabled: busy }} disabled={busy} hitSlop={8} onPress={() => void submit()}><Text style={[styles.link, busy && { opacity: .5 }]}>{busy ? 'جارٍ النشر…' : 'نشر'}</Text></Pressable>} /><ScrollView contentContainerStyle={styles.content}><View style={styles.preview}><TextInput allowFontScaling maxFontSizeMultiplier={1.3} accessibilityLabel="نص القصة" value={text} onChangeText={setText} maxLength={500} multiline placeholder="ماذا تريد أن تشارك؟" placeholderTextColor={colors.onBrand} style={styles.input} textAlign="center"/><Text style={styles.counter}>{text.length}/500</Text></View><Text style={styles.label}>من يستطيع مشاهدة القصة؟</Text><View style={styles.row}><Pressable accessibilityRole="radio" accessibilityState={{ selected: visibility === 'FOLLOWERS' }} onPress={() => setVisibility('FOLLOWERS')} style={[styles.option, visibility === 'FOLLOWERS' && styles.selected]}><Text style={[styles.optionText, visibility === 'FOLLOWERS' && styles.selectedText]}>المتابعون</Text></Pressable><Pressable accessibilityRole="radio" accessibilityState={{ selected: visibility === 'PUBLIC' }} onPress={() => setVisibility('PUBLIC')} style={[styles.option, visibility === 'PUBLIC' && styles.selected]}><Text style={[styles.optionText, visibility === 'PUBLIC' && styles.selectedText]}>الجميع</Text></Pressable></View><Text style={styles.hint}>تنتهي صلاحية القصة تلقائيًا بعد 24 ساعة، ويمكن حذفها قبل ذلك.</Text>{error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}<Pressable accessibilityRole="button" disabled={busy} onPress={() => void submit()} style={[styles.primary, busy && { opacity: .6 }]}><Text style={styles.primaryText}>{busy ? 'جارٍ النشر…' : 'نشر القصة'}</Text></Pressable></ScrollView></ScreenFrame>;
}
const createThemeStyles = (colors: ColorPalette) => StyleSheet.create({
  link: {
    color: colors.brand, ...typography.captionStrong, padding: spacing.sm
  }, content: {
    padding: spacing.md, gap: spacing.lg, paddingBottom: spacing.xl
  }, preview: {
    minHeight: 340, borderRadius: radius.lg, backgroundColor: colors.brand, padding: spacing.lg, justifyContent: 'center', gap: spacing.md
  }, input: {
    minHeight: 240, color: colors.onBrand, fontSize: fontSizes[24], fontWeight: fontWeights.bold, textAlignVertical: 'center'
  }, counter: {
    textAlign: 'left', color: colors.onBrand, opacity: 0.75, fontSize: fontSizes[12]
  }, label: {
    textAlign: 'right', fontWeight: fontWeights.bold, color: colors.ink
  }, row: {
    flexDirection: 'row', gap: spacing.sm
  }, option: {
    flex: 1, minHeight: 48, padding: spacing.md, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface, alignItems: 'center'
  }, selected: {
    borderColor: colors.brand, backgroundColor: colors.brandSoft
  }, optionText: {
    fontWeight: fontWeights.bold, color: colors.ink
  }, selectedText: { color: colors.brandOnSoft }, hint: {
    textAlign: 'right', color: colors.muted, lineHeight: 21
  }, error: {
    textAlign: 'right', color: colors.danger
  }, primary: {
    minHeight: 50, backgroundColor: colors.brand, borderRadius: radius.md, padding: spacing.md, alignItems: 'center', justifyContent: 'center'
  }, primaryText: {
    color: colors.onBrand, fontWeight: fontWeights.bold
  }
});
