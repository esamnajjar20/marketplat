import { useAppTheme } from '@/theme/ThemeProvider';
import { formatMoney } from '@/lib/formatters';
import { AppText as Text } from '@/components/ui/AppText';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { useCallback, useEffect, useRef, useState } from 'react';
import { TextInput, View } from 'react-native';
import { BrandRefreshControl } from '@/components/ui/BrandRefreshControl';
import { Chip, Spinner, Notice, PageShell, PrimaryButton, SectionCard, SkeletonList } from '@/components/ui';
import { confirmAlert } from '@/lib/confirm';
import { showToast } from '@/lib/toast';

import { pushOnce } from '@/lib/navigation';
import { useAuthSession, useAuthStatus, useAuthUser } from '@/features/auth/AuthContext';
import { fetchInstallments, payInstallment, type InstallmentRow, type SaleTransferMethod } from '@/features/sales/sales-extra.api';
import { installmentRemaining } from '@/features/sales/installments';
import { fontSizes, spacing, fontWeights, radius } from '@/theme/tokens';
import { ApiError } from '@/api/client';
import { createMobileOperationId } from '@/lib/operation-id';
import { normalizeNumericInput } from '@/lib/normalize-numeric-input';
import { formatSafeDate, formatRelativeTime } from '@/lib/date-format';
import { domainLabel } from '@/lib/status-labels';

import { useAsyncResource } from '@/hooks/useAsyncResource';
import { AppFlashList } from '@/components/ui/AppFlashList';
import { ListGapMd } from '@/components/ui/ListSeparator';

const money = (n: unknown) =>
  formatMoney(Number(n) || 0);

const EMPTY_INSTALLMENTS: InstallmentRow[] = [];

