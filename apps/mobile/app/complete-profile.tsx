import { useCallback, useEffect, useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { useAuthActions, useAuthSession, useAuthUser } from '@/features/auth/AuthContext';
import { fetchMyProfile, updateMyProfile } from '@/features/account/account.api';
import { Field, Notice, PageShell, PrimaryButton, SectionCard } from '@/components/ui';
import { normalizePhoneInput } from '@/lib/normalize-phone';
import { getSafeAuthRedirect } from '@/lib/safe-auth-redirect';
import { toAppHref } from '@/lib/typed-navigation';
export default function CompleteProfileScreen() {
  const { user } = useAuthUser();
  const { accessToken, csrfToken } = useAuthSession();
  const { updateUser, logout } = useAuthActions();
  const { redirect } = useLocalSearchParams<{ redirect?: string | string[] }>();
  const [name, setName] = useState(user?.name || '');
  const [city, setCity] = useState('');
  const [phone, setPhone] = useState('');
  const [nameError, setNameError] = useState('');
  const [cityError, setCityError] = useState('');
  const [phoneError, setPhoneError] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [loadFailed, setLoadFailed] = useState(false);
  const load = useCallback(async () => {
    if (!accessToken) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    setLoadFailed(false);
    try {
      const p = await fetchMyProfile(accessToken, user?.id);
      setName(p.name || '');
      setCity(p.city || '');
      setPhone(p.phone || '');
    }
    catch (e) {
      setError(e instanceof Error ? e.message : 'تعذر تحميل الملف.');
      setLoadFailed(true);
    }
    finally {
      setLoading(false);
    }
  }, [accessToken, user?.id]);
  useEffect(() => {
    void load();
  }, [load]);
  const save = async () => {
    if (!accessToken || busy) return;
    const normalizedPhone = normalizePhoneInput(phone.trim());
    setNameError(''); setCityError(''); setPhoneError(''); setError('');
    let invalid = false;
    if (name.trim().length < 2) { setNameError('الاسم يجب أن يتكون من حرفين على الأقل.'); invalid = true; }
    if (!city.trim()) { setCityError('المدينة مطلوبة لإكمال الملف.'); invalid = true; }
    if (normalizedPhone && !/^\+?[0-9]{9,15}$/.test(normalizedPhone)) {
      setPhoneError('أدخل 9 إلى 15 رقمًا، ويمكن أن يبدأ الرقم بعلامة +.');
      invalid = true;
    }
    if (invalid) return;
    setBusy(true);
    try {
      const updated = await updateMyProfile({
        name: name.trim(), city: city.trim(), ...(normalizedPhone ? { phone: normalizedPhone } : {})
      }, accessToken, csrfToken, user?.id);
      // لا نكتب needsProfileCompletion=false محليا دون دليل من الخادم: نقرأه من رد الحفظ،
      // وإن لم يحمله نعيد جلب الملف.
      const flag = typeof updated.needsProfileCompletion === 'boolean'
        ? updated.needsProfileCompletion
        : (await fetchMyProfile(accessToken, user?.id)).needsProfileCompletion;
      if (typeof flag !== 'boolean') {
        setError('تعذر التأكد من إكمال الملف. حاول مرة أخرى.');
        return;
      }
      updateUser({
        name: updated.name, city: updated.city ?? city.trim(), emailVerified: updated.emailVerified, needsProfileCompletion: flag
      });
      if (flag) {
        setError('لم يكتمل الملف بعد. تحقق من الاسم والمدينة وحاول مرة أخرى.');
        return;
      }
      const target = getSafeAuthRedirect(redirect);
      router.replace(target ? toAppHref(target) : '/account');
    }
    catch (e) {
      setError(e instanceof Error ? e.message : 'تعذر حفظ الملف.');
    }
    finally {
      setBusy(false);
    }
  };
  const signOut = async () => {
    try {
      if ((await logout()) === 'done') router.replace('/');
    } catch {
      setError('تعذر إكمال تسجيل الخروج. لم يتم تأكيد العملية.');
    }
  };
  return <PageShell title="إكمال الملف الشخصي">{!accessToken ? <Notice>سجّل الدخول أولًا لإكمال بياناتك.</Notice> : <SectionCard><Notice tone="muted">أكمل الاسم والمدينة لإتمام إعداد حسابك.</Notice><Field label="الاسم" value={name} onChangeText={(v) => { setName(v); if (nameError) setNameError(''); }} editable={!loading && !busy} error={nameError}/><Field label="المدينة" value={city} onChangeText={(v) => { setCity(v); if (cityError) setCityError(''); }} editable={!loading && !busy} error={cityError}/><Field label="رقم الهاتف (اختياري)" value={phone} onChangeText={(v) => { setPhone(v); if (phoneError) setPhoneError(''); }} keyboardType="phone-pad" maxLength={30} editable={!loading && !busy} error={phoneError}/><PrimaryButton label="حفظ ومتابعة" onPress={() => void save()} busy={busy} disabled={loading || busy}/>{error ? <Notice>{error}</Notice> : null}{loadFailed ? <PrimaryButton label="إعادة محاولة التحميل" variant="secondary" onPress={() => void load()} disabled={loading || busy}/> : null}<PrimaryButton label="تسجيل الخروج" variant="secondary" onPress={() => void signOut()} disabled={busy}/></SectionCard>}</PageShell>;
}
