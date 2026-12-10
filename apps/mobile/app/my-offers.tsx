import { formatMoney } from '@/lib/formatters';
import { AppText as Text } from '@/components/ui/AppText';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { View } from 'react-native';
import { BrandRefreshControl } from '@/components/ui/BrandRefreshControl';
import { Badge, ListEmpty, ListStaleError, PaginatedFooter, Notice, PageShell, PrimaryButton, SectionCard } from '@/components/ui';

import { pushOnce } from '@/lib/navigation';
import { useAuthActions, useAuthUser } from '@/features/auth/AuthContext';
import { fetchMyOffers, type RequestOffer } from '@/features/requests/requests.api';
import { domainLabel } from '@/lib/status-labels';
import { formatRelativeTime } from '@/lib/date-format';
import { spacing } from '@/theme/tokens';
import { usePaginatedList } from '@/hooks/usePaginatedList';
import { AppFlashList } from '@/components/ui/AppFlashList';
import { ListGapMd } from '@/components/ui/ListSeparator';

const PAGE_SIZE = 30;

export default function MyOffersScreen() {

  const { user } = useAuthUser();
  const { getAccessToken } = useAuthActions();
  const list = usePaginatedList<RequestOffer>({
    key: `my-offers:${user?.id ?? 'guest'}`,
    pageSize: PAGE_SIZE,
    enabled: Boolean(user),
    fetchPage: async (page, signal) => {
      const token = getAccessToken();
      if (!token) throw new Error('انتهت جلسة الدخول. سجّل الدخول مجددًا.');
      const result = await fetchMyOffers(token, user?.id, page, PAGE_SIZE, signal);
      return { items: result.items, meta: { page: result.page, totalPages: result.totalPages, total: result.total } };
    },
    getItemKey: (item) => item.id,
  });

  return (
    <PageShell title="عروضي" scroll={false}>
      <AppFlashList
        data={user ? list.items : []}
        keyExtractor={(item, index) => item.id || String(index)}
        contentContainerStyle={{ paddingBottom: spacing.x4l }}
        refreshControl={<BrandRefreshControl refreshing={list.refreshing} onRefresh={() => void list.refresh()} />}
        ListHeaderComponent={
          <View style={{ gap: spacing.md, marginBottom: spacing.sm }}>
            <PrimaryButton label="استعراض الطلبات المفتوحة" onPress={() => pushOnce('/requests')} />
            {!user ? <Notice>سجّل الدخول لعرض عروضك.</Notice> : null}
            <ListStaleError list={list} />
          </View>
        }
        ListEmptyComponent={user ? <ListEmpty list={list} loadingMessage="جاري تحميل عروضك…" errorTitle="تعذر تحميل العروض" emptyTitle="لم تقدم أي عروض بعد" /> : undefined}
        renderItem={({ item }) => (
          <Pressable
            accessibilityRole={item.request?.id ? 'button' : undefined}
            disabled={!item.request?.id}
            onPress={() => item.request?.id && pushOnce({ pathname: '/requests/[id]', params: { id: item.request.id } })}
          >
            <SectionCard>
              <Text tone="ink" strong size={17} numberOfLines={2}>{item.request?.title || 'عرض على طلب'}</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.sm }}>
                <Text tone="brand" strong size={20}>{formatMoney(item.price)}</Text>
                <Badge label={domainLabel('offer', item.status || 'PENDING', 'محدّثة')} tone="muted" />
              </View>
              <Text tone="muted" numberOfLines={3}>{item.message || 'بدون رسالة'}</Text>
              {item.createdAt ? <Text tone="muted" size={12}>{formatRelativeTime(item.createdAt)}</Text> : null}
            </SectionCard>
          </Pressable>
        )}
        ItemSeparatorComponent={ListGapMd}
        ListFooterComponent={
          <PaginatedFooter list={list} />
        }
        onEndReached={() => { void list.loadMoreAuto(); }}
        onEndReachedThreshold={0.4}
      />
    </PageShell>
  );
}