export default function InstallmentsScreen() {
  const { colors } = useAppTheme();

  const { user } = useAuthUser();
  const { accessToken, csrfToken } = useAuthSession();
  const { isRestoring } = useAuthStatus();
  const [kind, setKind] = useState<'upcoming' | 'overdue'>('upcoming');
  const listKey = `${user?.id ?? 'guest'}:${kind}`;
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [paymentMethodsById, setPaymentMethodsById] = useState<Record<string, SaleTransferMethod>>({});
  const [transferRefs, setTransferRefs] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState('');
  const [actionError, setActionError] = useState('');
  const [message, setMessage] = useState('');
  const paymentOperationsRef = useRef<Record<string, { fingerprint: string; id: string }>>({});
  const paymentMethods: Array<{ value: SaleTransferMethod; label: string }> = [
    { value: 'CASH', label: 'نقدي' }, { value: 'JAWWAL_PAY', label: 'جوال باي' },
    { value: 'BANK_PALESTINE', label: 'بنك فلسطين' }, { value: 'PALPAY', label: 'PalPay' },
    { value: 'CARD', label: 'بطاقة' }, { value: 'OTHER', label: 'أخرى' },
  ];

  // دورة الجلب الموحّدة (إلغاء الطلب القديم + تجاهل المتأخر). تُخزَّن هوية القائمة مع الصفوف
  // حتى لا تظهر أقساط «القادمة» أثناء تحميل «المتأخرة» (أو حساب آخر).
  const resource = useAsyncResource<{ key: string; rows: InstallmentRow[] }>(
    async (signal) => {
      const rows = await fetchInstallments(kind, accessToken as string, user?.id as string, signal);
      return { key: listKey, rows };
    },
    {
      key: listKey,
      manual: isRestoring || !accessToken || !user?.id,
      tag: 'installments',
      mapError: (e) => (e instanceof Error && e.message ? e.message : 'تعذر تحميل الأقساط.'),
    },
  );
  const { loading, reload } = resource;
  const visibleItems = resource.data?.key === listKey ? resource.data.rows : EMPTY_INSTALLMENTS;
  const error = actionError || resource.error || '';
  // رسائل الإجراء تظهر في رأس القائمة؛ تُعرض كتوست أيضًا حتى لا يفوّتها من ضغط زرًا في بطاقة بعيدة.
  useEffect(() => { if (actionError) showToast('تعذّر تسجيل الدفعة', actionError, 'error'); }, [actionError]);
  useEffect(() => { if (message) showToast('تم', message, 'success'); }, [message]);
  const load = useCallback(() => reload({ soft: true }), [reload]);
  const pullReload = useCallback(() => { void reload({ soft: true }); }, [reload]);

  useEffect(() => {
    setAmounts({});
    setTransferRefs({});
    paymentOperationsRef.current = {};
    setPaymentMethodsById({});
  }, [user?.id]);

  const collect = async (item: InstallmentRow) => {
    if (!accessToken) return;
    const remaining = installmentRemaining(item.amount, item.paidAmount);
    const amount = Number(normalizeNumericInput(amounts[item.id] ?? String(remaining)));
    if (!Number.isFinite(amount) || amount <= 0 || amount > remaining) {
      setActionError(`أدخل مبلغًا أكبر من صفر ولا يتجاوز ${money(remaining)}.`);
      return;
    }
    confirmAlert('تأكيد تحصيل القسط', `تسجيل دفعة بقيمة ${money(amount)}؟`, [
      { text: 'إلغاء', style: 'cancel' },
      {
        text: 'تأكيد',
        onPress: () => {
          setBusyId(item.id);
          setActionError('');
          setMessage('');
          const transferRef = transferRefs[item.id]?.trim() || '';
          const method = paymentMethodsById[item.id] ?? 'CASH';
          const fingerprint = JSON.stringify({ amount, method, transferRef });
          const existing = paymentOperationsRef.current[item.id];
          const operation = existing?.fingerprint === fingerprint
            ? existing
            : { fingerprint, id: createMobileOperationId(`installment-${item.id}`) };
          paymentOperationsRef.current[item.id] = operation;
          void payInstallment(item.id, amount, accessToken, csrfToken, operation.id, user?.id, method, transferRef)
            .then(() => {
              delete paymentOperationsRef.current[item.id];
              setMessage('تم تسجيل الدفعة بنجاح.');
              setAmounts((old) => ({ ...old, [item.id]: '' }));
              setTransferRefs((old) => ({ ...old, [item.id]: '' }));
              return load();
            })
            .catch((e) => {
              if (e instanceof ApiError && e.status !== undefined && e.status >= 400 && e.status < 500) {
                delete paymentOperationsRef.current[item.id];
              }
              setActionError(e instanceof Error ? e.message : 'تعذر تسجيل الدفعة.');
            })
            .finally(() => setBusyId(''));
        },
      },
    ]);
  };

  if (!user) {
    return (
      <PageShell title="الأقساط">
        <Notice>سجّل الدخول لإدارة الأقساط.</Notice>
        <PrimaryButton label="تسجيل الدخول" onPress={() => pushOnce('/login')} />
      </PageShell>
    );
  }

  return (
    <PageShell title="الأقساط" scroll={false}>
      <AppFlashList refreshControl={<BrandRefreshControl refreshing={resource.refreshing} onRefresh={pullReload} />}
        data={loading && visibleItems.length === 0 ? [] : visibleItems}
        keyExtractor={(item) => item.id}
        contentContainerStyle={{ paddingBottom: spacing.x4l }}
        ListHeaderComponent={
          <View style={{ gap: spacing.md, marginBottom: spacing.sm }}>
            <Notice tone="muted">
              تعرض الصفحة الأقساط المرتبطة بمبيعاتك. سجّل فقط المبلغ الذي استلمته فعليًا من العميل.
            </Notice>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
              <Chip label="القادمة" selected={kind === 'upcoming'} onPress={() => setKind('upcoming')} />
              <Chip label="المتأخرة" selected={kind === 'overdue'} onPress={() => setKind('overdue')} />
            </View>
            {message ? <Notice tone="success">{message}</Notice> : null}
            {error ? <Notice>{error}</Notice> : null}
            {loading && visibleItems.length > 0 ? <Spinner color={colors.brand} /> : null}
          </View>
        }
        ListEmptyComponent={
          loading ? (
            <SkeletonList count={4} />
          ) : (
            <Notice tone="muted">لا توجد أقساط {kind === 'overdue' ? 'متأخرة' : 'قادمة'}.</Notice>
          )
        }
        renderItem={({ item }) => {
          const remaining = installmentRemaining(item.amount, item.paidAmount);
          const saleId = item.sale?.id;
          return (
            <SectionCard>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: spacing.sm }}>
                <Text style={{ flex: 1, textAlign: 'right', fontSize: fontSizes[16], fontWeight: fontWeights.bold, color: colors.ink }}>
                  {item.sale?.entityTitle || `القسط ${item.installmentNo}`}
                </Text>
                <Text
                  style={{
                    flexShrink: 1, maxWidth: '48%', textAlign: 'right',
                    fontWeight: fontWeights.bold,
                    color: kind === 'overdue' ? colors.danger : colors.brand,
                  }}
                >
                  {money(remaining)}
                </Text>
              </View>
              <Text tone="muted">
                العميل: {item.sale?.customer?.name || item.sale?.buyerName || 'غير محدد'}
              </Text>
              <Text tone="muted">
                القسط رقم {item.installmentNo} · الاستحقاق {formatSafeDate(item.dueDate, 'date')} · {formatRelativeTime(item.dueDate)}
              </Text>
              <Text tone={item.status === 'OVERDUE' ? 'danger' : item.status === 'PAID' ? 'brand' : 'muted'} size={12}>
                الحالة: {domainLabel('installment', item.status, item.status)}
              </Text>
              <Text tone="muted">
                قيمة القسط: {money(item.amount)} · المدفوع: {money(item.paidAmount)}
              </Text>
              <TextInput allowFontScaling maxFontSizeMultiplier={1.3}
                accessibilityLabel={`مبلغ تحصيل القسط ${item.installmentNo}`}
                value={amounts[item.id] ?? String(remaining)}
                onChangeText={(v) => setAmounts((old) => ({ ...old, [item.id]: v }))}
                keyboardType="decimal-pad"
                placeholder="مبلغ التحصيل"
                placeholderTextColor={colors.muted}
                textAlign="right"
                style={{
                  borderWidth: 1,
                  borderColor: colors.border,
                  borderRadius: radius.control,
                  padding: spacing.lg,
                  minHeight: 52,
                  color: colors.ink,
                }}
              />
              <Text tone="muted" strong>وسيلة الدفع الفعلية</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs }}>
                {paymentMethods.map((method) => (
                  <Pressable key={method.value} accessibilityRole="radio" accessibilityState={{ selected: (paymentMethodsById[item.id] ?? 'CASH') === method.value }} onPress={() => setPaymentMethodsById((old) => ({ ...old, [item.id]: method.value }))} style={{ borderWidth: 1, borderColor: (paymentMethodsById[item.id] ?? 'CASH') === method.value ? colors.brand : colors.border, backgroundColor: (paymentMethodsById[item.id] ?? 'CASH') === method.value ? colors.brandSoft : colors.surface, borderRadius: radius.md, paddingHorizontal: spacing.md, paddingVertical: spacing.sm, minHeight: 44, justifyContent: 'center' }}>
                    <Text tone="ink" style={(paymentMethodsById[item.id] ?? 'CASH') === method.value ? { color: colors.brandOnSoft } : undefined}>{method.label}</Text>
                  </Pressable>
                ))}
              </View>
              {(paymentMethodsById[item.id] ?? 'CASH') !== 'CASH' && (paymentMethodsById[item.id] ?? 'CASH') !== 'OTHER' ? <TextInput allowFontScaling maxFontSizeMultiplier={1.3}
                accessibilityLabel={`مرجع تحويل القسط ${item.installmentNo}`}
                value={transferRefs[item.id] ?? ''}
                onChangeText={(v) => setTransferRefs((old) => ({ ...old, [item.id]: v }))}
                maxLength={160}
                placeholder="مرجع التحويل (اختياري)"
                placeholderTextColor={colors.muted}
                textAlign="right"
                style={{ borderWidth: 1, borderColor: colors.border, borderRadius: radius.control, padding: spacing.lg, minHeight: 52, color: colors.ink }}
              /> : null}
              <PrimaryButton
                label="تسجيل التحصيل"
                onPress={() => void collect(item)}
                busy={busyId === item.id}
                disabled={remaining <= 0}
              />
              {saleId ? (
                <Pressable accessibilityRole="button" style={{ minHeight: 44, justifyContent: 'center' }} onPress={() => pushOnce({ pathname: '/sales/[id]', params: { id: saleId } })}>
                  <Text tone="brand" strong>عرض البيع المرتبط ←</Text>
                </Pressable>
              ) : null}
            </SectionCard>
          );
        }}
        ItemSeparatorComponent={ListGapMd}
        ListFooterComponent={
          <PrimaryButton label="عرض الديون" variant="secondary" onPress={() => pushOnce('/debts')} />
        }
      />
    </PageShell>
  );
}
