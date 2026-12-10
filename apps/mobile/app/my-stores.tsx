import { useAppTheme } from '@/theme/ThemeProvider';
import { AppImage } from '@/components/AppImage';
import { AppText as Text } from '@/components/ui/AppText';
import { memo } from 'react';
import { View } from 'react-native';
import { pushOnce } from '@/lib/navigation';
import { useAuthSession } from '@/features/auth/AuthContext';
import { fetchMyActiveStoreMemberships, type StoreMembership } from '@/features/commerce/store-management.api';
import { Notice, Badge, PrimaryButton, SectionCard } from '@/components/ui';
import { AppIcon } from '@/components/Icons';
import { PageList } from '@/components/ui/PageList';
import { spacing, radius } from '@/theme/tokens';
import { roleLabel, statusLabel } from '@/lib/status-labels';
import { formatRelativeTime } from '@/lib/date-format';
import { useAsyncResource } from '@/hooks/useAsyncResource';
import { BrandRefreshControl } from '@/components/ui/BrandRefreshControl';

const EMPTY_STORES: StoreMembership[] = [];

const MyStoreRow = memo(function MyStoreRow({ item }: { item: StoreMembership }) {
  const { colors } = useAppTheme();
  return <SectionCard>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
      {item.store.logoUrl ? <AppImage uri={item.store.logoUrl} variant="list" style={{ width: 52, height: 52, borderRadius: radius.control, backgroundColor: colors.border }} /> : <View style={{ width: 52, height: 52, borderRadius: radius.control, backgroundColor: colors.brandSoft, alignItems: 'center', justifyContent: 'center' }}><AppIcon name="store" size={24} color={colors.brandOnSoft} /></View>}
      <View style={{ flex: 1, gap: spacing.xs }}><Text tone="ink" strong size={16}>{item.store.name}</Text><View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs }}><Badge label={roleLabel(item.role)} tone="brand" /><Badge label={statusLabel(item.store.status)} tone={item.store.status === 'ACTIVE' ? 'success' : item.store.status === 'SUSPENDED' ? 'danger' : 'muted'} /></View>{item.store.city ? <Text tone="muted" size={12}>{item.store.city}</Text> : null}{item.acceptedAt ? <Text tone="muted" size={12}>انضممت {formatRelativeTime(item.acceptedAt)}</Text> : null}</View>
    </View>
    <PrimaryButton label="فتح صفحة المتجر" variant="secondary" onPress={() => pushOnce(`/stores/${encodeURIComponent(item.store.id)}`)} />
    {item.role === 'MANAGER' || item.role === 'EDITOR' ? <PrimaryButton label="إدارة المنتجات" onPress={() => pushOnce({ pathname: '/my-products', params: { storeId: item.store.id } })} /> : null}
    {item.role === 'MANAGER' ? <>
      <PrimaryButton label="إدارة العروض" variant="secondary" onPress={() => pushOnce({ pathname: '/store-promotions', params: { storeId: item.store.id } })} />
      <PrimaryButton label="مجموعات المنتجات" variant="secondary" onPress={() => pushOnce({ pathname: '/store-collections', params: { storeId: item.store.id } })} />
      <PrimaryButton label="إعدادات المتجر" variant="secondary" onPress={() => pushOnce({ pathname: '/store-settings' as never, params: { storeId: item.store.id } })} />
      <PrimaryButton label="فريق المتجر" variant="secondary" onPress={() => pushOnce({ pathname: '/store-team', params: { storeId: item.store.id } })} />
    </> : null}
  </SectionCard>;
});

const storeKey = (item: StoreMembership) => item.id;
const renderStore = ({ item }: { item: StoreMembership }) => <MyStoreRow item={item} />;

export default function MyStoresScreen() {
  const { accessToken } = useAuthSession();
  const resource = useAsyncResource<StoreMembership[]>(
    () => fetchMyActiveStoreMemberships(accessToken as string),
    {
      key: accessToken ? '1' : '0',
      manual: !accessToken,
      tag: 'my-stores',
      mapError: (e) => (e instanceof Error && e.message ? e.message : 'تعذر تحميل المتاجر.'),
    },
  );
  const { loading, reload: load } = resource;
  const items = resource.data ?? EMPTY_STORES;
  const error = resource.error ?? '';
  const header = <>
    {!accessToken ? <><Notice>سجّل الدخول لعرض المتاجر التي أضافتك إلى فريقها.</Notice><PrimaryButton label="تسجيل الدخول" onPress={() => pushOnce('/login')} /></> : null}
    {loading ? <Notice tone="muted">جارٍ تحميل المتاجر…</Notice> : null}
    {error ? <><Notice>{`تعذر التحميل: ${error}`}</Notice><PrimaryButton label="إعادة المحاولة" variant="secondary" onPress={() => void load()} /></> : null}
    {!loading && !error && accessToken && items.length === 0 ? <SectionCard><Notice tone="muted">لا توجد متاجر مرتبطة بعضوية نشطة. ستظهر هنا المتاجر التي تقبل دعواتها.</Notice><PrimaryButton label="عرض دعوات المتاجر" onPress={() => pushOnce('/store-invites')} /><PrimaryButton label="إعداد ملف البائع" variant="secondary" onPress={() => pushOnce('/seller-profile')} /></SectionCard> : null}
  </>;
  return <PageList title="المتاجر التي أعمل بها" refreshControl={<BrandRefreshControl refreshing={resource.refreshing} onRefresh={() => void resource.reload({ soft: true })} />} data={items} keyExtractor={storeKey} renderItem={renderStore} header={header} />;
}
