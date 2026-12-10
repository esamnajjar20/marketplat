import type { ColorPalette } from '@/theme/tokens';
import { useAppTheme } from '@/theme/ThemeProvider';
import { useMemo, useRef } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { View } from 'react-native';
import { AppText } from '@/components/ui/AppText';
import { PageShell, PrimaryButton, SectionCard, Notice, LoadingState } from '@/components/ui';
import { useAuthSession, useAuthStatus, useAuthUser } from '@/features/auth/AuthContext';
import { fetchMarketplaceOrder, type MarketplaceOrder } from '@/features/commerce/orders.api';
import { useAsyncResource } from '@/hooks/useAsyncResource';
import { fontSizes, spacing, typography, fontWeights, radius } from '@/theme/tokens';

export default function OrderConfirmationScreen() {
  const { colors } = useAppTheme();
  const styles = useMemo(() => createThemeStyles(colors), [colors]);

  const params = useLocalSearchParams<{ orderId?: string | string[]; status?: string | string[] }>();
  const orderId = Array.isArray(params.orderId) ? params.orderId[0] : params.orderId;
  const status = Array.isArray(params.status) ? params.status[0] : params.status;
  const queued = status === 'queued';
  const created = status === 'created' && typeof orderId === 'string' && orderId.trim().length > 0;
  const { user } = useAuthUser();
  const { accessToken } = useAuthSession();
  const { isRestoring } = useAuthStatus();
  const tokenRef = useRef(accessToken);
  tokenRef.current = accessToken;

  // نجاح "created" لا يُعرض إلا بعد التحقق من وجود الطلب فعلا لدى الخادم (لا يكفي معرّف في الرابط).
  const verification = useAsyncResource<MarketplaceOrder>(
    async () => {
      const token = tokenRef.current;
      if (!orderId) throw new Error('معرّف الطلب غير صالح.');
      if (!token) throw new Error('سجّل الدخول للتحقق من الطلب.');
      return fetchMarketplaceOrder(orderId, token, user?.id);
    },
    {
      key: `${orderId ?? ''}|${user?.id ?? ''}`,
      manual: !created || isRestoring,
      tag: 'order-confirmation',
      mapError: (e) => (e instanceof Error && e.message ? e.message : 'تعذر التحقق من الطلب.'),
    },
  );
  const verifiedOrder = created ? verification.data : null;
  const verifying = created && !verifiedOrder && !verification.error && (isRestoring || verification.loading || !verification.data);
  const unverified = created && !verifiedOrder && !verifying;
  const invalid = (!queued && !created) || unverified;

  if (verifying) {
    return (
      <PageShell title="جارٍ التحقق من الطلب">
        <LoadingState message="جارٍ التحقق من الطلب…" />
      </PageShell>
    );
  }

  return (
    <PageShell title={invalid ? 'حالة الطلب غير متاحة' : queued ? 'الطلب محفوظ' : 'تم إرسال الطلب'}>
      {invalid ? (
        <SectionCard>
          <Notice>{unverified && verification.error ? `${verification.error} ` : ''}لم نتمكن من التحقق من حالة الطلب من الرابط الحالي. لا يعني فتح هذه الشاشة أن الطلب أُرسل.</Notice>
          {unverified ? <PrimaryButton label="إعادة المحاولة" variant="secondary" onPress={() => void verification.reload()} /> : null}
          <PrimaryButton label="عرض طلباتي" onPress={() => router.replace('/orders')} />
          <PrimaryButton label="العودة إلى السوق" variant="secondary" onPress={() => router.replace('/')} />
        </SectionCard>
      ) : <SectionCard>
        <View importantForAccessibility="no-hide-descendants" style={[styles.mark, queued && styles.pendingMark]}><AppText style={[styles.check, queued && styles.pendingIcon]}>{queued ? '◷' : '✓'}</AppText></View>
        <AppText style={styles.title}>{queued ? 'طلبك محفوظ على هذا الجهاز' : 'وصل طلبك إلى المتجر'}</AppText>
        <AppText style={styles.body}>
          {queued
            ? 'لم يتمكن التطبيق من تأكيد استلام الخادم للطلب. حُفظ الطلب محليًا وسيُعاد إرساله عند عودة الاتصال. لا تعتبره طلبًا مستلمًا لدى المتجر بعد.'
            : 'استلم المتجر طلبك. يمكنك متابعة حالته وتفاصيله من صفحة الطلب.'}
        </AppText>
        {queued ? <Notice tone="warning">قد يتغير السعر أو المخزون قبل المزامنة. راجع حالة العملية بعد عودة الاتصال.</Notice> : orderId ? <AppText style={styles.orderRef}>رقم الطلب: {orderId.slice(-8).toUpperCase()}</AppText> : null}
        {!queued ? (
          <View style={styles.steps}>
            <AppText style={styles.stepsTitle}>ماذا بعد؟</AppText>
            <AppText style={styles.step}>١. يراجع المتجر طلبك ويؤكد توفر المنتج.</AppText>
            <AppText style={styles.step}>٢. يتواصل معك المتجر لتنسيق التسليم.</AppText>
            <AppText style={styles.step}>٣. تدفع عند الاستلام بعد فحص المنتج.</AppText>
          </View>
        ) : null}
        {queued ? (
          <PrimaryButton label="عرض العمليات بانتظار المزامنة" onPress={() => router.replace('/offline-queue')} />
        ) : orderId ? (
          <PrimaryButton label="عرض تفاصيل الطلب" onPress={() => router.replace(`/orders/${encodeURIComponent(orderId)}`)} />
        ) : null}
        <PrimaryButton label={queued ? 'العودة إلى السوق' : 'عرض طلباتي'} variant="secondary" onPress={() => router.replace(queued ? '/' : '/orders')} />
      </SectionCard>}
    </PageShell>
  );
}

const createThemeStyles = (colors: ColorPalette) => ({
  mark: { width: 64, height: 64, borderRadius: radius.xxl, alignSelf: 'center' as const, alignItems: 'center' as const, justifyContent: 'center' as const, backgroundColor: colors.successSoft },
  pendingMark: { backgroundColor: colors.warningSoft },
  pendingIcon: { color: colors.warningText },
  check: { color: colors.successText, fontSize: fontSizes[34], fontWeight: fontWeights.bold },
  title: { color: colors.ink, ...typography.title, textAlign: 'center' as const },
  body: { color: colors.muted, ...typography.body, textAlign: 'center' as const, lineHeight: 24 },
  orderRef: { color: colors.brandOnSoft, ...typography.captionStrong, textAlign: 'center' as const, padding: spacing.sm, backgroundColor: colors.brandSoft, borderRadius: radius.sm },
  steps: { gap: spacing.xs, alignSelf: 'stretch' as const },
  stepsTitle: { color: colors.ink, ...typography.bodyStrong, textAlign: 'right' as const },
  step: { color: colors.muted, ...typography.body, textAlign: 'right' as const },
});
