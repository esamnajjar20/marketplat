import type { ColorPalette } from '@/theme/tokens';
import { useAppTheme } from '@/theme/ThemeProvider';
import { AppText as Text } from '@/components/ui/AppText';
import { useEffect, useRef, useState , useMemo} from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import { confirmAlert } from '@/lib/confirm';
import { showToast } from '@/lib/toast';
import { useLocalSearchParams } from 'expo-router';
import { pushOnce } from '@/lib/navigation';
import {
  fetchMarketplaceOrder,
  updateMarketplaceOrderStatus,
  type MarketplaceOrder,
  type MarketplaceOrderStatus,
} from '@/features/commerce/orders.api';
import { useAuthSession, useAuthStatus, useAuthUser } from '@/features/auth/AuthContext';
import {
  Badge,
  DetailScaffold,
  PrimaryButton,
  SectionCard,
} from '@/components/ui';
import { fontSizes, radius, spacing, typography, fontWeights } from '@/theme/tokens';
import { AppImage } from '@/components/AppImage';
import { AppIcon } from '@/components/Icons';
import { formatMoney , formatDate} from '@/lib/formatters';
import { useAsyncResource } from '@/hooks/useAsyncResource';
import { ApiError } from '@/api/client';
import { domainLabel } from '@/lib/status-labels';

const money = (v: unknown) => formatMoney(v);

const nextStatus: Partial<Record<MarketplaceOrderStatus, MarketplaceOrderStatus>> = {
  PENDING: 'CONFIRMED',
  CONFIRMED: 'PROCESSING',
  PROCESSING: 'SHIPPED',
  SHIPPED: 'DELIVERED',
};

const STATUS_TONE: Record<MarketplaceOrderStatus, 'brand' | 'danger' | 'success' | 'muted' | 'accent'> = {
  PENDING: 'accent',
  CONFIRMED: 'brand',
  PROCESSING: 'brand',
  SHIPPED: 'brand',
  DELIVERED: 'success',
  CANCELLED: 'danger',
};

const ORDER_FLOW: MarketplaceOrderStatus[] = ['PENDING', 'CONFIRMED', 'PROCESSING', 'SHIPPED', 'DELIVERED'];
const STEP_LABELS: Record<MarketplaceOrderStatus, string> = {
  PENDING: 'الطلب',
  CONFIRMED: 'التأكيد',
  PROCESSING: 'التحضير',
  SHIPPED: 'الشحن',
  DELIVERED: 'التسليم',
  CANCELLED: 'ملغي',
};

