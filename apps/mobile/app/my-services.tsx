import { useAppTheme } from '@/theme/ThemeProvider';
import { formatMoney } from '@/lib/formatters';
import { AppText as Text } from '@/components/ui/AppText';
import { AccessiblePressable as Press } from '@/components/AccessiblePressable';
import { useCallback, useState } from 'react';
import { View } from 'react-native';
import { BrandRefreshControl } from '@/components/ui/BrandRefreshControl';
import { Badge, ListEmpty, ListStaleError, PaginatedFooter, Notice, PageShell, PrimaryButton, SectionCard, LoadingState } from '@/components/ui';
import { AppIcon } from '@/components/Icons';
import { AppImage } from '@/components/AppImage';
import { confirmAlert } from '@/lib/confirm';
import { pushOnce } from '@/lib/navigation';
import { useAuthSession, useAuthStatus, useAuthUser } from '@/features/auth/AuthContext';
import { deleteMyServiceListing, fetchMyServiceListingsPage, type ServiceListing } from '@/features/services/services.api';
import { onlineOnlyBlockReason } from '@/lib/offline-support';
import { statusLabel } from '@/lib/status-labels';
import { formatRelativeTime } from '@/lib/date-format';
import { radius, spacing } from '@/theme/tokens';
import { usePaginatedList } from '@/hooks/usePaginatedList';
import { showToast } from '@/lib/toast';
import { AppFlashList } from '@/components/ui/AppFlashList';
import { ListGapMd } from '@/components/ui/ListSeparator';

