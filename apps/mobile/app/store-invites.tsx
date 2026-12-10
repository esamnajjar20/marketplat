
import { usePullRefresh } from '@/hooks/usePullRefresh';
import { invalidateNavigationCapabilities } from '@/lib/navigation-policy';
import { AppText as Text } from '@/components/ui/AppText';
import { useCallback, useRef, useState } from 'react';
import { View } from 'react-native';
import { BrandRefreshControl } from '@/components/ui/BrandRefreshControl';
import { confirmAlert } from '@/lib/confirm';

import { pushOnce } from '@/lib/navigation';
import { useAuthSession } from '@/features/auth/AuthContext';
import { acceptStoreInvite, fetchMyStoreInvites, removeStoreMember, type StoreMember } from '@/features/commerce/store-management.api';
import { Badge, EmptyState, LoadingState, Notice, PageShell, PrimaryButton, SectionCard, SectionHeader } from '@/components/ui';
import { spacing } from '@/theme/tokens';
import { useAsyncResource } from '@/hooks/useAsyncResource';
import { roleLabel } from '@/lib/status-labels';
import { domainStatusLabel } from '@marketplat/contracts';
import { formatRelativeTime } from '@/lib/date-format';
import { showToast } from '@/lib/toast';
import { AppFlashList } from '@/components/ui/AppFlashList';

const inviteKeyExtractor = (item: StoreMember) => item.id;
const inviteRoleLabel = (role?: string | null) => (role ? domainStatusLabel('role', role.toUpperCase(), 'غير معروف') : roleLabel(role));
const InviteSeparator = () => <View style={{ height: spacing.md }} />;

export default function StoreInvitesScreen() {

  const { accessToken, csrfToken } = useAuthSession();
  const [busyId, setBusyId] = useState('');
  const [actionError, setActionError] = useState('');
  const busyRef = useRef(false);

  // دورة الجلب الموحّدة: تلغي الطلب القديم وتتجاهل الاستجابة المتأخرة عند تغيّر الحساب.
  const resource = useAsyncResource<StoreMember[]>(
    () => fetchMyStoreInvites(accessToken as string),
    {
      key: accessToken ? '1' : '0', // لا يعتمد على قيمة التوكن: تجديده لا يعيد تحميل الصفحة ويمسح الحالة
      manual: !accessToken,
      tag: 'store-invites',
      mapError: (e) => (e instanceof Error && e.message ? e.message : 'تعذر تحميل الدعوات.'),
    },
  );
  const { loading, reload, setData } = resource;
  const items = resource.data ?? [];
  const error = actionError || resource.error || '';
  const softReload = useCallback(() => reload({ soft: true }), [reload]);
  const { refreshing: pullRefreshing, onRefresh: onPullRefresh } = usePullRefresh(softReload);

  const accept = async (item: StoreMember) => {
    if (!accessToken || busyRef.current) return;
    busyRef.current = true;
    setBusyId(item.id);
    setActionError('');
    try {
      await acceptStoreInvite(item.id, accessToken, csrfToken);
      invalidateNavigationCapabilities();
      // تحديث محلي فوري (تختفي الدعوة المقبولة)، ثم مزامنة خلفية لا يعطّلها فشلها.
      setData((current) => (current ?? []).filter((entry) => entry.id !== item.id));
      showToast('تم قبول الدعوة', 'أصبحت عضوًا في المتجر.', 'success');
      void reload({ soft: true });
    } catch (e) {
      setActionError(e instanceof Error ? e.message : 'تعذر قبول الدعوة.');
    } finally {
      busyRef.current = false;
      setBusyId('');
    }
  };

  const decline = async (item: StoreMember) => {
    if (!accessToken || !item.store?.id || busyRef.current) return;
    confirmAlert('رفض دعوة المتجر', `لن تنضم إلى «${item.store.name}». هل تريد رفض الدعوة؟`, [
      { text: 'رجوع', style: 'cancel' },
      { text: 'رفض الدعوة', style: 'destructive', onPress: () => {
        if (busyRef.current) return;
        busyRef.current = true;
        setBusyId(item.id);
        setActionError('');
        void removeStoreMember(item.store!.id, item.id, accessToken, csrfToken)
          .then(() => setData((current) => (current ?? []).filter((entry) => entry.id !== item.id)))
          .catch((e) => setActionError(e instanceof Error ? e.message : 'تعذر رفض الدعوة.'))
          .finally(() => { busyRef.current = false; setBusyId(''); });
      } },
    ]);
  };

  return (
    <PageShell title="دعوات المتاجر" scroll={false}>
      {!accessToken ? (
        <>
          <Notice>سجّل الدخول لعرض الدعوات.</Notice>
          <PrimaryButton label="تسجيل الدخول" onPress={() => pushOnce('/login')} />
        </>
      ) : (
        <AppFlashList refreshControl={<BrandRefreshControl refreshing={pullRefreshing} onRefresh={() => void onPullRefresh()} />}
          data={loading ? [] : items}
          keyExtractor={inviteKeyExtractor}
          contentContainerStyle={{ paddingBottom: spacing.x4l }}
          ListHeaderComponent={
            <View style={{ gap: spacing.sm, marginBottom: spacing.sm }}>
              {loading ? <LoadingState message="جارٍ تحميل الدعوات…" /> : null}
              {error ? <Notice>{error}</Notice> : null}
            </View>
          }
          ListEmptyComponent={!loading ? (error ? <PrimaryButton label="إعادة المحاولة" variant="secondary" onPress={() => { setActionError(''); void reload(); }} /> : <EmptyState icon="store" title="لا توجد دعوات معلّقة" description="ستظهر هنا الدعوات التي تصلك للانضمام إلى متجر." />) : undefined}
          renderItem={({ item }) => (
            <SectionCard>
              <SectionHeader title={item.store?.name || 'متجر'} subtitle={`الداعي: ${item.invitedBy?.name || 'صاحب المتجر'}`} />
              <View style={{ alignItems: 'flex-start' }}>
                <Badge tone="muted" label={`الدور: ${inviteRoleLabel(item.role)}`} />
              </View>
              {item.invitedAt && Number.isFinite(Date.parse(item.invitedAt)) ? <Text tone="muted" size={12}>وصلت {formatRelativeTime(item.invitedAt)}</Text> : null}
              <PrimaryButton label="قبول الدعوة" busy={busyId === item.id} disabled={!!busyId} onPress={() => void accept(item)} />
              <PrimaryButton label="رفض الدعوة" variant="secondary" disabled={!!busyId || !item.store?.id} onPress={() => decline(item)} />
            </SectionCard>
          )}
          ItemSeparatorComponent={InviteSeparator}
        />
      )}
    </PageShell>
  );
}
