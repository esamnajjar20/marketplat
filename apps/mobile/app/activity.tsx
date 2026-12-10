import { useAppTheme } from '@/theme/ThemeProvider';
import { formatDate } from '@/lib/formatters';
import { AppText as Text } from '@/components/ui/AppText';
import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';
import { BrandRefreshControl } from '@/components/ui/BrandRefreshControl';
import { Chip, EmptyState, ErrorState, SearchBar, Spinner, Notice, PageShell, PrimaryButton, SectionCard, SkeletonList } from '@/components/ui';

import { pushOnce } from '@/lib/navigation';
import { useAuthSession, useAuthStatus, useAuthUser } from '@/features/auth/AuthContext';
import { fetchMyActivity, type ActivityRow } from '@/features/sales/sales-extra.api';
import { spacing } from '@/theme/tokens';
import { usePaginatedList } from '@/hooks/usePaginatedList';
import { AppFlashList } from '@/components/ui/AppFlashList';
import { getActivityEmptyState } from '@/features/activity/activity-empty-state';

const groups = [
  ['ALL', 'الكل'],
  ['ADS', 'الإعلانات'],
  ['PRODUCTS', 'المنتجات'],
  ['SERVICES', 'الخدمات'],
  ['STORES', 'المتاجر'],
  ['MESSAGES', 'الرسائل'],
  ['REQUESTS', 'الطلبات'],
  ['ACCOUNT', 'الحساب'],
] as const;


const activityLabels: Record<string, string> = {
  AD_CREATED: 'إنشاء إعلان', AD_UPDATED: 'تعديل إعلان', AD_DELETED: 'حذف إعلان',
  PRODUCT_CREATED: 'إنشاء منتج', PRODUCT_UPDATED: 'تعديل منتج', PRODUCT_DELETED: 'حذف منتج',
  SERVICE_CREATED: 'إنشاء خدمة', SERVICE_UPDATED: 'تعديل خدمة', SERVICE_DELETED: 'حذف خدمة',
  STORE_CREATED: 'إنشاء متجر', STORE_UPDATED: 'تعديل متجر',
  MESSAGE_SENT: 'إرسال رسالة', REQUEST_CREATED: 'إنشاء طلب', REQUEST_UPDATED: 'تحديث طلب',
  ORDER_CREATED: 'إنشاء طلب شراء', ORDER_CANCELLED: 'إلغاء طلب شراء',
  SALE_CREATED: 'تسجيل عملية بيع', PAYMENT_RECORDED: 'تسجيل دفعة',
  APPOINTMENT_CANCELLED: 'إلغاء موعد', LOGIN: 'تسجيل دخول', PROFILE_UPDATED: 'تحديث الحساب',
  APPOINTMENT_BOOKED: 'حجز موعد', FAVORITE_ADDED: 'إضافة إلى المفضلة', FAVORITE_REMOVED: 'إزالة من المفضلة',
  PASSWORD_CHANGED: 'تغيير كلمة المرور', SERVICE_REQUEST_CREATED: 'إنشاء طلب خدمة',
  SERVICE_REQUEST_STATUS_CHANGED: 'تحديث حالة طلب خدمة', STORE_FOLLOWED: 'متابعة متجر', STORE_UNFOLLOWED: 'إلغاء متابعة متجر',
};
const entityLabels: Record<string, string> = {
  AD: 'إعلان', PRODUCT: 'منتج', SERVICE: 'خدمة', STORE: 'متجر',
  REQUEST: 'طلب', ORDER: 'طلب شراء', SALE: 'عملية بيع', USER: 'حساب',
  APPOINTMENT: 'موعد', CONVERSATION: 'محادثة', MESSAGE: 'رسالة',
  SERVICE_LISTING: 'خدمة', SERVICE_REQUEST: 'طلب خدمة',
};

const dateLabel = (s: string) => {
  const d = new Date(s);
  return Number.isNaN(d.getTime())
    ? 'تاريخ غير متاح'
    : formatDate(d);
};

const activityKeyExtractor = (item: ActivityRow) => item.id;
const ActivitySeparator = () => <View style={{ height: spacing.md }} />;

