import { AppText as Text } from '@/components/ui/AppText';
import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { BrandRefreshControl } from '@/components/ui/BrandRefreshControl';
import { ListEmpty, ListStaleError, PaginatedFooter, LoadingState, Notice, PageShell, PrimaryButton, SectionCard } from '@/components/ui';
import { confirmAlert } from '@/lib/confirm';
import { router } from 'expo-router';
import { pushOnce } from '@/lib/navigation';
import { useAuthActions, useAuthSession, useAuthStatus, useAuthUser } from '@/features/auth/AuthContext';
import { fetchMyAppointments, updateAppointmentStatus, type AppointmentRow } from '@/features/appointments/appointments.api';
import { fetchMyServiceProvider } from '@/features/services/providers.api';
import { ApiError } from '@/api/client';
import { spacing } from '@/theme/tokens';
import { formatDate } from '@/lib/formatters';
import { formatRelativeTime } from '@/lib/date-format';
import { usePaginatedList } from '@/hooks/usePaginatedList';
import { AppFlashList } from '@/components/ui/AppFlashList';
import { ListGapMd } from '@/components/ui/ListSeparator';
import { domainLabel } from '@/lib/status-labels';


export default function AppointmentsScreen() {

  const { user } = useAuthUser();
  const { accessToken, csrfToken } = useAuthSession();
  const { isRestoring } = useAuthStatus();
  const { getAccessToken } = useAuthActions();
  const [providerId, setProviderId] = useState<string | null>(null);
  const [providerLoading, setProviderLoading] = useState(true);
  // لا تُعرض البطاقات قبل أول رد عن دور المزود، كي لا تظهر بطاقة مزود بدور عميل ثم تتبدل.
  const [providerResolved, setProviderResolved] = useState(false);
  const busyRef = useRef(false);
  const [providerError, setProviderError] = useState('');
  const [providerRetry, setProviderRetry] = useState(0);
  const [busyId, setBusyId] = useState('');
  const [actionError, setActionError] = useState('');
  const list = usePaginatedList<AppointmentRow>({
    key: `appointments:${user?.id ?? 'guest'}`,
    pageSize: 20,
    enabled: Boolean(accessToken && user && !isRestoring),
    fetchPage: async (page, signal) => {
      const token = getAccessToken();
      if (!token) throw new Error('انتهت جلسة الدخول. سجّل الدخول مجددًا.');
      const result = await fetchMyAppointments(token, user?.id, page, 20, signal);
      return { items: result.items, meta: { page: result.page, totalPages: result.totalPages, total: result.total } };
    },
    getItemKey: (item) => item.id,
    mapError: () => 'تعذر تحميل المواعيد. تحقق من الاتصال وحاول مرة أخرى.',
  });

  useEffect(() => {
    if (isRestoring) return;
    const token = getAccessToken();
    if (!token) { setProviderId(null); setProviderError('انتهت جلسة الدخول.'); setProviderLoading(false); setProviderResolved(true); return; }
    let active = true;
    setProviderLoading(true);
    setProviderError('');
    void fetchMyServiceProvider(token)
      .then((provider) => { if (active) setProviderId(provider?.id ?? null); })
      .catch((cause) => {
        if (active) {
          setProviderId(null);
          const notAProvider = cause instanceof ApiError && (cause.code === 'SELLER_NOT_FOUND' || cause.code === 'SERVICE_PROVIDER_NOT_FOUND');
          if (!notAProvider) {
            setProviderError(cause instanceof Error ? cause.message : 'تعذر تحميل ملف مقدم الخدمة.');
          }
        }
      })
      .finally(() => { if (active) { setProviderLoading(false); setProviderResolved(true); } });
    return () => { active = false; };
  }, [accessToken, getAccessToken, isRestoring, user?.id, providerRetry]);

  const update = (item: AppointmentRow, status: 'COMPLETED' | 'CANCELLED' | 'NO_SHOW') => {
    if (busyRef.current) return;
    const token = getAccessToken();
    if (!token) { router.push('/login'); return; }
    confirmAlert('تحديث الموعد', `هل تريد تغيير الحالة إلى «${domainLabel('appointment', status)}»؟`, [
      { text: 'تراجع', style: 'cancel' },
      { text: 'تأكيد', onPress: () => {
        if (busyRef.current) return;
        const currentToken = getAccessToken();
        if (!currentToken) { router.push('/login'); return; }
        busyRef.current = true;
        setBusyId(item.id);
        setActionError('');
        void updateAppointmentStatus(item.id, status, currentToken, csrfToken)
          // تحديث محلي للعنصر: لا نعيد الصفحة الأولى ولا نفقد الصفحات المحملة، ولا يبقى زر قديم إن فشل تحديث القائمة.
          .then(() => { list.updateItems((current) => current.map((row) => (row.id === item.id ? { ...row, status } : row))); })
          .catch((e) => setActionError(e instanceof Error ? e.message : 'تعذر تحديث الموعد.'))
          .finally(() => { busyRef.current = false; setBusyId(''); });
      } },
    ]);
  };

  const formatted = (value: string) => formatDate(value, 'dateTime');
  const relative = (value: string) => formatRelativeTime(value);
  // لون الحالة دلالي: الإتمام نجاح، الإلغاء/عدم الحضور خطر، والمجدول بلون العلامة.
  const statusTone = (status: string | null | undefined): 'brand' | 'success' | 'danger' | 'muted' => {
    if (status === 'COMPLETED') return 'success';
    if (status === 'CANCELLED' || status === 'NO_SHOW') return 'danger';
    if (status === 'SCHEDULED') return 'brand';
    return 'muted';
  };
  const needsLogin = !isRestoring && (!accessToken || !user);
  const waitingRole = !needsLogin && !providerResolved;
  const showInitialState = isRestoring || list.loading || needsLogin || waitingRole || (!!list.error && list.items.length === 0);

  const renderAppointment = ({ item }: { item: AppointmentRow }) => {
    const isCustomer = item.request?.customerId === user?.id;
    const isProvider = !!providerId && item.providerId === providerId;
    const scheduled = item.status === 'SCHEDULED';
    return (
      <SectionCard>
        <Text tone="ink" strong size={17}>{item.request?.listing?.title || 'موعد خدمة'}</Text>
        <Text tone={statusTone(item.status)} strong>{domainLabel('appointment', item.status, item.status || 'مجدول')}</Text>
        <Text tone="ink">البداية: {formatted(item.scheduledStart)} ({relative(item.scheduledStart)})</Text>
        <Text tone="ink">النهاية: {formatted(item.scheduledEnd)}</Text>
        {isProvider && item.request?.customer?.name ? <Text tone="muted">مع العميل: {item.request.customer.name}</Text> : undefined}
        {!isProvider && (isCustomer || !providerError) && item.provider?.businessName ? <Text tone="muted">مقدّم الخدمة: {item.provider.businessName}</Text> : undefined}
        {item.notes ? <Text tone="muted">{item.notes}</Text> : undefined}
        {scheduled && (isCustomer || isProvider) ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
            {isCustomer ? <View style={{ flex: 1, minWidth: 120 }}><PrimaryButton label="إلغاء الموعد" variant="danger" busy={busyId === item.id} disabled={Boolean(busyId)} onPress={() => update(item, 'CANCELLED')} /></View> : undefined}
            {isProvider && !isCustomer ? <>
              <View style={{ flex: 1, minWidth: 120 }}><PrimaryButton label="إتمام" variant="secondary" busy={busyId === item.id} disabled={Boolean(busyId)} onPress={() => update(item, 'COMPLETED')} /></View>
              <View style={{ flex: 1, minWidth: 120 }}><PrimaryButton label="لم يحضر" variant="secondary" busy={busyId === item.id} disabled={Boolean(busyId)} onPress={() => update(item, 'NO_SHOW')} /></View>
            </> : undefined}
          </View>
        ) : undefined}
      </SectionCard>
    );
  };

  return (
    <PageShell title="المواعيد" scroll={false}>
      <AppFlashList ItemSeparatorComponent={ListGapMd}
        data={showInitialState ? [] : list.items}
        keyExtractor={(item) => item.id}
        contentContainerStyle={{ paddingBottom: spacing.xl }}
        refreshControl={<BrandRefreshControl refreshing={list.refreshing} onRefresh={() => void list.refresh()} />}
        ListHeaderComponent={(
          <View style={{ gap: spacing.md, paddingBottom: spacing.md }}>
            <Notice tone="muted">تظهر هنا المواعيد المرتبطة بطلبات الخدمات. يمكن للعميل الإلغاء، ولمقدم الخدمة الإتمام أو تسجيل عدم الحضور.</Notice>
            {needsLogin ? <PrimaryButton label="تسجيل الدخول" onPress={() => pushOnce('/login')} /> : undefined}
            <ListStaleError list={list} />
            {providerLoading ? <Notice tone="muted">جارٍ التحقق من صلاحيات مقدم الخدمة…</Notice> : null}
            {providerError ? <View style={{ gap: spacing.xs }}><Notice>تعذر تحميل ملف مقدم الخدمة؛ قد لا تظهر إجراءات إتمام الموعد أو تسجيل عدم الحضور حتى ينجح التحميل. {providerError}</Notice><PrimaryButton label="إعادة تحميل ملف مقدم الخدمة" variant="secondary" onPress={() => setProviderRetry(value => value + 1)} /></View> : null}
            {actionError ? <Notice>{actionError}</Notice> : undefined}
          </View>
        )}
        ListEmptyComponent={isRestoring ? <LoadingState message="جارٍ استعادة الجلسة…" /> : needsLogin ? undefined : waitingRole ? <LoadingState message="جارٍ التحقق من صلاحيات الحساب…" /> : <ListEmpty list={list} loadingMessage="جاري تحميل المواعيد…" errorTitle="تعذر تحميل المواعيد" emptyTitle="لا توجد مواعيد حاليًا" emptyDescription="بعد قبول طلب خدمة، يمكنك ترتيب موعد من تفاصيل الطلب." />}
        renderItem={renderAppointment}
        onEndReached={() => void list.loadMoreAuto()}
        onEndReachedThreshold={0.4}
        ListFooterComponent={<PaginatedFooter list={list} moreLabel="تحميل مواعيد أقدم" />}
      />
    </PageShell>
  );
}
