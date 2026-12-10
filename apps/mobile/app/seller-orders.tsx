import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { BrandRefreshControl } from '@/components/ui/BrandRefreshControl';

import { pushOnce } from '@/lib/navigation';
import { AppText as Text } from '@/components/ui/AppText';
import {
  Badge,
  EmptyState,
  ErrorState,
  FilterTabs,
  LoadingState,
  Notice,
  PageShell,
  PrimaryButton,
  SectionCard,
  type FilterTabOption,
} from '@/components/ui';
import { AppIcon } from '@/components/Icons';
import { AppImage } from '@/components/AppImage';
import { useAppTheme } from '@/theme/ThemeProvider';
import { spacing, radius, fontSizes, typography, fontWeights } from '@/theme/tokens';
import { formatDate, formatMoney } from '@/lib/formatters';
import { fetchSellerOrders, type MarketplaceOrder } from '@/features/commerce/orders.api';
import { usePaginatedList } from '@/hooks/usePaginatedList';
import { useAuthSession, useAuthStatus, useAuthUser } from '@/features/auth/AuthContext';
import { AppFlashList } from '@/components/ui/AppFlashList';
import { ListGapMd } from '@/components/ui/ListSeparator';
import { DOMAIN_STATUS_LABELS, type MarketplaceOrderStatus } from '@marketplat/contracts';

type StatusFilter = MarketplaceOrderStatus | '';
const ORDER_STATUSES: readonly MarketplaceOrderStatus[] = ['PENDING', 'CONFIRMED', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'CANCELLED'];
const STATUS_FILTER_OPTIONS: FilterTabOption<StatusFilter>[] = [
  { key: '', label: 'الكل' },
  ...ORDER_STATUSES.map((status) => ({ key: status, label: DOMAIN_STATUS_LABELS.order[status] ?? status })),
];

const STATUS_TONE: Record<MarketplaceOrderStatus, 'brand' | 'danger' | 'success' | 'muted' | 'accent'> = {
  PENDING: 'accent',
  CONFIRMED: 'brand',
  PROCESSING: 'brand',
  SHIPPED: 'brand',
  DELIVERED: 'success',
  CANCELLED: 'danger',
};

