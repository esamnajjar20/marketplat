import { getMobileImagePickerQuality } from '@/lib/connectivity-state';
import { useAppTheme } from '@/theme/ThemeProvider';
import { invalidateNavigationCapabilities } from '@/lib/navigation-policy';
import { AppImage } from '@/components/AppImage';
import { AppText as Text } from '@/components/ui/AppText';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { useState } from 'react';
import { View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { pushOnce } from '@/lib/navigation';
import { useAuthSession, useAuthStatus, useAuthUser } from '@/features/auth/AuthContext';
import { fetchMyServiceProvider, saveMyServiceProvider, type ServiceProviderProfile } from '@/features/services/providers.api';
import { uploadServiceProviderLogo } from '@/features/services/service-management.api';
import { Field, Notice, PageShell, PrimaryButton, SectionCard } from '@/components/ui';
import { fontSizes, spacing, fontWeights, radius } from '@/theme/tokens';
import { normalizePickedImage } from '@/lib/normalize-image-asset';
import { useAsyncResource } from '@/hooks/useAsyncResource';
const hours = {
  sun: null, mon: null, tue: null, wed: null, thu: null, fri: null, sat: null
} as const;
export default function ServiceProviderProfileScreen() {
  const { colors } = useAppTheme();
  const { user } = useAuthUser();
  const { accessToken, csrfToken } = useAuthSession();
  const { isRestoring } = useAuthStatus();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [phone, setPhone] = useState('');
  const [cities, setCities] = useState('');
  const [businessType, setBusinessType] = useState<'INDIVIDUAL' | 'SMALL_BUSINESS'>('INDIVIDUAL');
  const [availability, setAvailability] = useState<'AVAILABLE' | 'BUSY' | 'UNAVAILABLE'>('AVAILABLE');
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const [message, setMessage] = useState('');
  const [logoBusy, setLogoBusy] = useState(false);
  // دورة الجلب الموحّدة؛ حقول النموذج تُهيَّأ من الملف المُحمَّل.
  const resource = useAsyncResource<ServiceProviderProfile | null>(
    async () => {
      const p = await fetchMyServiceProvider(accessToken as string);
      setName(p?.businessName || '');
      setDescription(p?.description || '');
      setPhone(p?.contactPhone || '');
      setCities(p?.serviceAreaCities?.join('، ') || '');
      setBusinessType(p?.businessType === 'SMALL_BUSINESS' ? 'SMALL_BUSINESS' : 'INDIVIDUAL');
      setAvailability(p?.availabilityStatus === 'BUSY' || p?.availabilityStatus === 'UNAVAILABLE' ? p.availabilityStatus : 'AVAILABLE');
      return p;
    },
    {
      key: accessToken ? (user?.id ?? 'anon') : '',
      manual: !accessToken,
      tag: 'service-provider-profile',
      mapError: (e) => (e instanceof Error && e.message ? e.message : 'تعذر تحميل ملف مقدم الخدمة.'),
    },
  );
  const { data: profile, loading, setData, reload } = resource;
  const error = actionError || resource.error || '';
  const chooseLogo = async () => {
    if (!accessToken)
      return pushOnce('/login');
    if (!user?.emailVerified) {
      setActionError('أكد بريدك الإلكتروني قبل رفع الشعار.');
      return;
    }
    setLogoBusy(true);
    setActionError('');
    try {
      const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permission.granted)
        throw new Error('اسمح للتطبيق بالوصول إلى الصور.');
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'], allowsEditing: true, aspect: [1, 1], quality: getMobileImagePickerQuality()
      });
      if (result.canceled || !result.assets[0])
        return;
      const asset = result.assets[0];
      if (asset.fileSize && asset.fileSize > 5 * 1024 * 1024)
        throw new Error('حجم الصورة يجب ألا يتجاوز 5 ميغابايت.');
      await uploadServiceProviderLogo(normalizePickedImage(asset, 'provider-logo'), accessToken, csrfToken);
      const updated = await fetchMyServiceProvider(accessToken);
      setData(updated);
      setMessage('تم تحديث شعار مقدم الخدمة.');
    }
    catch (e) {
      setActionError(e instanceof Error ? e.message : 'تعذر رفع الشعار.');
    }
    finally {
      setLogoBusy(false);
    }
  };
  const save = async () => {
    if (!accessToken) {
      pushOnce('/login');
      return;
    }
    if (!user?.emailVerified) {
      setActionError('أكد بريدك الإلكتروني قبل إنشاء ملف مقدم الخدمة.');
      return;
    }
    const area = Array.from(new Set(cities.split(/[،,]/).map(s => s.trim()).filter(Boolean)));
    if (area.length > 30) {
      setActionError('الحد الأقصى 30 مدينة/منطقة خدمة.');
      return;
    }
    if (name.trim().length < 2) {
      setActionError('أدخل اسم النشاط (حرفان على الأقل).');
      return;
    }
    if (description.trim().length < 10) {
      setActionError('أدخل وصفًا للنشاط من 10 أحرف على الأقل.');
      return;
    }
    if (phone.trim().length < 6) {
      setActionError('أدخل رقم تواصل صحيحًا (6 أرقام على الأقل).');
      return;
    }
    if (area.length === 0) {
      setActionError('أدخل مدينة أو منطقة خدمة واحدة على الأقل.');
      return;
    }
    setBusy(true);
    setActionError('');
    setMessage('');
    try {
      const p = await saveMyServiceProvider({
        businessName: name.trim(), businessType, description: description.trim(), serviceAreaCities: area, contactPhone: phone.trim(), availabilityStatus: availability, ...(!profile ? { workingHours: hours as Record<string, {
            open: string;
            close: string;
          } | null> } : {})
      }, !!profile, accessToken, csrfToken);
      setData(p);
      invalidateNavigationCapabilities();
      setMessage('تم حفظ ملف مقدم الخدمة. يمكنك الآن إدارة خدماتك.');
    }
    catch (e) {
      setActionError(e instanceof Error ? e.message : 'تعذر حفظ الملف. قد تحتاج أولًا إلى إنشاء ملف بائع.');
    }
    finally {
      setBusy(false);
    }
  };
  return <PageShell title="ملف مقدم الخدمة">{!accessToken && isRestoring ? <Notice tone="muted">جارٍ استعادة الجلسة…</Notice> : !accessToken ? <><Notice>سجّل الدخول للمتابعة.</Notice><PrimaryButton label="تسجيل الدخول" onPress={() => pushOnce('/login')}/></> : loading ? <Notice tone="muted">جارٍ تحميل الملف…</Notice> : <SectionCard>{profile ? <View style={{
    alignItems: 'center', gap: spacing.sm
  }}>{profile.logoUrl ? <AppImage uri={profile.logoUrl} style={{
    width: 84, height: 84, borderRadius: radius.hero
  }}/> : null}<PrimaryButton label={logoBusy ? 'جارٍ رفع الشعار…' : 'رفع/تغيير شعار مقدم الخدمة'} variant="secondary" onPress={() => void chooseLogo()} busy={logoBusy}/></View> : null}<Text tone="ink" strong size={18}>{profile ? 'تعديل بيانات النشاط' : 'إنشاء ملف مقدم خدمة'}</Text><Field label="اسم النشاط" value={name} onChangeText={setName} maxLength={100} placeholder="اسم النشاط أو مقدم الخدمة"/><Field label="وصف النشاط" value={description} onChangeText={setDescription} multiline maxLength={1000} placeholder="اشرح خدماتك وخبرتك"/><Field label="رقم التواصل" value={phone} onChangeText={setPhone} maxLength={30} placeholder="رقم هاتف متاح للعملاء" keyboardType="phone-pad"/><Field label="مدن/مناطق الخدمة (افصل بينها بفاصلة)" value={cities} onChangeText={setCities} placeholder="غزة، النصيرات، دير البلح"/><Text tone="ink" strong>نوع النشاط</Text><View style={{
    flexDirection: 'row', gap: spacing.sm
  }}>{([['INDIVIDUAL', 'فردي'], ['SMALL_BUSINESS', 'مشروع صغير']] as const).map(([v, l]) => <Pressable accessibilityRole="button" key={v} onPress={() => setBusinessType(v)} style={{
    flex: 1, padding: spacing.md, borderRadius: radius.sm, backgroundColor: businessType === v ? colors.brandSoft : colors.surface, borderWidth: 1, borderColor: colors.border
  }}><Text style={{
    textAlign: 'center', color: colors.ink, fontWeight: fontWeights.bold
  }}>{l}</Text></Pressable>)}</View><Text tone="ink" strong>حالة التوفر</Text><View style={{
    flexDirection: 'row', gap: spacing.sm
  }}>{([['AVAILABLE', 'متاح'], ['BUSY', 'مشغول'], ['UNAVAILABLE', 'غير متاح']] as const).map(([v, l]) => <Pressable accessibilityRole="button" key={v} onPress={() => setAvailability(v)} style={{
    flex: 1, padding: spacing.sm, borderRadius: radius.sm, backgroundColor: availability === v ? colors.brandSoft : colors.surface, borderWidth: 1, borderColor: colors.border
  }}><Text style={{
    textAlign: 'center', fontSize: fontSizes[12], color: colors.ink
  }}>{l}</Text></Pressable>)}</View><PrimaryButton label={profile ? 'حفظ التعديلات' : 'إنشاء ملف مقدم الخدمة'} onPress={() => void save()} busy={busy}/>{error ? <Notice>{error}</Notice> : null}{resource.error && !actionError ? <PrimaryButton label="إعادة محاولة التحميل" variant="secondary" onPress={() => void reload()}/> : null}{message ? <Notice tone="success">{message}</Notice> : null}{profile ? <><PrimaryButton label="إدارة خدماتي" variant="secondary" onPress={() => pushOnce('/my-services')}/><PrimaryButton label="إحصاءات مقدم الخدمة" variant="secondary" onPress={() => pushOnce('/service-provider-analytics')}/><PrimaryButton label="أنواع الخدمات وخصائصها" variant="secondary" onPress={() => pushOnce('/service-types')}/><PrimaryButton label="ساعات عمل مقدم الخدمة" variant="secondary" onPress={() => pushOnce('/service-provider-hours')}/></> : null}</SectionCard>}</PageShell>;
}
