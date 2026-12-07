import { useState } from 'react';
import { router } from 'expo-router';
import { requestPasswordReset } from '@/features/account/account.api';
import { Field, Notice, PageShell, PrimaryButton } from '@/components/ui';
export default function ForgotPasswordScreen() {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const submit = async () => {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setError('أدخل بريدًا إلكترونيًا صحيحًا.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await requestPasswordReset(email.trim());
      setDone(true);
    }
    catch (e) {
      setError(e instanceof Error ? e.message : 'تعذر إرسال الطلب.');
    }
    finally {
      setBusy(false);
    }
  };
  return <PageShell title="استعادة كلمة المرور">{done ? <Notice tone="success">إذا كان البريد مسجلًا، فستصل رسالة الاستعادة وفق إعدادات الخادم. تحقق من صندوق الوارد والبريد غير المرغوب.</Notice> : <><Notice tone="muted">أدخل بريدك الإلكتروني لطلب رابط إعادة تعيين كلمة المرور.</Notice><Field label="البريد الإلكتروني" value={email} onChangeText={setEmail} placeholder="name@example.com" keyboardType="email-address" autoComplete="email" textContentType="emailAddress" autoCapitalize="none" autoCorrect={false}/>{error ? <Notice>{error}</Notice> : null}<PrimaryButton label="إرسال رابط الاستعادة" onPress={() => void submit()} busy={busy}/></>}<PrimaryButton label="العودة لتسجيل الدخول" variant="secondary" onPress={() => router.replace('/login')}/></PageShell>;
}
