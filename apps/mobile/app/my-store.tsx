import { getMobileImagePickerQuality } from '@/lib/connectivity-state';
import type { ColorPalette } from '@/theme/tokens';
import { useAppTheme } from '@/theme/ThemeProvider';
import { invalidateNavigationCapabilities } from '@/lib/navigation-policy';
import { AppImage } from '@/components/AppImage';
import { AppText as Text } from '@/components/ui/AppText';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { Badge, EmptyState, ErrorState, Field, LoadingState, PageShell } from '@/components/ui';
import { AppIcon, type GlyphName } from '@/components/Icons';
import { useRef, useState, useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { pushOnce } from '@/lib/navigation';
import * as ImagePicker from 'expo-image-picker';
import { useAuthActions, useAuthSession, useAuthStatus, useAuthUser } from '@/features/auth/AuthContext';
import { ApiError } from '@/api/client';
import { createStore, fetchMyStore, updateMyStore, uploadMyStoreImage, type StoreSummary } from '@/features/commerce/commerce.api';
import { fontSizes, radius, spacing, fontWeights } from '@/theme/tokens';
import { statusLabel } from '@/lib/status-labels';
import { normalizePickedImage } from '@/lib/normalize-image-asset';
import { showToast } from '@/lib/toast';
import { COPY } from '@/lib/copy';
import { useAsyncResource } from '@/hooks/useAsyncResource';
const MANAGE_LINKS: { route: string; icon: GlyphName; title: string; sub: string }[] = [
  { route: '/my-store-analytics', icon: 'chart', title: 'إحصاءات المتجر', sub: 'الزيارات والمتابعون والمنتجات' },
  { route: '/my-products', icon: 'product', title: 'منتجاتي', sub: 'إضافة المنتجات وتعديل المخزون والأسعار' },
  { route: '/seller-orders', icon: 'orders', title: 'طلبات متجري', sub: 'مراجعة طلبات الشراء وتحديث حالاتها' },
  { route: '/my-sales', icon: 'wallet', title: 'مبيعاتي', sub: 'سجل المبيعات والإيرادات والمدفوعات المستحقة' },
  { route: '/store-collections', icon: 'clipboard', title: 'مجموعات المنتجات', sub: 'تنظيم المنتجات في مجموعات ظاهرة للزوار' },
  { route: '/store-promotions', icon: 'megaphone', title: 'العروض الترويجية', sub: 'إنشاء الخصومات وإدارة العروض' },
  { route: '/store-team', icon: 'following', title: 'فريق المتجر', sub: 'دعوة الأعضاء وإدارة الصلاحيات' },
  { route: '/store-hours', icon: 'time', title: 'ساعات العمل', sub: 'تحديد أوقات الفتح والإغلاق لكل يوم' },
];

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
  if (!user)
    return <PageShell title="إدارة متجري"><EmptyState title="سجّل الدخول لإدارة متجرك" description="بيانات المتجر ومظهره وأدوات إدارته" actionLabel="تسجيل الدخول" onAction={() => pushOnce('/login')}/></PageShell>;
  return <PageShell title="إدارة متجري"><View style={s.content}>
{loading ? <LoadingState message="جاري تحميل بيانات المتجر…"/> : error ? <ErrorState description={error} onAction={() => void reload()}/> : <>
{store ? <><View style={s.images}>{store.coverImageUrl ? <AppImage uri={store.coverImageUrl} style={s.cover}/> : <View style={[s.cover, s.coverPlaceholder]}><AppIcon name="image" size={26} color={colors.brandOnSoft} /><Text style={s.glyph}>غلاف المتجر</Text></View>}<Pressable accessibilityRole="button" disabled={!!imageBusy} onPress={() => void chooseImage('cover')} style={s.imageButton}><Text style={s.imageButtonText}>{imageBusy === 'cover' ? 'جاري الرفع…' : 'تغيير الغلاف'}</Text></Pressable><View style={s.logoRow}>{store.logoUrl ? <AppImage uri={store.logoUrl} style={s.logo}/> : <View style={[s.logo, s.logoPlaceholder]}><AppIcon name="store" size={24} color={colors.brandOnSoft} /></View>}<View style={s.logoText}><Text style={s.label}>شعار المتجر</Text><Text style={s.muted}>PNG أو JPEG أو WebP</Text></View><Pressable accessibilityRole="button" disabled={!!imageBusy} onPress={() => void chooseImage('logo')} style={s.imageButton}><Text style={s.imageButtonText}>{imageBusy === 'logo' ? 'جاري الرفع…' : 'تغيير الشعار'}</Text></Pressable></View></View>
<View style={s.sectionHeading}><View style={s.statusRow}><Text style={s.sectionTitle}>إدارة المتجر</Text><Badge label={statusLabel(store.status)} tone={store.status === 'ACTIVE' ? 'success' : 'muted'} /></View><Text style={s.muted}>اختر القسم الذي تريد العمل عليه</Text></View><View style={s.quickActions}>{MANAGE_LINKS.map((link) => <Pressable key={link.route} accessibilityRole="button" onPress={() => pushOnce(link.route as never)} style={s.quickAction}><View style={s.quickIcon}><AppIcon name={link.icon} size={20} color={colors.brandOnSoft} /></View><View style={s.quickBody}><Text style={s.quickTitle}>{link.title}</Text><Text style={s.muted}>{link.sub}</Text></View><AppIcon name="forward" size={18} color={colors.mutedSoft} /></Pressable>)}<Pressable accessibilityRole="button" onPress={() => pushOnce(`/stores/${encodeURIComponent(store.id)}`)} style={s.quickAction}><View style={s.quickIcon}><AppIcon name="store" size={20} color={colors.brandOnSoft} /></View><View style={s.quickBody}><Text style={s.quickTitle}>معاينة صفحة المتجر</Text><Text style={s.muted}>شاهد الصفحة كما يراها المشترون</Text></View><AppIcon name="forward" size={18} color={colors.mutedSoft} /></Pressable></View></> : <><Text style={s.note}>لا يوجد متجر باسمك حاليًا. يمكنك إنشاء متجر أو فتح المتاجر التي تعمل بها كعضو في الفريق.</Text><Pressable accessibilityRole="button" onPress={() => pushOnce('/my-stores')} style={s.quickAction}><Text style={s.quickTitle}>المتاجر التي أعمل بها</Text><Text style={s.muted}>افتح المتاجر التي منحتك عضوية نشطة</Text></Pressable><Pressable accessibilityRole="button" onPress={() => pushOnce('/store-invites')} style={s.quickAction}><Text style={s.quickTitle}>دعوات المتاجر</Text><Text style={s.muted}>راجع الدعوات المرسلة إلى حسابك</Text></Pressable></>}
<Field label="اسم المتجر" value={name} onChangeText={(value) => {
      dirtyRef.current = true;
      setName(value);
    }} maxLength={100} placeholder="اسم المتجر"/><Field label="وصف المتجر" value={description} onChangeText={(value) => {
      dirtyRef.current = true;
      setDescription(value);
    }} maxLength={1000} multiline placeholder="عرّف العملاء بمتجرك"/><Text style={s.muted}>{description.length}/1000</Text><Field label="المدينة" value={city} onChangeText={(value) => {
      dirtyRef.current = true;
      setCity(value);
    }} maxLength={100} placeholder="المدينة"/><Field label="العنوان (اختياري)" value={address} onChangeText={(value) => {
      dirtyRef.current = true;
      setAddress(value);
    }} maxLength={200} placeholder="العنوان"/><Field label="رقم الهاتف" value={phone} onChangeText={(value) => {
      dirtyRef.current = true;
      setPhone(value);
    }} maxLength={20} keyboardType="phone-pad" placeholder="رقم التواصل"/><Pressable accessibilityRole="button" disabled={saving} onPress={() => void submit()} style={[s.primary, saving && s.disabled]}><Text style={s.primaryText}>{saving ? 'جاري الحفظ…' : store ? 'حفظ التعديلات' : 'إنشاء المتجر'}</Text></Pressable>
</>}</View></PageShell>;
}
const createThemeS = (colors: ColorPalette) => StyleSheet.create({
  content: { gap: spacing.md }, sectionHeading: {
    gap: spacing.xs, marginTop: spacing.sm, marginBottom: spacing.xs
  }, sectionTitle: {
    fontSize: fontSizes[17], fontWeight: fontWeights.bold, color: colors.ink, textAlign: 'right'
  }, note: {
    fontSize: fontSizes[13], color: colors.muted, textAlign: 'right', lineHeight: 21
  }, label: {
    fontSize: fontSizes[14], fontWeight: fontWeights.bold, color: colors.ink, textAlign: 'right', marginTop: spacing.sm
  }, input: {
    minHeight: 50, padding: spacing.md, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, color: colors.ink, fontSize: fontSizes[15], writingDirection: 'rtl'
  }, multiline: {
    minHeight: 110, textAlignVertical: 'top'
  }, primary: {
    backgroundColor: colors.brand, borderRadius: radius.md, padding: spacing.md, alignItems: 'center', marginTop: spacing.md
  }, primaryText: {
    color: colors.onBrand, fontWeight: fontWeights.bold
  }, disabled: { opacity: .6 }, muted: {
    fontSize: fontSizes[13], color: colors.muted, textAlign: 'right', lineHeight: 20
  }, images: {
    gap: spacing.sm, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: radius.lg, padding: spacing.md
  }, cover: {
    width: '100%', height: 130, borderRadius: radius.md, backgroundColor: colors.border
  }, coverPlaceholder: {
    alignItems: 'center', justifyContent: 'center', backgroundColor: colors.brandSoft
  }, glyph: {
    color: colors.brandOnSoft, fontWeight: fontWeights.bold
  }, imageButton: {
    backgroundColor: colors.brandSoft, borderRadius: radius.sm, paddingHorizontal: spacing.md, paddingVertical: spacing.md, alignItems: 'center'
  }, imageButtonText: {
    color: colors.brandOnSoft, fontWeight: fontWeights.bold, fontSize: fontSizes[12]
  }, logoRow: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingTop: spacing.sm
  }, logo: {
    width: 58, height: 58, borderRadius: radius.md, backgroundColor: colors.border
  }, logoPlaceholder: {
    alignItems: 'center', justifyContent: 'center', backgroundColor: colors.brandSoft
  }, logoText: {
    flex: 1, alignItems: 'flex-start', gap: spacing.xs
  }, statusRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm
  }, quickActions: { gap: spacing.sm }, quickAction: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.md, padding: spacing.md, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: radius.lg, shadowColor: colors.ink, shadowOpacity: .035, shadowRadius: 8, shadowOffset: {
      width: 0, height: 2
    }, elevation: 1
  }, quickIcon: {
    width: 40, height: 40, borderRadius: 20, backgroundColor: colors.brandSoft, alignItems: 'center', justifyContent: 'center'
  }, quickBody: {
    flex: 1, gap: spacing.xxs
  }, quickTitle: {
    fontSize: fontSizes[14], fontWeight: fontWeights.bold, color: colors.ink, textAlign: 'right'
  }
});