export default function MyServicesScreen() {
  const { colors } = useAppTheme();

  const { user } = useAuthUser();
  const { accessToken, csrfToken } = useAuthSession();
  const { isRestoring } = useAuthStatus();
  const [deletingId, setDeletingId] = useState('');
  const fetchPage = useCallback(async (page: number, signal: AbortSignal) => {
    if (!accessToken) return { items: [], meta: { page: 1, totalPages: 1 } };
    const result = await fetchMyServiceListingsPage(accessToken, page, 30, signal);
    return { items: result.items, meta: { page: result.page, totalPages: result.totalPages, total: result.total } };
  }, [accessToken]);
  const list = usePaginatedList<ServiceListing>({
    key: `my-services:${user?.id ?? 'anonymous'}:${Boolean(accessToken)}`,
    pageSize: 30,
    enabled: Boolean(accessToken && user && !isRestoring),
    fetchPage,
    getItemKey: (item) => item.id,
    mapError: () => 'تعذر تحميل خدماتك. حاول مرة أخرى.',
  });

  const remove = async (id: string) => {
    const blocked = await onlineOnlyBlockReason('delete-service');
    if (blocked) {
      showToast(blocked.title, blocked.message, 'info');
      return;
    }
    confirmAlert('حذف الخدمة', 'هل تريد حذف هذه الخدمة؟', [
    { text: 'إلغاء', style: 'cancel' },
    {
      text: 'حذف',
      style: 'destructive',
      onPress: () => {
        if (!accessToken || deletingId) return;
        void (async () => {
          // Connectivity may have dropped while the confirmation dialog was open: re-check right
          // before the request, not only before the dialog.
          const blockedNow = await onlineOnlyBlockReason('delete-service');
          if (blockedNow) {
            showToast(blockedNow.title, blockedNow.message, 'info');
            return;
          }
          setDeletingId(id);
          await deleteMyServiceListing(id, accessToken, csrfToken)
            .then(async () => {
              list.updateItems((current) => current.filter((item) => item.id !== id));
              showToast('تم حذف الخدمة', 'تم حذف الخدمة من قائمتك.', 'success');
              await list.refresh();
            })
            .catch((error) => showToast('تعذر الحذف', error instanceof Error ? error.message : 'حاول مرة أخرى.', 'error'))
            .finally(() => setDeletingId(''));
        })();
      },
    },
  ]);
  };

  const needsLogin = !isRestoring && (!accessToken || !user);
  const initialLoading = isRestoring || (list.loading && list.items.length === 0);
  const statusTone = (status?: string): 'success' | 'muted' => (status === 'ACTIVE' ? 'success' : 'muted');

  return (
    <PageShell title="خدماتي" scroll={false}>
      <AppFlashList
        data={initialLoading || needsLogin || (list.error && list.items.length === 0) ? [] : list.items}
        keyExtractor={(item) => item.id}
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingBottom: spacing.xl }}
        refreshControl={<BrandRefreshControl refreshing={list.refreshing} onRefresh={() => void list.refresh()} />}
        ListHeaderComponent={(
          <View style={{ gap: spacing.md, marginBottom: spacing.md }}>
            <Text tone="muted" size={13}>نظّم خدماتك وتابع أسعارها وحالتها من مكان واحد.</Text>
            {needsLogin ? <><Notice>سجّل الدخول لإدارة خدماتك.</Notice><PrimaryButton label="تسجيل الدخول" onPress={() => pushOnce('/login')} /></> : undefined}
            {!needsLogin && accessToken ? <PrimaryButton label="+ إضافة خدمة" onPress={() => pushOnce('/service-editor')} /> : undefined}
            <ListStaleError list={list} />
          </View>
        )}
        ListEmptyComponent={isRestoring ? <LoadingState message="جارٍ استعادة الجلسة…" /> : needsLogin ? undefined : <ListEmpty list={list} loadingMessage="جاري تحميل خدماتك…" errorTitle="تعذر تحميل الخدمات" emptyTitle="لم تضف أي خدمة بعد" emptyDescription="أنشئ أول خدمة ليتمكن العملاء من العثور عليها." />}
        renderItem={({ item }) => (
          <SectionCard>
            <Press accessibilityRole="button" onPress={() => pushOnce({ pathname: '/services/[id]', params: { id: item.id } })}>
              <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md }}>
                {item.images?.[0]
                  ? <AppImage variant="list" uri={item.images[0]} style={{ width: 72, height: 72, borderRadius: radius.md }} />
                  : <View style={{ width: 72, height: 72, borderRadius: radius.md, backgroundColor: colors.brandSoft, alignItems: 'center', justifyContent: 'center' }}><AppIcon name="service" size={26} color={colors.brandOnSoft} /></View>}
                <View style={{ flex: 1, minWidth: 0, gap: spacing.xs }}>
                  <Text tone="ink" strong size={16}>{item.title}</Text>
                  <Text tone="muted">{item.category?.nameAr || item.category?.name || 'بدون تصنيف'}{item.createdAt ? ` · ${formatRelativeTime(item.createdAt)}` : ''}</Text>
                  <Text tone="brand" strong>{item.pricingType === 'NEGOTIABLE' ? 'السعر قابل للتفاوض' : `${formatMoney(item.price)}${item.pricingType === 'STARTING_FROM' ? ' وما فوق' : ''}`}</Text>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs }}>
                    <Badge label={statusLabel(item.status || 'ACTIVE')} tone={statusTone(item.status)} />
                    {item.durationEstimate ? <Badge label={item.durationEstimate} tone="muted" /> : undefined}
                  </View>
                </View>
              </View>
            </Press>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
              <View style={{ flexGrow: 1, flexBasis: '45%' }}><PrimaryButton label="تعديل" variant="secondary" onPress={() => pushOnce({ pathname: '/service-editor', params: { id: item.id } })} /></View>
              <View style={{ flexGrow: 1, flexBasis: '45%' }}><PrimaryButton label="حذف" variant="danger" busy={deletingId === item.id} disabled={Boolean(deletingId)} onPress={() => void remove(item.id)} /></View>
            </View>
          </SectionCard>
        )}
        ItemSeparatorComponent={ListGapMd}
        ListFooterComponent={<PaginatedFooter list={list} />}
      />
    </PageShell>
  );
}
