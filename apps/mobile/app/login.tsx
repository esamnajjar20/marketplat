import { useRef, useState, useMemo } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useAppTheme } from '@/theme/ThemeProvider';
import { AppText as Text } from '@/components/ui/AppText';
import { ScreenFrame } from '@/components/ui/ScreenFrame';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { AccountGlyph } from '@/components/account/AccountVisuals';
import { createLoginAttempt, type LoginMethod } from '@/components/account/login-attempt';
import { AppIcon } from '@/components/Icons';
import { goBack, pushOnce } from '@/lib/navigation';
import { ApiError } from '@/api/client';
import { useAuthActions, useAuthStatus } from '@/features/auth/AuthContext';
import { Field, Notice, PrimaryButton, SectionCard, SectionHeader } from '@/components/ui';
import type { TextInputHandle } from '@/components/ui/Field';
import { radius, sizes, spacing, typography, ux, type ColorPalette } from '@/theme/tokens';
import { loginSchema, validate } from '@/lib/validation';
import { getSafeAuthRedirect } from '@/lib/safe-auth-redirect';
import { toAppHref } from '@/lib/typed-navigation';

export default function LoginScreen() {
  const { colors } = useAppTheme();
  const styles = useMemo(() => createThemeStyles(colors), [colors]);
  const { isBusy } = useAuthStatus();
  const { login, loginWithGoogle } = useAuthActions();
  const { redirect } = useLocalSearchParams<{ redirect?: string | string[] }>();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [activeMethod, setActiveMethod] = useState<LoginMethod | null>(null);
  const [attempt] = useState(createLoginAttempt);
  const passwordInputRef = useRef<TextInputHandle>(null);
  const redirectParam = redirect ? { redirect: Array.isArray(redirect) ? redirect[0] : redirect } : undefined;
  const busy = isBusy || activeMethod !== null;

  const submit = async (method: LoginMethod) => {
    if (busy) return;
    await attempt.run(async () => {
      setErrorMessage(null);
      const checked = method === 'password' ? validate(loginSchema, { email, password }) : null;
      if (checked && !checked.ok) {
        setErrorMessage(checked.message);
        return;
      }
      setActiveMethod(method);
      try {
        if (checked) {
          await login(checked.data.email, checked.data.password);
        } else {
          const signedInUser = await loginWithGoogle();
          if (signedInUser.needsProfileCompletion) {
            setPassword('');
            router.replace(redirectParam ? { pathname: '/complete-profile', params: redirectParam } : '/complete-profile');
            return;
          }
        }
        setPassword('');
        const target = getSafeAuthRedirect(redirect);
        // replace يحول دون الرجوع إلى شاشة الدخول بعد اكتمال الجلسة.
        router.replace(target ? toAppHref(target) : '/');
      } catch (error) {
        setErrorMessage(method === 'password' && error instanceof ApiError && error.status === 401
          ? 'البريد أو كلمة المرور غير صحيحة.'
          : error instanceof Error ? error.message : method === 'google'
            ? 'تعذر تسجيل الدخول باستخدام Google.'
            : 'تعذر تسجيل الدخول. حاول مرة أخرى.');
      } finally {
        setActiveMethod(null);
      }
    });
  };

  return (
    <ScreenFrame>
      <KeyboardAvoidingView style={styles.keyboard} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        keyboardVerticalOffset={Platform.OS === 'ios' ? 12 : 0}>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
          <View style={styles.column}>
            <Pressable accessibilityRole="button" onPress={() => goBack('/')} disabled={busy}
              style={({ pressed }) => [styles.back, pressed && styles.pressed, busy && styles.disabled]}>
              <AppIcon name="back" size={18} color={colors.brand} />
              <Text tone="brand" strong size={14}>رجوع</Text>
            </Pressable>
            <View style={styles.hero}>
              <AccountGlyph icon="store" tone="phones" large />
              <View style={styles.heroCopy}>
                <Text tone="muted" strong size={13}>سوق غزة</Text>
                <Text accessibilityRole="header" style={styles.title}>تسجيل الدخول</Text>
              </View>
            </View>
            <SectionCard style={styles.form}>
              <SectionHeader title="الدخول بالبريد الإلكتروني" />
              <Field label="البريد الإلكتروني" value={email} onChangeText={setEmail}
                keyboardType="email-address" autoComplete="email" autoCapitalize="none" autoCorrect={false}
                editable={!busy} returnKeyType="next" onSubmitEditing={() => passwordInputRef.current?.focus()} />
              <View style={styles.passwordGroup}>
                <Field label="كلمة المرور" value={password} onChangeText={setPassword} inputRef={passwordInputRef}
                  secureTextEntry={!passwordVisible} autoComplete="current-password" autoCapitalize="none" autoCorrect={false}
                  editable={!busy} returnKeyType="done" onSubmitEditing={() => void submit('password')} />
                <View style={styles.passwordActions}>
                  <Pressable accessibilityRole="button" accessibilityState={{ selected: passwordVisible }} disabled={busy}
                    onPress={() => setPasswordVisible((visible) => !visible)} style={styles.textAction}>
                    <Text tone="muted" strong size={13}>{passwordVisible ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}</Text>
                  </Pressable>
                  <Pressable accessibilityRole="button" disabled={busy} onPress={() => pushOnce('/forgot-password')} style={styles.textAction}>
                    <Text tone="brand" strong size={13}>نسيت كلمة المرور؟</Text>
                  </Pressable>
                </View>
              </View>
              {errorMessage ? <Notice tone="error">{errorMessage}</Notice> : null}
              <PrimaryButton label="تسجيل الدخول" onPress={() => void submit('password')} busy={activeMethod === 'password'} disabled={busy} />
              <View style={styles.dividerRow}>
                <View style={styles.divider} />
                <Text tone="muted" size={13}>أو</Text>
                <View style={styles.divider} />
              </View>
              <PrimaryButton label={activeMethod === 'google' ? 'جارٍ الاتصال بـ Google…' : 'المتابعة باستخدام Google'}
                variant="secondary" busy={activeMethod === 'google'} disabled={busy} onPress={() => void submit('google')} />
            </SectionCard>
            <View style={styles.register}>
              <Text tone="muted" size={14}>ليس لديك حساب؟</Text>
              <Pressable accessibilityRole="button" disabled={busy} onPress={() => pushOnce({ pathname: '/register', params: redirectParam })}
                style={({ pressed }) => [styles.textAction, pressed && styles.pressed, busy && styles.disabled]}>
                <Text tone="brand" strong size={14}>إنشاء حساب</Text>
              </Pressable>
            </View>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </ScreenFrame>
  );
}

