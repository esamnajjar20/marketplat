import { AppText as Text } from '@/components/ui/AppText';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { View } from 'react-native';
import { BrandRefreshControl } from '@/components/ui/BrandRefreshControl';
import { ListEmpty, ListStaleError, PaginatedFooter, Notice, PageShell, PrimaryButton, SectionCard } from '@/components/ui';
import { pushOnce } from '@/lib/navigation';
import { useAuthActions, useAuthUser } from '@/features/auth/AuthContext';
import { fetchMyRequests, type MarketplaceRequest } from '@/features/requests/requests.api';
import { domainLabel } from '@/lib/status-labels';
import { formatRelativeTime } from '@/lib/date-format';
import { formatMoney } from '@/lib/formatters';
import { spacing } from '@/theme/tokens';
import { usePaginatedList } from '@/hooks/usePaginatedList';
import { AppFlashList } from '@/components/ui/AppFlashList';
import { ListGapMd } from '@/components/ui/ListSeparator';

const PAGE_SIZE = 30;

function offersLabel(n: number): string {
  if (n === 0) return 'لا عروض';
  if (n === 1) return 'عرض واحد';
  if (n === 2) return 'عرضان';
  return n <= 10 ? `${n} عروض` : `${n} عرضًا`;
}

// لون الحالة دلالي: المقبول نجاح، الملغى خطر، المنتهي خافت، والمفتوح بلون العلامة.
function requestStatusTone(status: string | null | undefined): 'brand' | 'success' | 'danger' | 'muted' {
  if (status === 'ACCEPTED') return 'success';
  if (status === 'CANCELLED') return 'danger';
  if (status === 'EXPIRED') return 'muted';
  if (status === 'OPEN' || !status) return 'brand';
  return 'muted';
}
export default function MyRequestsScreen() {

  const { user } = useAuthUser();
  const { getAccessToken } = useAuthActions();
  const list = usePaginatedList<MarketplaceRequest>({
    key: `my-requests:${user?.id ?? 'guest'}`,
    pageSize: PAGE_SIZE,
    enabled: Boolean(user),
    fetchPage: async (page, signal) => {
      const token = getAccessToken();
      if (!token) throw new Error('انتهت جلسة الدخول. سجّل الدخول مجددًا.');
      const result = await fetchMyRequests(token, user?.id, page, PAGE_SIZE, signal);
      return { items: result.items, meta: { page: result.page, totalPages: result.totalPages, total: result.total } };
    },
    getItemKey: (item) => item.id,
  });

  return (
    <PageShell title="طلباتي" scroll={false}>
      {!user ? (
        <View style={{ gap: spacing.md }}>
          <Notice>سجّل الدخول لعرض طلباتك.</Notice>
          <PrimaryButton label="تسجيل الدخول" onPress={() => pushOnce('/login')} />
        </View>
      ) : (
        <AppFlashList ItemSeparatorComponent={ListGapMd}
          data={list.items}
          keyExtractor={(item) => item.id}
          contentContainerStyle={{ paddingBottom: spacing.x4l }}
          refreshControl={<BrandRefreshControl refreshing={list.refreshing} onRefresh={() => void list.refresh()} />}
          ListHeaderComponent={
            <View style={{ gap: spacing.md, marginBottom: spacing.sm }}>
              
              <PrimaryButton label="+ طلب جديد" onPress={() => pushOnce('/request-create')} />
              <ListStaleError list={list} />
            </View>
          }
          ListEmptyComponent={<ListEmpty list={list} loadingMessage="جاري تحميل طلباتك…" errorTitle="تعذر تحميل الطلبات" emptyTitle="لم تنشر أي طلب بعد" />}
          renderItem={({ item }) => (
            <Pressable accessibilityRole="button" onPress={() => pushOnce({ pathname: '/requests/[id]', params: { id: item.id } })}>
              <SectionCard>
                <Text tone="ink" strong size={17}>{item.title}</Text>
                <Text tone={requestStatusTone(item.status || 'OPEN')} strong>الحالة: {domainLabel('request', item.status || 'OPEN', 'قيد المعالجة')}</Text>
                <Text tone="muted">{offersLabel(item._count?.offers ?? item.offers?.length ?? 0)} · {item.city || 'مدينة غير محددة'}</Text>
                {item.budgetMin != null || item.budgetMax != null ? <Text tone="muted">الميزانية: {item.budgetMin == null ? '—' : formatMoney(item.budgetMin)} – {item.budgetMax == null ? '—' : formatMoney(item.budgetMax)}</Text> : null}
                {item.createdAt ? <Text tone="muted" size={12}>{formatRelativeTime(item.createdAt)}</Text> : null}
              </SectionCard>
            </Pressable>
          )}
          ListFooterComponent={
            <PaginatedFooter list={list} />
          }
          onEndReached={() => { void list.loadMoreAuto(); }}
          onEndReachedThreshold={0.4}
        />
      )}
    </PageShell>
  );
}
