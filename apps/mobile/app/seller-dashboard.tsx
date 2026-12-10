import { useAppTheme } from '@/theme/ThemeProvider';
import { AppText as Text } from '@/components/ui/AppText';
import { View } from 'react-native';
import { pushOnce } from '@/lib/navigation';
import { useAuthSession, useAuthStatus, useAuthUser } from '@/features/auth/AuthContext';
import { fetchMyStore, fetchMyStoreAnalytics, type StoreAnalytics, type StoreSummary } from '@/features/commerce/commerce.api';
import { fetchMySellerProfile, type SellerProfile } from '@/features/account/seller.api';
import { EmptyState, Notice, PageShell, PrimaryButton, SectionCard } from '@/components/ui';
import { fontSizes, radius, spacing, typography, fontWeights } from '@/theme/tokens';
import { useAsyncResource } from '@/hooks/useAsyncResource';

type DashboardData = {
  store: StoreSummary | null;
  profile: SellerProfile | null;
  storeLoadError: string;
  profileError: string;
};
function Metric({ label, value }: {
  label: string;
  value: string | number;
}) {
  const { colors } = useAppTheme();
  return <View style={{
    flexGrow: 1, flexBasis: '46%', minWidth: 120, padding: spacing.md, borderRadius: radius.card, backgroundColor: colors.brandSoft, borderWidth: 1, borderColor: colors.border, gap: spacing.xs
  }}><Text size={12} style={{ color: colors.brandOnSoft }}>{label}</Text><Text style={{
    color: colors.brandOnSoft, textAlign: 'right', fontSize: fontSizes[20], fontWeight: fontWeights.bold
  }}>{value}</Text></View>;
}
export default function SellerDashboardScreen() {
  const { colors } = useAppTheme();
  const { user } = useAuthUser();
  const { accessToken } = useAuthSession();
  const { isRestoring } = useAuthStatus();
  // دورة الجلب الموحّدة. فشل جزئي (متجر أو ملف) يبقى جزءًا من البيانات لا خطأً شاملًا.
  const resource = useAsyncResource<DashboardData>(
    async () => {
      if (!accessToken) throw new Error('سجّل الدخول لعرض لوحة البائع.');
      const [storeResult, profileResult] = await Promise.allSettled([
        fetchMyStore(accessToken),
        fetchMySellerProfile(accessToken, user?.id),
      ]);
      const store = storeResult.status === 'fulfilled' ? storeResult.value : null;
      const profile = profileResult.status === 'fulfilled' ? profileResult.value : null;
      return {
        store,
        profile,
        storeLoadError: storeResult.status === 'rejected'
          ? (storeResult.reason instanceof Error ? storeResult.reason.message : 'تعذر تحميل بيانات المتجر.')
          : '',
        profileError: profileResult.status === 'rejected'
          ? (profileResult.reason instanceof Error ? profileResult.reason.message : 'تعذر تحميل ملف البائع.')
          : '',
      };
    },
    {
      key: `${accessToken ? 1 : 0}|${user?.id ?? ''}`,
      manual: !accessToken,
      tag: 'seller-dashboard',
      mapError: (e) => (e instanceof Error && e.message ? e.message : 'تعذر تحميل لوحة البائع.'),
    },
  );
  const { data, loading, reload } = resource;
  const store = data?.store ?? null;
  const profile = data?.profile ?? null;
  // Analytics are loaded independently from the store/profile summary so a
  // failed analytics request is visible and can be retried without hiding
  // otherwise healthy seller dashboard data.
  const analyticsResource = useAsyncResource<StoreAnalytics>(
    async (signal) => {
      if (!accessToken) throw new Error('انتهت الجلسة. سجّل الدخول مجددًا.');
      return fetchMyStoreAnalytics(accessToken, signal);
    },
    {
      key: `${user?.id ?? ''}|${store?.id ?? ''}`,
      manual: !accessToken || !store,
      tag: 'seller-dashboard-analytics',
      mapError: (e) => (e instanceof Error && e.message ? e.message : 'تعذر تحديث إحصاءات المتجر.'),
    },
  );
  const analytics = analyticsResource.error ? null : analyticsResource.data ?? null;
  const storeLoadError = data?.storeLoadError ?? '';
  const error = resource.error || data?.profileError || '';
  return <PageShell title="لوحة البائع">
  <Notice tone="muted">ملخص حالة المتجر والمهام الأساسية.</Notice>
  {!accessToken ? (isRestoring ? <SectionCard><Notice tone="muted">جارٍ استعادة الجلسة…</Notice></SectionCard> : <SectionCard><Notice>سجّل الدخول لعرض لوحة البائع.</Notice><PrimaryButton label="تسجيل الدخول" onPress={() => pushOnce('/login')}/></SectionCard>) : null}
  {loading ? <SectionCard><Text style={{
    textAlign: 'center', color: colors.muted
  }}>جارٍ تحميل بيانات البائع…</Text></SectionCard> : null}
  {error ? <SectionCard><Notice>{error}</Notice><PrimaryButton label="إعادة المحاولة" onPress={() => void reload()}/></SectionCard> : null}
  {accessToken && !loading && !resource.error && !store && !storeLoadError ? <SectionCard><EmptyState title="لا يوجد متجر تملكه بعد" description="أنشئ متجرك أو افتح قائمة المتاجر التي تعمل بها."/><PrimaryButton label="إدارة المتجر" onPress={() => pushOnce('/my-store')}/><PrimaryButton label="المتاجر التي أعمل بها" variant="secondary" onPress={() => pushOnce('/my-stores')}/><PrimaryButton label="ملف البائع" variant="secondary" onPress={() => pushOnce('/seller-profile')}/></SectionCard> : null}
  {!loading && storeLoadError ? <SectionCard><Notice>{storeLoadError}</Notice><PrimaryButton label="المتاجر التي أعمل بها" variant="secondary" onPress={() => pushOnce('/my-stores')}/></SectionCard> : null}
  {!loading && store && analyticsResource.loading ? <SectionCard><Notice tone="muted">جارٍ تحديث إحصاءات المتجر…</Notice></SectionCard> : null}
  {!loading && store && analyticsResource.error ? <SectionCard><Notice tone="warning">تعذر تحديث الإحصاءات. لن نعرض أرقامًا بديلة على أنها بيانات تحليلية حديثة.</Notice><PrimaryButton label="إعادة محاولة تحميل الإحصاءات" variant="secondary" onPress={() => void analyticsResource.reload()}/></SectionCard> : null}
  {!loading && store ? <>
   <SectionCard><Text tone="ink" strong size={18}>{store.name}</Text><Text style={{
      textAlign: 'right', color: colors.muted, lineHeight: 21
    }}>{store.city || 'الموقع غير محدد'} · الحالة: {store.status === 'PENDING' ? 'بانتظار المراجعة' : store.status === 'BLOCKED' ? 'محظور' : store.status === 'ACTIVE' ? 'نشط' : store.status || 'غير محددة'}</Text><View style={{
      flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm
    }}><View style={{
      borderRadius: radius.pill, paddingHorizontal: spacing.md, paddingVertical: spacing.sm, backgroundColor: profile?.verified || store.sellerProfile?.verified ? colors.successSoft : colors.warningSoft
    }}><Text style={{
      color: profile?.verified || store.sellerProfile?.verified ? colors.successText : colors.warningText, fontWeight: fontWeights.bold, fontSize: fontSizes[12]
    }}>{profile?.verified || store.sellerProfile?.verified ? '✓ بائع موثّق' : 'التحقق غير مكتمل'}</Text></View><View style={{
      borderRadius: radius.pill, paddingHorizontal: spacing.md, paddingVertical: spacing.sm, backgroundColor: colors.brandSoft
    }}><Text style={{
      color: colors.brandOnSoft, fontWeight: fontWeights.bold, fontSize: fontSizes[12]
    }}>{store.isOpen === true ? 'المتجر مفتوح' : store.isOpen === false ? 'المتجر مغلق' : 'ساعات العمل غير محددة'}</Text></View></View>
    <View style={{
      flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.md
    }}><PrimaryButton label="إدارة المتجر" onPress={() => pushOnce('/my-store')}/><PrimaryButton label="إحصاءات المتجر" variant="secondary" onPress={() => pushOnce('/my-store-analytics')}/></View>
   </SectionCard>
   <SectionCard><Text style={{
      textAlign: 'right', color: colors.ink, ...typography.subtitle
    }}>لمحة سريعة</Text><View style={{
      flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm
    }}><Metric label="مشاهدات المتجر" value={analytics?.views ?? '—'}/><Metric label="متابعو المتجر" value={analytics?.followers ?? '—'}/><Metric label="المنتجات النشطة" value={analytics?.activeProducts ?? '—'}/><Metric label="العروض النشطة" value={analytics?.activePromotions ?? '—'}/></View></SectionCard>
   <SectionCard><Text style={{
      textAlign: 'right', color: colors.ink, ...typography.subtitle
    }}>مهام اليوم</Text>{!(profile?.verified || store.sellerProfile?.verified) ? <Notice tone="warning">أكمل متطلبات توثيق ملف البائع إذا كانت متاحة لحسابك.</Notice> : null}{profile?.suspended ? <Notice>ملف البائع موقوف؛ راجع الدعم لمعرفة التفاصيل.</Notice> : null}<PrimaryButton label="إدارة المنتجات" variant="secondary" onPress={() => pushOnce('/my-products')}/><PrimaryButton label="إدارة العروض" variant="secondary" onPress={() => pushOnce('/store-promotions')}/><PrimaryButton label="طلبات المتجر" variant="secondary" onPress={() => pushOnce('/seller-orders')}/><PrimaryButton label="طلبات الخدمات" variant="secondary" onPress={() => pushOnce('/service-requests')}/><PrimaryButton label="فريق المتجر والدعوات" variant="secondary" onPress={() => pushOnce('/store-team')}/></SectionCard>
  </> : null}
 </PageShell>;
}
