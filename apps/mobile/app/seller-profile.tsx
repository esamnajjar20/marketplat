import { useAppTheme } from '@/theme/ThemeProvider';
import { invalidateNavigationCapabilities } from '@/lib/navigation-policy';
import { AppText as Text } from '@/components/ui/AppText';
import { useRef, useState } from 'react';
import { Switch, View } from 'react-native';

import { pushOnce } from '@/lib/navigation';
import { useAuthSession, useAuthStatus, useAuthUser } from '@/features/auth/AuthContext';
import { createSellerProfile, fetchMySellerProfile, updateSellerProfile, type SellerProfile } from '@/features/account/seller.api';
import { ErrorState, Field, LoadingState, Notice, PageShell, PrimaryButton, SectionCard } from '@/components/ui';
import { fontSizes, spacing, fontWeights } from '@/theme/tokens';
import { useAsyncResource } from '@/hooks/useAsyncResource';
import { sellerProfileEditorState } from '@/features/account/seller-profile-editor-state';
export default function SellerProfileScreen() {
  const { colors } = useAppTheme();
  const { user } = useAuthUser();
  const { accessToken, csrfToken } = useAuthSession();
  const { isRestoring } = useAuthStatus();
  const submitting = useRef(false);
  const ownerRef = useRef(user?.id);
  ownerRef.current = user?.id;
  const [name, setName] = useState('');
  const [bio, setBio] = useState('');
  const [terms, setTerms] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const [message, setMessage] = useState('');
  // دورة الجلب الموحّدة؛ حقول النموذج تُهيَّأ من الملف المُحمَّل.
  const resource = useAsyncResource<{ profile: SellerProfile | null }>(
    async (signal) => {
      const p = await fetchMySellerProfile(accessToken as string, user?.id);
      if (!signal?.aborted) {
        setName(p?.displayName || '');
        setBio(p?.bio || '');
        setTerms(false);
        setActionError('');
        setMessage('');
      }
      return { profile: p };
    },
    {
      key: `${user?.id ?? ''}|${accessToken ? 1 : 0}`,
      manual: !accessToken || isRestoring,
      tag: 'seller-profile',
      mapError: (e) => (e instanceof Error && e.message ? e.message : 'تعذر تحميل ملف البائع.'),
    },
  );
  const { data, loading, reload, setData } = resource;
  const profile = data?.profile;
  const state = sellerProfileEditorState({ restoring: isRestoring, signedIn: Boolean(accessToken), loading, loaded: Boolean(data), error: Boolean(resource.error) });
  const save = async () => {
    if (!accessToken) {
      pushOnce('/login');
      return;
    }
    if (!user?.emailVerified) {
      setActionError('أكد بريدك الإلكتروني قبل إنشاء ملف البائع.');
      return;
    }
    if (name.trim().length < 2) {
      setActionError('اسم العرض يجب أن يتكون من حرفين على الأقل.');
      return;
    }
    if (state !== 'form' || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setActionError('');
    setMessage('');
    try {
      const p = profile ? await updateSellerProfile({
        displayName: name.trim(), bio: bio.trim() || null
      }, accessToken, csrfToken) : await createSellerProfile({
        displayName: name.trim(), bio: bio.trim(), agreedToSellerTerms: true
      }, accessToken, csrfToken);
      if (ownerRef.current !== user?.id) return;
      setData({ profile: p });
      invalidateNavigationCapabilities();
      setMessage('تم حفظ ملف البائع. يمكنك الآن متابعة إعداد ملف مقدم الخدمة أو المتجر.');
    }
    catch (e) {
      if (ownerRef.current === user?.id) setActionError(e instanceof Error ? e.message : 'تعذر حفظ الملف.');
    }
    finally {
      submitting.current = false;
      setBusy(false);
    }
  };
  return <PageShell title="ملف البائع">{state === 'sign-in' ? <><Notice>سجّل الدخول لإعداد ملف البائع.</Notice><PrimaryButton label="تسجيل الدخول" onPress={() => pushOnce('/login')}/></> : state === 'loading' ? <LoadingState message="جارٍ تحميل الملف…" /> : state === 'error' ? <ErrorState title="تعذر تحميل ملف البائع" onAction={() => void reload()} /> : <SectionCard><Text style={{
    textAlign: 'right', fontWeight: fontWeights.bold, fontSize: fontSizes[18], color: colors.ink, marginBottom: spacing.xs
  }}>{profile ? 'تعديل ملف البائع' : 'إنشاء ملف بائع'}</Text><Field label="اسم العرض" value={name} onChangeText={setName} maxLength={50} placeholder="الاسم الذي يظهر للعملاء"/><Field label="نبذة مختصرة" value={bio} onChangeText={setBio} multiline maxLength={300} placeholder="عرّف العملاء بك وبنشاطك"/>{!profile ? <View style={{
    flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: spacing.sm
  }}><Switch accessibilityLabel="أوافق على شروط البائع" value={terms} onValueChange={setTerms} trackColor={{ true: colors.brand }}/><Text style={{
    flex: 1, textAlign: 'right', color: colors.ink
  }}>أوافق على شروط البائع وأفهم أن بياناتي ستظهر وفق سياسة المنصة.</Text></View> : null}<PrimaryButton label={profile ? 'حفظ التعديلات' : 'إنشاء ملف البائع'} onPress={() => {
    if (!profile && !terms) {
      setActionError('يجب الموافقة على شروط البائع للمتابعة.');
      return;
    }
    void save();
  }} busy={busy}/>{profile ? <PrimaryButton label="إعداد ملف مقدم الخدمة" variant="secondary" onPress={() => pushOnce('/service-provider-profile')}/> : null}</SectionCard>}{state === 'form' && actionError ? <Notice>{actionError}</Notice> : null}{state === 'form' && message ? <Notice tone="success">{message}</Notice> : null}</PageShell>;
}