export default function ActivityScreen() {
  const { colors } = useAppTheme();

  const { user } = useAuthUser();
  const { accessToken } = useAuthSession();
  const { isRestoring } = useAuthStatus();
  const [group, setGroup] = useState('ALL');
  const [q, setQ] = useState('');
  const [qApplied, setQApplied] = useState('');

  // تأخير بسيط: لا طلب جديد عند كل حرف (كان يُرسَل طلب لكل ضغطة مفتاح).
  useEffect(() => {
    const t = setTimeout(() => setQApplied(q), 350);
    return () => clearTimeout(t);
  }, [q]);

  // دورة الترقيم الموحّدة: هوية القائمة = (الحساب، المجموعة، البحث المطبّق).
  const list = usePaginatedList<ActivityRow>({
    key: `${user?.id ?? ''}|${group}|${qApplied}`,
    pageSize: 20,
    enabled: Boolean(accessToken) && !isRestoring,
    fetchPage: (page) => fetchMyActivity(accessToken as string, group, qApplied, page),
    getItemKey: activityKeyExtractor,
    mapError: () => 'تعذر تحميل سجل النشاط.',
  });
  const { items, loading, refreshing, loadingMore: more, hasNextPage: hasMore } = list;
  const { refresh, loadMore: loadMoreItems } = list;
  const emptyState = getActivityEmptyState({ loading, error: list.error, group, query: qApplied });
  const applySearch = useCallback(() => {
    if (q === qApplied) void refresh();
    else setQApplied(q);
  }, [q, qApplied, refresh]);
  const pullRefresh = useCallback(() => { void refresh(); }, [refresh]);
  const loadMore = useCallback(() => { void loadMoreItems(); }, [loadMoreItems]);

  if (!user) {
    return (
      <PageShell title="سجل النشاط">
        <Notice>سجّل الدخول لعرض نشاط حسابك.</Notice>
        <PrimaryButton label="تسجيل الدخول" onPress={() => pushOnce('/login')} />
      </PageShell>
    );
  }

  return (
    <PageShell title="سجل النشاط" scroll={false}>
      <AppFlashList refreshControl={<BrandRefreshControl refreshing={refreshing} onRefresh={pullRefresh} />}
        data={loading && items.length === 0 ? [] : items}
        keyExtractor={activityKeyExtractor}
        contentContainerStyle={{ paddingBottom: spacing.x4l }}
        ListHeaderComponent={
          <View style={{ gap: spacing.md, marginBottom: spacing.md }}>
            <Notice tone="muted">
              هذا السجل خاص بحسابك ويعرض الإجراءات التي سجّلها الخادم، وليس سجلًا عامًا للآخرين.
            </Notice>
            <SearchBar
              value={q}
              onChangeText={setQ}
              onSubmit={applySearch}
              onClear={() => setQApplied('')}
              placeholder="ابحث في العنوان أو التفاصيل"
              accessibilityLabel="بحث في النشاط"
            />
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
              {groups.map(([v, label]) => (
                <Chip key={v} label={label} selected={group === v} onPress={() => setGroup(v)} />
              ))}
            </View>
            {list.error && items.length > 0 ? <Notice>{list.error}</Notice> : null}
            {loading && items.length > 0 ? <Spinner color={colors.brand} /> : null}
          </View>
        }
        ListEmptyComponent={
          emptyState === 'loading' ? <SkeletonList count={4} /> : emptyState === 'error' ? (
            <ErrorState title="تعذر تحميل سجل النشاط" onAction={pullRefresh} />
          ) : emptyState === 'filtered' ? (
            <EmptyState icon="search" title="لا توجد أحداث مطابقة" description="جرّب عبارة بحث أو فلترًا آخر." />
          ) : (
            <EmptyState icon="time" title="لا يوجد نشاط بعد" description="تظهر هنا الإجراءات التي يسجّلها حسابك." />
          )
        }
        renderItem={({ item }) => (
          <SectionCard>
            <Text tone="ink" strong size={16}>{item.title}</Text>
            {item.description ? (
              <Text tone="muted" size={14} style={{ lineHeight: 22 }}>{item.description}</Text>
            ) : null}
            <Text tone="muted" size={12}>
              {activityLabels[item.type] || 'نشاط مسجل'} · {dateLabel(item.createdAt)}
            </Text>
            {item.entityType && item.entityId ? (
              <Text tone="brand" size={12}>
                النوع المرتبط: {entityLabels[item.entityType.toUpperCase()] || 'عنصر مرتبط'}
              </Text>
            ) : null}
          </SectionCard>
        )}
        ItemSeparatorComponent={ActivitySeparator}
        ListFooterComponent={
          hasMore ? (
            <View style={{ gap: spacing.sm }}>
              {list.loadMoreError ? <Notice>{list.loadMoreError}</Notice> : null}
              <PrimaryButton label={list.loadMoreError ? 'إعادة المحاولة' : 'تحميل المزيد'} onPress={loadMore} busy={more} variant="secondary" />
            </View>
          ) : undefined
        }
      />
    </PageShell>
  );
}
