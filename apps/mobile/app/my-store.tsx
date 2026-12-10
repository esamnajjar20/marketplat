import { getMobileImagePickerQuality } from '@/lib/connectivity-state';
import type { ColorPalette } from '@/theme/tokens';
import { useAppTheme } from '@/theme/ThemeProvider';
import { invalidateNavigationCapabilities } from '@/lib/navigation-policy';
import { AppImage } from '@/components/AppImage';
import { AppText as Text } from '@/components/ui/AppText';
import { EmptyState, ErrorState, LoadingState, Notice, PageShell, PrimaryButton, SectionCard, SectionHeader } from '@/components/ui';
import { AppIcon } from '@/components/Icons';
import { useRef, useState, useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { pushOnce } from '@/lib/navigation';
import * as ImagePicker from 'expo-image-picker';
import { useAuthActions, useAuthSession, useAuthStatus, useAuthUser } from '@/features/auth/AuthContext';
import { ApiError } from '@/api/client';
import { createStore, fetchMyStore, updateMyStore, uploadMyStoreImage, type StoreSummary } from '@/features/commerce/commerce.api';
import { radius, spacing } from '@/theme/tokens';
import { normalizePickedImage } from '@/lib/normalize-image-asset';
import { showToast } from '@/lib/toast';
import { COPY } from '@/lib/copy';
import { useAsyncResource } from '@/hooks/useAsyncResource';
import { StoreIdentity } from '@/components/my-store/StoreIdentity';
import { StoreDetailsForm } from '@/components/my-store/StoreDetailsForm';
import { StoreManagementSections } from '@/components/my-store/StoreManagementSections';

export default function MyStoreScreen() {
  const { colors } = useAppTheme();
  const s = useMemo(() => createThemeS(colors), [colors]);
  const { user } = useAuthUser();
  const { csrfToken } = useAuthSession();
  const { isRestoring } = useAuthStatus();
  const { getAccessToken } = useAuthActions();
  const dirtyRef = useRef(false);
  const submittingRef = useRef(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [city, setCity] = useState('');
  const [address, setAddress] = useState('');
  const [phone, setPhone] = useState('');
  const [saving, setSaving] = useState(false);
  const [imageBusy, setImageBusy] = useState<'logo' | 'cover' | null>(null);
  // دورة الجلب الموحّدة؛ 404 = «لا يوجد متجر بعد» (حالة طبيعية لا خطأ).
  const resource = useAsyncResource<StoreSummary | null>(
    async () => {
      const token = getAccessToken();
      if (!token) return null;
      try {
        const result = await fetchMyStore(token);
        if (result && !dirtyRef.current) {
          setName(result.name);
          setDescription(result.description || '');
          setCity(result.city || '');
          setAddress(result.address || '');
          setPhone(result.phone || '');
        }
        return result;
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) return null;
        throw e;
      }
    },
    {
      key: user?.id ?? '',
      manual: isRestoring,
      tag: 'my-store',
      mapError: (e) => (e instanceof Error && e.message ? e.message : 'تعذر تحميل بيانات المتجر.'),
    },
  );
  const { data: store, loading, error, reload, setData: setStore } = resource;
  const submit = async () => {
    const token = getAccessToken();
    if (!token) {
      pushOnce('/login');
      return;
    }
    if (name.trim().length < 2 || description.trim().length < 10 || description.trim().length > 1000 || !city.trim() || phone.trim().length < 7) {
      showToast('تحقق من البيانات', 'اسم المتجر حرفان على الأقل، والوصف من 10 إلى 1000 حرف، والمدينة مطلوبة، ورقم الهاتف 7 أرقام على الأقل.', 'info');
      return;
    }
    if (submittingRef.current) return;
    submittingRef.current = true;
    setSaving(true);
    try {
      const wasUpdate = !!store;
      const base = {
        name: name.trim(), description: description.trim(), city: city.trim(), phone: phone.trim()
      };
      const payload = wasUpdate ? {
        ...base, address: address.trim()
      } : address.trim() ? {
        ...base, address: address.trim()
      } : base;
      const result = wasUpdate ? await updateMyStore(payload, token, csrfToken) : await createStore(payload, token, csrfToken);
      setStore(result);
      if (!wasUpdate)
        invalidateNavigationCapabilities();
      dirtyRef.current = false;
      showToast('تم الحفظ', wasUpdate ? 'تم تحديث بيانات المتجر.' : 'تم إنشاء المتجر/إرسال طلبه بنجاح.', 'success');
    }
    catch (e) {
      if (!store && e instanceof ApiError && (e.code === 'STORE_ALREADY_EXISTS' || e.status === 409)) {
        dirtyRef.current = false;
        showToast('لديك متجر بالفعل', 'تم إنشاء متجرك سابقًا. نحدّث الصفحة لعرضه.', 'info');
        void reload();
        return;
      }
      showToast('تعذر حفظ المتجر', e instanceof Error ? e.message : COPY.tryAgain, 'error');
    }
    finally {
      submittingRef.current = false;
      setSaving(false);
    }
  };
  const chooseImage = async (kind: 'logo' | 'cover') => {
    const token = getAccessToken();
    if (!token)
      return pushOnce('/login');
    setImageBusy(kind);
    try {
      const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permission.granted) {
        showToast('إذن مطلوب', 'اسمح للتطبيق بالوصول إلى الصور لاختيار صورة المتجر.', 'info');
        return;
      }
      const picked = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'], allowsEditing: true, aspect: kind === 'logo' ? [1, 1] : [16, 9], quality: getMobileImagePickerQuality()
      });
      if (picked.canceled || !picked.assets[0])
        return;
      const asset = picked.assets[0];
      if (asset.fileSize && asset.fileSize > 5 * 1024 * 1024) {
        showToast('الصورة كبيرة', 'اختر صورة بحجم 5 ميغابايت أو أقل.', 'info');
        return;
      }
      const updated = await uploadMyStoreImage(kind, normalizePickedImage(asset, `store-${kind}`), token, csrfToken);
      setStore(updated);
      showToast('تم التحديث', kind === 'logo' ? 'تم تحديث شعار المتجر.' : 'تم تحديث غلاف المتجر.', 'success');
    }
    catch (e) {
      showToast('تعذر رفع الصورة', e instanceof Error ? e.message : 'تحقق من الاتصال وحاول مرة أخرى.', 'error');
    }
    finally {
      setImageBusy(null);
    }
  };
  if (isRestoring)
    return <PageShell title="إدارة متجري"><LoadingState message="جارٍ التحقق من الحساب…" /></PageShell>;
  if (!user)
    return <PageShell title="إدارة متجري"><EmptyState title="سجّل الدخول لإدارة متجرك" description="بيانات المتجر ومظهره وأدوات إدارته" actionLabel="تسجيل الدخول" onAction={() => pushOnce('/login')}/></PageShell>;
  const details = { name, description, city, address, phone };
  const setters = { name: setName, description: setDescription, city: setCity, address: setAddress, phone: setPhone };
  const updateDetail = (key: keyof typeof details, value: string) => {
    dirtyRef.current = true;
    setters[key](value);
  };

  return (
    <PageShell title="إدارة متجري">
      {loading ? <LoadingState message="جارٍ تحميل بيانات المتجر…" /> : error ? <ErrorState description={error} onAction={() => void reload()} /> : (
        <>
          {store ? (
            <>
              <StoreIdentity store={store} onPreview={() => pushOnce({ pathname: '/stores/[id]', params: { id: store.id } })} />
              <StoreManagementSections hasStore />
              <SectionCard>
                <SectionHeader title="مظهر المتجر" subtitle="حدّث الغلاف أو الشعار الذي يراه العملاء." />
                {store.coverImageUrl ? (
                  <AppImage uri={store.coverImageUrl} style={s.cover} resizeMode="cover" accessibilityLabel="غلاف المتجر الحالي" />
                ) : (
                  <View style={[s.cover, s.coverPlaceholder]}>
                    <AppIcon name="image" size={26} color={colors.brandOnSoft} />
                    <Text style={{ color: colors.brandOnSoft }}>لا توجد صورة غلاف</Text>
                  </View>
                )}
                <View style={s.imageActions}>
                  <PrimaryButton label="تغيير الغلاف" variant="secondary" busy={imageBusy === 'cover'} disabled={!!imageBusy} onPress={() => void chooseImage('cover')} />
                  <PrimaryButton label="تغيير الشعار" variant="secondary" busy={imageBusy === 'logo'} disabled={!!imageBusy} onPress={() => void chooseImage('logo')} />
                </View>
              </SectionCard>
            </>
          ) : (
            <Notice tone="muted">لا يوجد متجر باسمك. يمكنك إنشاء متجر أو فتح المتاجر التي تعمل بها كعضو في الفريق.</Notice>
          )}
          <StoreDetailsForm title={store ? 'بيانات المتجر' : 'بيانات متجرك الجديد'} details={details} update={updateDetail} submitLabel={store ? 'حفظ التعديلات' : 'إنشاء المتجر'} busy={saving} onSubmit={() => void submit()} />
          {!store ? <StoreManagementSections hasStore={false} /> : null}
        </>
      )}
    </PageShell>
  );
}

const createThemeS = (colors: ColorPalette) => StyleSheet.create({
  cover: { width: '100%', aspectRatio: 16 / 7, borderRadius: radius.md, backgroundColor: colors.border },
  coverPlaceholder: { alignItems: 'center', justifyContent: 'center', gap: spacing.xs, backgroundColor: colors.brandSoft },
  imageActions: { gap: spacing.sm },
});