const createThemeStyles = (colors: ColorPalette) => StyleSheet.create({
  keyboard: { flex: 1 },
  content: { flexGrow: 1, paddingHorizontal: spacing.lg, paddingTop: spacing.sm, paddingBottom: spacing.xxl },
  column: { width: '100%', maxWidth: 480, alignSelf: 'center', gap: spacing.lg },
  pressed: { opacity: ux.pressedOpacity },
  disabled: { opacity: ux.disabledOpacity },
  back: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', minHeight: sizes.touchTarget, gap: spacing.xs, paddingHorizontal: spacing.sm },
  hero: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  heroCopy: { flex: 1, minWidth: 0, gap: spacing.xxs },
  title: { ...typography.display, color: colors.ink, textAlign: 'right' },
  form: { padding: spacing.lg, gap: spacing.lg, borderRadius: radius.card },
  passwordGroup: { gap: spacing.xxs },
  passwordActions: { flexDirection: 'row', justifyContent: 'space-between', flexWrap: 'wrap', columnGap: spacing.sm },
  textAction: { minHeight: sizes.touchTarget, justifyContent: 'center', paddingHorizontal: spacing.xs },
  dividerRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  divider: { flex: 1, height: StyleSheet.hairlineWidth, backgroundColor: colors.border },
  register: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', alignItems: 'center', gap: spacing.xs },
});