export default function SellerOrdersScreen() {
  const { colors } = useAppTheme();
  const { user } = useAuthUser();
  const { accessToken } = useAuthSession();
  const { isRestoring } = useAuthStatus();
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('');
  const list = usePaginatedList<MarketplaceOrder>({
    key: `seller-orders:${user?.id ?? 'guest'}:${statusFilter || 'ALL'}`,
    pageSize: 20,
    enabled: Boolean(accessToken && user && !isRestoring),
    fetchPage: async (page, signal) => {
      if (!accessToken) throw new Error('سجّل الدخول لعرض طلبات متجرك.');
      const result = await fetchSellerOrders(accessToken, page, statusFilter || undefined, user?.id, signal);
      return { items: result.items, meta: { page: result.page, totalPages: result.totalPages, total: result.total } };
    },
    getItemKey: (order) => order.id,
  });

  const needsLogin = !isRestoring && !user;
  const initialError = !!list.error && list.items.length === 0;

  let body;
  // Signed in but the access token is momentarily null (refresh in flight): the list is disabled, so do not show "no orders".
  if (isRestoring || list.loading || (user && !accessToken)) {
    body = <LoadingState message="جاري تحميل الطلبات…" />;
  } else if (needsLogin) {
    body = (
      <EmptyState
        title="سجّل الدخول لعرض طلبات متجرك"
        description="ستظهر الطلبات الواردة بعد تسجيل الدخول بالحساب المالك للمتجر."
        actionLabel="تسجيل الدخول"
        onAction={() => pushOnce('/login')}
      />
    );
  } else if (initialError) {
    body = <ErrorState description={list.error ?? undefined} onAction={() => void list.retry()} />;
  } else {
    body = (
      <View style={{ flex: 1 }}>
        <FilterTabs<StatusFilter>
          options={STATUS_FILTER_OPTIONS}
          value={statusFilter}
          onChange={setStatusFilter}
          scrollable
          style={{ marginBottom: spacing.md }}
        />
        <View style={{ flex: 1 }}>
          <AppFlashList
        data={list.items}
        keyExtractor={(order) => order.id}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <BrandRefreshControl
            refreshing={list.refreshing}
            onRefresh={() => void list.refresh()}
          />
        }
        ListHeaderComponent={
          <>
            <Text tone="muted" size={13} style={{ marginBottom: spacing.lg }}>
              الطلبات الواردة للمتجر الذي تملكه.
            </Text>
            {list.error ? (
              <View style={{ marginBottom: spacing.md }}>
                <Notice>{list.error}</Notice>
              </View>
            ) : null}
          </>
        }
        ListEmptyComponent={
          statusFilter ? (
            <EmptyState title="لا توجد طلبات بهذه الحالة" description="جرّب حالة أخرى من الشريط أعلاه." />
          ) : (
            <EmptyState title="لا توجد طلبات واردة" description="ستظهر هنا الطلبات الجديدة من المشترين." />
          )
        }
        ItemSeparatorComponent={ListGapMd}
        renderItem={({ item: order }) => {
          const status = { label: DOMAIN_STATUS_LABELS.order[order.status] ?? order.status, tone: STATUS_TONE[order.status] ?? 'muted' as const };
          const first = order.items[0];
          const totalQty = order.items.reduce((sum, item) => sum + item.quantity, 0);
          return (
            <SectionCard
              accessibilityLabel={`فتح طلب ${order.id.slice(-8)}، ${status.label}، الإجمالي ${formatMoney(order.total, order.currency)}، ${first?.productName || 'طلب منتجات'}، ${totalQty} قطعة`}
              onPress={() => pushOnce(`/orders/${encodeURIComponent(order.id)}`)}
            >
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: spacing.sm }}>
                <View style={{ gap: spacing.xxs }}>
                  <Text style={{ ...typography.title, color: colors.brand }}>{formatMoney(order.total, order.currency)}</Text>
                  <Text tone="muted" size={12}>طلب #{order.id.slice(-8).toUpperCase()}</Text>
                </View>
                <Badge label={status.label} tone={status.tone} />
              </View>
              <View style={{ flexDirection: 'row', gap: spacing.md }}>
                {first?.productImage ? (
                  <AppImage variant="list"
                    uri={first.productImage}
                    style={{ width: 76, height: 76, borderRadius: radius.md, backgroundColor: colors.border }}
                    resizeMode="cover"
                    fallback={<View style={{ width: 76, height: 76, borderRadius: radius.md, backgroundColor: colors.brandSoft, alignItems: 'center', justifyContent: 'center' }}><AppIcon name="orders" size={28} color={colors.brandOnSoft} /></View>}
                  />
                ) : (
                  <View
                    style={{
                      width: 76,
                      height: 76,
                      borderRadius: radius.md,
                      backgroundColor: colors.brandSoft,
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <AppIcon name="orders" size={28} color={colors.brandOnSoft} />
                  </View>
                )}
                <View style={{ flex: 1, gap: spacing.xs, justifyContent: 'center' }}>
                  <Text numberOfLines={2} style={{ ...typography.subtitle, color: colors.ink, textAlign: 'right' }}>
                    {first?.productName || 'طلب منتجات'}
                  </Text>
                  <Text tone="muted" size={12}>
                    المشتري: {order.buyer?.name || order.recipientName}
                  </Text>
                  <Text tone="muted" size={12}>
                    الكمية: {totalQty} · {formatDate(order.createdAt, 'date')}
                  </Text>
                </View>
              </View>
              <View
                style={{
                  flexDirection: 'row',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  borderTopWidth: StyleSheet.hairlineWidth,
                  borderTopColor: colors.border,
                  paddingTop: spacing.sm,
                }}
              >
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs }}>
                  <Text style={{ fontSize: fontSizes[13], fontWeight: fontWeights.bold, color: colors.brand }}>فتح الطلب وإدارة حالته</Text>
                  <AppIcon name="forward" size={16} color={colors.brand} />
                </View>
              </View>
            </SectionCard>
          );
        }}
        onEndReached={() => void list.loadMoreAuto()}
        onEndReachedThreshold={0.45}
        ListFooterComponent={
          list.loadingMore ? (
            <LoadingState message="تحميل الطلبات الأقدم…" />
          ) : list.loadMoreError ? (
            <PrimaryButton variant="secondary" label="تعذر تحميل المزيد — إعادة المحاولة" onPress={() => void list.retry()} />
          ) : list.hasNextPage ? (
            <PrimaryButton variant="secondary" label="عرض الطلبات الأقدم" onPress={() => void list.loadMore()} />
          ) : undefined
        }
          />
        </View>
      </View>
    );
  }

  return (
    <PageShell title="طلبات متجري" scroll={false}>
      {body}
    </PageShell>
  );
}
