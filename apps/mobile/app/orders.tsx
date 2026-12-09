import { View } from 'react-native';
import { BrandRefreshControl } from '@/components/ui/BrandRefreshControl';

import { pushOnce } from '@/lib/navigation';
import { AppText as Text } from '@/components/ui/AppText';
import {
  Badge,
  EmptyState,
  ErrorState,
  LoadingState,
  PageShell,
  PrimaryButton,
  SectionCard,
} from '@/components/ui';
import { AppIcon } from '@/components/Icons';
import { AppImage } from '@/components/AppImage';
import { useAppTheme } from '@/theme/ThemeProvider';
import { spacing, radius, fontSizes, typography, fontWeights } from '@/theme/tokens';
import { formatDate, formatMoney } from '@/lib/formatters';
import { fetchMyOrders, type MarketplaceOrder } from '@/features/commerce/orders.api';
import { usePaginatedList } from '@/hooks/usePaginatedList';
import { useAuthSession, useAuthStatus, useAuthUser } from '@/features/auth/AuthContext';
import { AppFlashList } from '@/components/ui/AppFlashList';
import { ListGapMd } from '@/components/ui/ListSeparator';
import { domainStatusLabel, type MarketplaceOrderStatus } from '@marketplat/contracts';

const STATUS_TONE: Record<MarketplaceOrderStatus, 'brand' | 'danger' | 'success' | 'muted' | 'accent'> = {
  PENDING: 'accent',
  CONFIRMED: 'brand',
  PROCESSING: 'brand',
  SHIPPED: 'brand',
  DELIVERED: 'success',
  CANCELLED: 'danger',
};

function quantityLabel(n: number): string {
  if (n === 1) return 'قطعة واحدة';
  if (n === 2) return 'قطعتان';
  return n >= 3 && n <= 10 ? `${n} قطع` : `${n} قطعة`;
}

function otherProductsLabel(n: number): string {
  if (n === 1) return 'ومنتج آخر';
  if (n === 2) return 'ومنتجان آخران';
  return n <= 10 ? `و ${n} منتجات أخرى` : `و ${n} منتجًا آخر`;
}

export default function MyOrdersScreen() {
  const { colors } = useAppTheme();
  const { user } = useAuthUser();
  const { accessToken } = useAuthSession();
  const { isRestoring } = useAuthStatus();
  const list = usePaginatedList<MarketplaceOrder>({
    key: `my-orders:${user?.id ?? 'guest'}`,
    pageSize: 20,
    enabled: Boolean(accessToken && user && !isRestoring),
    fetchPage: async (page, signal) => {
      if (!accessToken) throw new Error('سجّل الدخول لعرض طلباتك.');
      const result = await fetchMyOrders(accessToken, page, undefined, user?.id, signal);
      return { items: result.items, meta: { page: result.page, totalPages: result.totalPages, total: result.total } };
    },
    getItemKey: (order) => order.id,
  });

  const needsLogin = !isRestoring && !user;
  const initialError = !!list.error && list.items.length === 0;

  let body;
  // Signed in but the access token is momentarily null (refresh in flight): the list is not enabled, so do not show "no orders".
  if (isRestoring || list.loading || (user && !accessToken)) {
    body = <LoadingState message="جاري تحميل الطلبات…" />;
  } else if (needsLogin) {
    body = (
      <EmptyState
        title="سجّل الدخول لعرض طلباتك"
        description="ستظهر مشترياتك بعد تسجيل الدخول بالحساب الذي أرسل الطلب."
        actionLabel="تسجيل الدخول"
        onAction={() => pushOnce('/login')}
      />
    );
  } else if (initialError) {
    body = <ErrorState description={list.error ?? undefined} onAction={() => void list.retry()} />;
  } else {
    body = (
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
            <Text style={{ fontSize: fontSizes[13], color: colors.muted, marginBottom: spacing.lg }}>
              تابع حالة مشترياتك وتفاصيل التسليم.
            </Text>
            {list.error ? (
              <Text accessibilityRole="alert" style={{ color: colors.danger, marginBottom: spacing.md }}>
                {list.error}
              </Text>
            ) : null}
          </>
        }
        ListEmptyComponent={
          <EmptyState
            title="لا توجد طلبات حتى الآن"
            description="عندما تطلب منتجًا من أحد المتاجر، سيظهر هنا."
            actionLabel="تصفح المنتجات"
            onAction={() => pushOnce('/products')}
          />
        }
        ItemSeparatorComponent={ListGapMd}
        renderItem={({ item: order }) => {
          const status = { label: domainStatusLabel('order', order.status, 'حالة غير معروفة'), tone: STATUS_TONE[order.status] ?? 'muted' as const };
          const first = order.items[0];
          const totalQty = order.items.reduce((sum, item) => sum + item.quantity, 0);
          return (
            <SectionCard
              accessibilityLabel={`تفاصيل الطلب ${order.id.slice(-8)}، ${status.label}، الإجمالي ${formatMoney(order.total, order.currency)}، ${first?.productName || 'طلب منتجات'}، ${quantityLabel(totalQty)}`}
              onPress={() => pushOnce(`/orders/${encodeURIComponent(order.id)}`)}
            >
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: spacing.sm }}>
                <View style={{ gap: spacing.xxs }}>
                  <Text style={{ ...typography.title, color: colors.brand }}>{formatMoney(order.total, order.currency)}</Text>
                  <Text style={{ fontSize: fontSizes[11], color: colors.muted }}>طلب #{order.id.slice(-8)}</Text>
                </View>
                <Badge label={status.label} tone={status.tone} />
              </View>
              <View style={{ flexDirection: 'row', gap: spacing.md }}>
                {first?.productImage ? (
                  <AppImage variant="list"
                    uri={first.productImage}
                    style={{ width: 76, height: 76, borderRadius: radius.md, backgroundColor: colors.border }}
                    resizeMode="cover"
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
                    <AppIcon name="product" size={26} color={colors.brandOnSoft} />
                  </View>
                )}
                <View style={{ flex: 1, gap: spacing.xs, justifyContent: 'center' }}>
                  <Text numberOfLines={2} style={{ ...typography.subtitle, color: colors.ink, textAlign: 'right' }}>
                    {first?.productName || 'طلب منتجات'}
                  </Text>
                  <Text tone="muted" size={12}>
                    {order.items.length > 1 ? `${otherProductsLabel(order.items.length - 1)} · ` : ''}الكمية: {totalQty}
                  </Text>
                  <Text tone="muted" size={12}>
                    {order.store?.name || 'متجر'} · {formatDate(order.createdAt)}
                  </Text>
                </View>
              </View>
              <View
                style={{
                  flexDirection: 'row',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  borderTopWidth: 1,
                  borderTopColor: colors.border,
                  paddingTop: spacing.sm,
                }}
              >
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs }}>
                  <Text style={{ fontSize: fontSizes[13], fontWeight: fontWeights.bold, color: colors.brand }}>تفاصيل الطلب</Text>
                  <AppIcon name="forward" size={16} color={colors.brand} />
                </View>
                <Text style={{ fontSize: fontSizes[12], color: colors.muted }}>{domainStatusLabel('paymentMethod', order.paymentMethod, 'الدفع عند الاستلام')}</Text>
              </View>
            </SectionCard>
          );
        }}
        onEndReached={() => { void list.loadMoreAuto(); }}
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
    );
  }

  return (
    <PageShell title="طلباتي" scroll={false}>
      {body}
    </PageShell>
  );
}
