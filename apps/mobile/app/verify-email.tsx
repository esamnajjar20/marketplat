import { useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { apiRequest } from '@/api/client';
import { useAuthActions, useAuthSession, useAuthUser } from '@/features/auth/AuthContext';
import { resendVerification } from '@/features/account/account.api';
import { Field, Notice, PageShell, PrimaryButton } from '@/components/ui';
export default function VerifyEmailScreen() {
  const params = useLocalSearchParams<{
    token?: string;
  }>();
  const { accessToken, csrfToken } = useAuthSession();
  const { updateUser } = useAuthActions();
  const { user } = useAuthUser();
  const [token, setToken] = useState(typeof params.token === 'string' ? params.token : '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [verified, setVerified] = useState(false);
  const alreadyVerified = verified || user?.emailVerified === true;
  const verify = async () => {
    if (!token.trim()) {
      setError('أدخل رمز التحقق الموجود في الرابط.');
      return;
    }
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const r = await apiRequest<{
        success: boolean;
        message?: string;
      }>('/api/v1/auth/verify-email', {
        method: 'POST', body: JSON.stringify({ token: token.trim() })
      });
      if (r?.success !== true)
        throw new Error(r?.message || 'تعذر تأكيد البريد.');
      updateUser({ emailVerified: true });
      setVerified(true);
      setMessage('تم تأكيد البريد الإلكتروني. أصبح بريد حسابك مؤكّدًا.');
    }
    catch (e) {
      setError(e instanceof Error ? e.message : 'تعذر تأكيد البريد الإلكتروني.');
    }
    finally {
      setBusy(false);
    }
  };
  return <PageShell title="تأكيد البريد الإلكتروني"><Notice tone="info">يمكنك لصق رمز التحقق الذي وصلك بالبريد. إذا فتحت رابط التحقق من خارج التطبيق، انسخ الرمز إلى الحقل أدناه. وإن فتحته داخل التطبيق فالرمز مُدخل تلقائيًا؛ اضغط «تأكيد البريد».</Notice><Field label="رمز التحقق" value={token} onChangeText={setToken} placeholder="رمز التحقق" autoCapitalize="none" autoCorrect={false} editable={!alreadyVerified}/>{alreadyVerified && !message ? <Notice tone="success">بريدك الإلكتروني مؤكّد. يمكنك المتابعة.</Notice> : null}{error ? <Notice>{error}</Notice> : null}{message ? <Notice tone="success">{message}</Notice> : null}{alreadyVerified ? null : <PrimaryButton label="تأكيد البريد" onPress={() => void verify()} busy={busy}/>}{accessToken && !alreadyVerified ? <PrimaryButton label="إعادة إرسال رسالة التحقق" variant="secondary" onPress={async () => {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await resendVerification(accessToken, csrfToken);
      setMessage('أُرسلت رسالة التحقق إلى بريدك. تحقق من الوارد والبريد غير المرغوب.');
    }
    catch (e) {
      setError(e instanceof Error ? e.message : 'تعذر إعادة الإرسال.');
    }
    finally {
      setBusy(false);
    }
  }} busy={busy}/> : null}<PrimaryButton label={alreadyVerified ? 'متابعة' : 'العودة للرئيسية'} variant={alreadyVerified ? 'primary' : 'secondary'} onPress={() => router.replace('/')}/></PageShell>;
}
