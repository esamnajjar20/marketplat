import { useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { Field, Notice, PageShell, PrimaryButton, SectionCard, SectionHeader } from '@/components/ui';
import { pushOnce } from '@/lib/navigation';
import { resetPassword } from '@/features/account/account.api';
import { checkResetPasswordInput, shouldOfferNewResetLink, type ResetPasswordErrorOrigin } from '@/features/auth/reset-password-flow';
export default function ResetPasswordScreen() {
  const params = useLocalSearchParams<{
    token?: string;
  }>();
  const linkToken = typeof params.token === 'string' ? params.token : '';
  const [token, setToken] = useState(linkToken);
  const [pw, setPw] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [errorOrigin, setErrorOrigin] = useState<ResetPasswordErrorOrigin | null>(null);
  const [done, setDone] = useState(false);
  const submit = async () => {
    const check = checkResetPasswordInput({ token, password: pw, confirm });
    if (!check.ok) {
      setError(check.message);
      setErrorOrigin('local');
      return;
    }
    setBusy(true);
    setError('');
    setErrorOrigin(null);
    try {
      await resetPassword(token.trim(), pw);
      setDone(true);
      setPw('');
      setConfirm('');
    }
    catch (e) {
      setError(e instanceof Error ? e.message : 'تعذر تغيير كلمة المرور.');
      setErrorOrigin('server');
    }
    finally {
      setBusy(false);
    }
  };
  return (
    <PageShell title="تعيين كلمة مرور جديدة">
      {done ? (
        <Notice tone="success">تم تغيير كلمة المرور. يمكنك تسجيل الدخول بكلمة المرور الجديدة.</Notice>
      ) : (
        <SectionCard>
          <SectionHeader title="كلمة المرور الجديدة" subtitle="أدخل كلمة المرور ثم أعد كتابتها للتأكيد." />
          {linkToken ? null : (
            <Field label="رمز الاستعادة" value={token} onChangeText={setToken} placeholder="رمز الاستعادة" autoCapitalize="none" autoCorrect={false} />
          )}
          <Field label="كلمة المرور الجديدة" value={pw} onChangeText={setPw} placeholder="8 أحرف على الأقل" secureTextEntry autoComplete="new-password" textContentType="newPassword" autoCapitalize="none" />
          <Field label="تأكيد كلمة المرور" value={confirm} onChangeText={setConfirm} placeholder="أعد كتابة كلمة المرور" secureTextEntry autoComplete="new-password" textContentType="newPassword" autoCapitalize="none" />
          {error ? <Notice tone="error">{error}</Notice> : null}
          {error && shouldOfferNewResetLink(Boolean(linkToken), errorOrigin) ? (
            <PrimaryButton label="طلب رابط جديد" variant="secondary" onPress={() => pushOnce('/forgot-password')} />
          ) : null}
          <PrimaryButton label="تغيير كلمة المرور" onPress={() => void submit()} busy={busy} />
        </SectionCard>
      )}
      <PrimaryButton label="تسجيل الدخول" variant={done ? 'primary' : 'secondary'} onPress={() => router.replace('/login')} />
    </PageShell>
  );
}