function StatusStepper({ status, colors }: { status: MarketplaceOrderStatus; colors: ColorPalette }) {
  const { width, fontScale } = useWindowDimensions();
  if (status === 'CANCELLED') return null;
  // The status badge above already names the current step. Keep it visible
  // when the five step labels cannot fit comfortably side by side.
  if (width / Math.max(fontScale, 1) < 340) return null;
  const currentIdx = ORDER_FLOW.indexOf(status);
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-start', paddingVertical: spacing.xs }}>
      {ORDER_FLOW.map((step, i) => {
        const done = i < currentIdx;
        const current = i === currentIdx;
        const reached = i <= currentIdx;
        return (
          <View key={step} style={{ flex: 1, alignItems: 'center', gap: 6 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', alignSelf: 'stretch' }}>
              <View style={{ flex: 1, height: 2, backgroundColor: i === 0 ? 'transparent' : reached ? colors.brand : colors.border }} />
              <View style={{
                width: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center',
                backgroundColor: done || current ? colors.brand : colors.surfaceSecondary,
                borderWidth: current ? 2 : 0, borderColor: colors.brand,
              }}>
                {done ? <AppIcon name="check" size={12} color={colors.onBrand} /> : null}
              </View>
              <View style={{ flex: 1, height: 2, backgroundColor: i === ORDER_FLOW.length - 1 ? 'transparent' : done ? colors.brand : colors.border }} />
            </View>
            <Text style={{ fontSize: fontSizes[10], color: current ? colors.brand : colors.muted, fontWeight: current ? fontWeights.bold : fontWeights.medium, textAlign: 'center' }}>
              {STEP_LABELS[step] ?? step}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

export default function OrderDetailScreen() {
  const { colors } = useAppTheme();
  const styles = useMemo(() => createThemeStyles(colors), [colors]);

  const params = useLocalSearchParams<{ id?: string | string[] }>();
  const id = Array.isArray(params.id) ? params.id[0] : params.id;
  const { user } = useAuthUser();
  const { accessToken, csrfToken } = useAuthSession();
  const { isRestoring } = useAuthStatus();
  const tokenRef = useRef(accessToken);
  tokenRef.current = accessToken;
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [actionError, setActionError] = useState('');

  const permanentErrorRef = useRef(false);
  const resource = useAsyncResource<MarketplaceOrder>(
    async () => {
      const token = tokenRef.current;
      if (!id) throw new Error('معرّف الطلب غير صالح.');
      if (!token) throw new Error('سجّل الدخول لعرض تفاصيل الطلب.');
      return fetchMarketplaceOrder(id, token, user?.id);
    },
    {
      key: `${id ?? ''}|${user?.id ?? ''}`,
      manual: isRestoring,
      tag: 'order-detail',
      mapError: (e) => {
        permanentErrorRef.current = e instanceof ApiError && (e.status === 404 || e.status === 403 || e.status === 410);
        return e instanceof Error && e.message ? e.message : 'تعذر تحميل الطلب.';
      },
    },
  );
  const { reload: load, setData: setOrder } = resource;
  const order = resource.data;
  const error = actionError || resource.error || '';
  // manual يتحول إلى false بعد الاستعادة؛ اللحظة قبل أول جلب تُعدّ تحميلًا لا فراغًا.
  const loading = !isRestoring && (resource.loading || (!resource.data && !resource.error));

  // The status buttons live in a fixed footer; the inline error sits at the end of the scrolled body and can be off-screen.
  useEffect(() => { if (actionError) showToast('تعذّر تحديث الطلب', actionError, 'error'); }, [actionError]);

  const changeStatus = async (status: MarketplaceOrderStatus, sellerNote?: string) => {
    const token = tokenRef.current;
    if (!order || !token || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setActionError('');
    try {
      setOrder(await updateMarketplaceOrderStatus(order.id, status, token, csrfToken, sellerNote));
    } catch (e) {
      setActionError(e instanceof Error ? e.message : 'تعذر تحديث حالة الطلب.');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const confirmChange = (status: MarketplaceOrderStatus, title: string, message: string, sellerNote?: string) =>
    confirmAlert(title, message, [
      { text: 'رجوع', style: 'cancel' },
      { text: 'تأكيد', style: status === 'CANCELLED' ? 'destructive' : 'default', onPress: () => void changeStatus(status, sellerNote) },
    ]);

  const isSeller = !!user && order?.sellerId === user.id;
  const isBuyer = !!user && order?.buyerId === user.id;
  const advance = order ? nextStatus[order.status] : undefined;

  return (
    <DetailScaffold
      title="تفاصيل الطلب"
      loading={loading || isRestoring}
      loadingMessage="جاري تحميل التفاصيل…"
      error={error && !order ? error : null}
      errorRetryable={!(permanentErrorRef.current && !actionError)}
      onRetry={() => {
        void load();
      }}
      footer={
        order ? (
          <View style={{ gap: spacing.sm }}>
            {isSeller && advance ? (
              <PrimaryButton label={`تحديث الحالة → ${domainLabel('order', advance, advance)}`} busy={busy} onPress={() => confirmChange(advance, 'تحديث حالة الطلب', `تحويل الطلب إلى «${domainLabel('order', advance)}»؟`)} />
            ) : null}
            {isSeller && (order.status === 'PENDING' || order.status === 'CONFIRMED') ? (
              <PrimaryButton label="رفض / إلغاء الطلب" variant="danger" busy={busy} onPress={() => confirmChange('CANCELLED', 'إلغاء الطلب من المتجر', 'سيُلغى الطلب وتُعاد الكمية المحجوزة إلى المخزون. هل تريد المتابعة؟', 'اعتذار من المتجر: تعذر توفير المنتج.')} />
            ) : null}
            {isBuyer && order.status === 'PENDING' ? (
              <PrimaryButton label="إلغاء الطلب" variant="danger" busy={busy} onPress={() => confirmChange('CANCELLED', 'إلغاء الطلب', 'هل تريد إلغاء هذا الطلب؟')} />
            ) : null}
          </View>
        ) : !isRestoring && !user ? (
          <PrimaryButton label="تسجيل الدخول" onPress={() => pushOnce('/login')} />
        ) : null
      }
    >
      {order ? (
        <View style={styles.pad}>
          <SectionCard>
            <View style={styles.statusRow}>
              <Text style={styles.orderId}>#{order.id.slice(-8).toUpperCase()}</Text>
              <Badge label={domainLabel('order', order.status, order.status)} tone={STATUS_TONE[order.status] ?? 'muted'} />
            </View>
            <Text style={styles.muted}>
              تاريخ الطلب: {formatDate(order.createdAt)}
            </Text>
            <StatusStepper status={order.status} colors={colors} />
            <Text style={styles.storeName}>{order.store?.name || 'المتجر'}</Text>

            {order.items.map((item) => (
              <View key={item.id} style={styles.itemLine}>
                {item.productImage ? (
                  <AppImage variant="list" uri={item.productImage} style={styles.image} resizeMode="cover" />
                ) : (
                  <View style={styles.imagePlaceholder}>
                    <AppIcon name="product" size={26} color={colors.brandOnSoft} />
                  </View>
                )}
                <View style={styles.itemInfo}>
                  <Text style={styles.productName}>{item.productName}</Text>
                  <Text style={styles.muted}>
                    {item.quantity} × {money(item.unitPrice)}
                  </Text>
                  <Text style={styles.lineTotal}>{money(item.lineTotal)}</Text>
                </View>
              </View>
            ))}

            <View style={styles.divider} />
            <View style={styles.summaryRow}>
              <Text style={styles.muted}>قيمة المنتجات</Text>
              <Text style={styles.value}>{money(order.subtotal)}</Text>
            </View>
            <View style={styles.summaryRow}>
              <Text style={styles.muted}>التوصيل</Text>
              <Text style={styles.value}>{money(order.shippingFee)}</Text>
            </View>
            <View style={styles.summaryRow}>
              <Text style={styles.totalLabel}>الإجمالي</Text>
              <Text style={styles.total}>{money(order.total)}</Text>
            </View>
          </SectionCard>

          <SectionCard>
            <Text style={styles.sectionTitle}>بيانات الاستلام</Text>
            <Text style={styles.value}>{order.recipientName}</Text>
            <Text style={styles.value}>{order.recipientPhone}</Text>
            <Text style={styles.value}>
              {order.shippingCity} — {order.shippingAddress}
            </Text>
            {order.buyerNote ? (
              <Text style={styles.muted}>ملاحظة المشتري: {order.buyerNote}</Text>
            ) : null}
            {order.sellerNote ? (
              <Text style={styles.muted}>ملاحظة المتجر: {order.sellerNote}</Text>
            ) : null}
            <Text style={styles.muted}>
              {domainLabel('paymentMethod', order.paymentMethod, 'الدفع عند الاستلام')} · {order.paymentStatus === 'PAID' ? 'مدفوع' : 'غير مدفوع'}
            </Text>
          </SectionCard>

          {error ? <Text style={styles.errorInline}>{error}</Text> : null}

          {order.store?.id ? (
            <PrimaryButton
              label="عرض المتجر"
              variant="secondary"
              onPress={() => pushOnce(`/stores/${encodeURIComponent(order.store!.id)}`)}
            />
          ) : null}
        </View>
      ) : null}
    </DetailScaffold>
  );
}

const createThemeStyles = (colors: ColorPalette) => StyleSheet.create({
  pad: { paddingHorizontal: spacing.md, gap: spacing.md },
  statusRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  orderId: { ...typography.captionStrong, color: colors.muted },
  storeName: { ...typography.subtitle, color: colors.ink, textAlign: 'right' },
  itemLine: { flexDirection: 'row', gap: spacing.md, alignItems: 'center' },
  image: { width: 72, height: 72, borderRadius: radius.md, backgroundColor: colors.border },
  imagePlaceholder: {
    width: 72,
    height: 72,
    borderRadius: radius.md,
    backgroundColor: colors.brandSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  itemInfo: { flex: 1, alignItems: 'flex-start', gap: spacing.xs },
  productName: { ...typography.bodyStrong, color: colors.ink, textAlign: 'right' },
  lineTotal: { ...typography.bodyStrong, color: colors.brand },
  muted: { ...typography.caption, color: colors.muted, textAlign: 'right', lineHeight: 19 },
  divider: { height: 1, backgroundColor: colors.border },
  summaryRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  value: { ...typography.captionStrong, color: colors.ink, textAlign: 'right', flexShrink: 1 },
  totalLabel: { ...typography.bodyStrong, color: colors.ink },
  total: { fontSize: fontSizes[18], fontWeight: fontWeights.bold, color: colors.brand },
  sectionTitle: { ...typography.subtitle, color: colors.ink, textAlign: 'right' },
  errorInline: { ...typography.caption, color: colors.danger, textAlign: 'right' },
});
