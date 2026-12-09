import { useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { Field, Notice, PageShell, PrimaryButton } from '@/components/ui';
import { pushOnce } from '@/lib/navigation';
import { resetPassword } from '@/features/account/account.api';
import { getPasswordPolicyError } from '../../../shared/password-policy';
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
  const [done, setDone] = useState(false);
  const submit = async () => {
    if (!token.trim()) {
      setError('أدخل رمز الاستعادة الموجود في الرابط.');
      return;
    }
    const passwordError = getPasswordPolicyError(pw);
    if (passwordError) {
      setError(passwordError);
      return;
    }
    if (pw !== confirm) {
      setError('كلمتا المرور غير متطابقتين.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await resetPassword(token.trim(), pw);
      setDone(true);
      setPw('');
      setConfirm('');
    }
    catch (e) {
      setError(e instanceof Error ? e.message : 'تعذر تغيير كلمة المرور.');
    }
    finally {
      setBusy(false);
    }
  };
  return <PageShell title="تعيين كلمة مرور جديدة">{done ? <Notice tone="success">تم تغيير كلمة المرور. يمكنك تسجيل الدخول بكلمة المرور الجديدة.</Notice> : <>{linkToken ? null : <Field label="رمز الاستعادة" value={token} onChangeText={setToken} placeholder="رمز الاستعادة" autoCapitalize="none" autoCorrect={false}/>}<Field label="كلمة المرور الجديدة" value={pw} onChangeText={setPw} placeholder="8 أحرف على الأقل" secureTextEntry autoComplete="new-password" textContentType="newPassword" autoCapitalize="none"/><Field label="تأكيد كلمة المرور" value={confirm} onChangeText={setConfirm} placeholder="أعد كتابة كلمة المرور" secureTextEntry autoComplete="new-password" textContentType="newPassword" autoCapitalize="none"/>{error ? <Notice>{error}</Notice> : null}{error && linkToken ? <PrimaryButton label="طلب رابط جديد" variant="secondary" onPress={() => pushOnce('/forgot-password')}/> : null}<PrimaryButton label="تغيير كلمة المرور" onPress={() => void submit()} busy={busy}/></>}<PrimaryButton label="تسجيل الدخول" variant="secondary" onPress={() => router.replace('/login')}/></PageShell>;
}
