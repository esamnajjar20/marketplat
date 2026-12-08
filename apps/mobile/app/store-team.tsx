import { useAppTheme } from '@/theme/ThemeProvider';
import { AppText as Text } from '@/components/ui/AppText';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';
import { confirmAlert } from '@/lib/confirm';
import { router, useLocalSearchParams } from 'expo-router';
import { pushOnce } from '@/lib/navigation';
import { useAuthSession, useAuthUser } from '@/features/auth/AuthContext';
import { fetchMyStore } from '@/features/commerce/commerce.api';
import { fetchMyActiveStoreMemberships, fetchStoreMembers, inviteStoreMember, removeStoreMember, updateStoreMemberRole, type StoreMember } from '@/features/commerce/store-management.api';
import { ErrorState, Field, Notice, Badge, PageShell, PrimaryButton, SectionCard } from '@/components/ui';
import { AppIcon } from '@/components/Icons';
import { AppImage } from '@/components/AppImage';
import { fontSizes, spacing, fontWeights, radius } from '@/theme/tokens';
import { roleLabel, domainLabel } from '@/lib/status-labels';
import { formatRelativeTime } from '@/lib/date-format';
import { DOMAIN_STATUS_LABELS, STORE_MEMBER_ROLES } from '@marketplat/contracts';

const roles = STORE_MEMBER_ROLES.map((value) => [value, DOMAIN_STATUS_LABELS.storeMemberRole[value]] as const);

import { useAsyncResource } from '@/hooks/useAsyncResource';

type TeamData = { storeId: string; storeName: string; myRole: StoreMember['role'] | 'OWNER' | ''; items: StoreMember[]; total: number; totalPages: number };
const EMPTY_MEMBERS: StoreMember[] = [];
const memberStatusTone = (status: string): 'success' | 'muted' | 'accent' => (status === 'ACTIVE' ? 'success' : status === 'REMOVED' ? 'muted' : 'accent');

export default function StoreTeamScreen() {
  const { colors } = useAppTheme();

  const { user } = useAuthUser();
  const { accessToken, csrfToken } = useAuthSession();
  const routeParams = useLocalSearchParams<{ storeId?: string | string[] }>();
  const requestedStoreId = Array.isArray(routeParams.storeId) ? routeParams.storeId[0] : routeParams.storeId;
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<StoreMember['role']>('STAFF');
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const [moreMembers, setMoreMembers] = useState<StoreMember[]>([]);
  const [memberPage, setMemberPage] = useState(1);
  const [memberTotalPages, setMemberTotalPages] = useState(1);
  const [moreBusy, setMoreBusy] = useState(false);

  // دورة الجلب الموحّدة: المتجر المختار + دوري + الأعضاء في مورد واحد (يُستبدل كاملًا أو يبقى كما هو عند الفشل).
  const resource = useAsyncResource<TeamData>(
    async () => {
      const token = accessToken as string;
      const owned = await fetchMyStore(token);
      let selectedStoreId = owned && (!requestedStoreId || requestedStoreId === owned.id) ? owned.id : '';
      let selectedStoreName = selectedStoreId ? owned?.name ?? '' : '';
      let selectedRole: TeamData['myRole'] = selectedStoreId ? 'OWNER' : '';
      if (!selectedStoreId) {
        const memberships = await fetchMyActiveStoreMemberships(token);
        const membership = requestedStoreId
          ? memberships.find((entry) => entry.store.id === requestedStoreId)
          : memberships.find((entry) => entry.role === 'MANAGER') ?? memberships[0];
        if (membership) {
          selectedStoreId = membership.store.id;
          selectedStoreName = membership.store.name;
          selectedRole = membership.role;
        } else if (requestedStoreId) {
          throw new Error('لا تملك عضوية نشطة في هذا المتجر.');
        }
      }
      const membersPage = selectedStoreId
        ? await fetchStoreMembers(selectedStoreId, token, { page: 1, limit: 20 })
        : { items: [], page: 1, total: 0, totalPages: 1, limit: 20 };
      return { storeId: selectedStoreId, storeName: selectedStoreName, myRole: selectedRole, items: membersPage.items, total: membersPage.total, totalPages: membersPage.totalPages };
    },
    {
      key: `${accessToken ? 1 : 0}|${requestedStoreId ?? ''}`,
      manual: !accessToken,
      tag: 'store-team',
      mapError: (e) => (e instanceof Error && e.message ? e.message : 'تعذر تحميل فريق المتجر.'),
    },
  );
  const { data, loading, reload } = resource;
  const storeId = data?.storeId ?? '';
  const storeName = data?.storeName ?? '';
  const myRole = data?.myRole ?? '';
  useEffect(() => {
    setMoreMembers([]);
    setMemberPage(data ? 1 : 1);
    setMemberTotalPages(data?.totalPages ?? 1);
  }, [data]);
  const items = [...(data?.items ?? EMPTY_MEMBERS), ...moreMembers.filter((member) => !(data?.items ?? EMPTY_MEMBERS).some((first) => first.id === member.id))];
  const error = actionError || resource.error || '';
  const canManage = myRole === 'OWNER' || myRole === 'MANAGER';
  const load = useCallback(() => reload({ soft: true }), [reload]);
  const loadMoreMembers = async () => {
    if (!storeId || !accessToken || moreBusy || memberPage >= memberTotalPages) return;
    setMoreBusy(true);
    setActionError('');
    try {
      const next = await fetchStoreMembers(storeId, accessToken, { page: memberPage + 1, limit: 20 });
      setMoreMembers((previous) => {
        const seen = new Set(previous.map((member) => member.id));
        return [...previous, ...next.items.filter((member) => !seen.has(member.id))];
      });
      setMemberPage(next.page);
      setMemberTotalPages(next.totalPages);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'تعذر تحميل بقية أعضاء الفريق.');
    } finally {
      setMoreBusy(false);
    }
  };

  const invite = async () => {
    if (!accessToken) return pushOnce('/login');
    if (!canManage) return setActionError('لا تملك صلاحية إدارة أعضاء هذا المتجر.');
    if (!storeId) return setActionError('لا يوجد متجر مرتبط بحسابك.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return setActionError('أدخل بريدًا إلكترونيًا صحيحًا.');
    setBusy(true); setActionError('');
    try {
      await inviteStoreMember(storeId, email.trim().toLowerCase(), role, accessToken, csrfToken);
      setEmail('');
      await load();
    } catch (e) { setActionError(e instanceof Error ? e.message : 'تعذر إرسال الدعوة.'); }
    finally { setBusy(false); }
  };

  const act = async (fn: () => Promise<unknown>) => {
    if (!accessToken || !canManage) return;
    setBusy(true); setActionError('');
    try { await fn(); await load(); }
    catch (e) { setActionError(e instanceof Error ? e.message : 'تعذر تنفيذ العملية.'); }
    finally { setBusy(false); }
  };

  return <PageShell title="فريق المتجر">
    {!accessToken ? <><Notice>سجّل الدخول لعرض فريق المتجر.</Notice><PrimaryButton label="تسجيل الدخول" onPress={() => router.push('/login')} /></> : null}
    {accessToken && loading ? <Notice tone="muted">جارٍ تحميل أعضاء الفريق…</Notice> : null}
    {accessToken && !loading && !storeId && !resource.error ? <SectionCard><Notice tone="muted">لا يوجد متجر تملكه أو عضوية متجر نشطة مرتبطة بحسابك.</Notice><PrimaryButton label="المتاجر التي أعمل بها" variant="secondary" onPress={() => router.push('/my-stores')} /><PrimaryButton label="إنشاء متجر" onPress={() => router.push('/my-store')} /></SectionCard> : null}
    {accessToken && !loading && resource.error && !data ? <ErrorState title="تعذر تحميل فريق المتجر" description={resource.error} onAction={() => void reload()} /> : null}
    {accessToken && !loading && storeId ? <>
      <SectionCard>
        <Text tone="ink" strong size={17}>{storeName || 'فريق المتجر'}</Text>
        <Text tone="muted">صلاحيتك: {myRole === 'OWNER' ? 'مالك المتجر' : roleLabel(myRole)}</Text>
        {canManage ? <>
          <Text tone="ink" strong size={16}>دعوة عضو جديد</Text>
          <Field label="البريد الإلكتروني" value={email} onChangeText={setEmail} keyboardType="email-address" autoCapitalize="none" autoCorrect={false} maxLength={254} placeholder="person@example.com" />
          <Text tone="ink" strong>الصلاحية</Text>
          <View style={{ flexDirection: 'row', gap: spacing.sm }}>{roles.filter(([value]) => myRole === 'OWNER' || value !== 'MANAGER').map(([value, label]) => <Pressable key={value} accessibilityRole="radio" accessibilityState={{ selected: role === value }} onPress={() => setRole(value)} style={{ flex: 1, padding: spacing.sm, borderRadius: radius.sm, backgroundColor: role === value ? colors.brandSoft : colors.surface, borderWidth: 1, borderColor: role === value ? colors.brand : colors.border }}><Text style={{ textAlign: 'center', color: colors.ink, fontSize: fontSizes[12], fontWeight: fontWeights.bold }}>{label}</Text></Pressable>)}</View>
          <PrimaryButton label="إرسال الدعوة" onPress={() => void invite()} busy={busy} />
          <PrimaryButton label="الدعوات الواردة إليّ" variant="secondary" onPress={() => pushOnce('/store-invites')} />
        </> : <Notice tone="muted">يمكنك الاطلاع على أعضاء الفريق. تعديل الصلاحيات أو دعوة أعضاء متاح لمالك المتجر والمدير فقط.</Notice>}
      </SectionCard>
      {items.length === 0 ? <Notice tone="muted">لا يوجد أعضاء آخرون في الفريق حاليًا.</Notice> : items.map((member) => <SectionCard key={member.id}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
          {member.user?.avatarUrl ? <AppImage uri={member.user.avatarUrl} variant="list" style={{ width: 44, height: 44, borderRadius: radius.pill, backgroundColor: colors.border }} fallback={<View style={{ width: 44, height: 44, borderRadius: radius.pill, backgroundColor: colors.brandSoft, alignItems: 'center', justifyContent: 'center' }}><AppIcon name="user" size={22} color={colors.brandOnSoft} /></View>} /> : <View style={{ width: 44, height: 44, borderRadius: radius.pill, backgroundColor: colors.brandSoft, alignItems: 'center', justifyContent: 'center' }}><AppIcon name="user" size={22} color={colors.brandOnSoft} /></View>}
          <View style={{ flex: 1, gap: spacing.xs }}>
            <Text tone="ink" strong size={15}>{member.user?.name || member.user?.email || 'عضو فريق'}</Text>
            <Text tone="muted" size={12}>{member.user?.email || '—'}</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs }}><Badge label={roleLabel(member.role)} tone="brand" /><Badge label={domainLabel('storeMember', member.status, 'مزال')} tone={memberStatusTone(member.status)} /></View>{member.status === 'PENDING' && member.invitedAt ? <Text tone="muted" size={12}>دُعي {formatRelativeTime(member.invitedAt)}</Text> : member.status === 'ACTIVE' && member.acceptedAt ? <Text tone="muted" size={12}>انضم {formatRelativeTime(member.acceptedAt)}</Text> : null}
          </View>
        </View>
        {canManage && member.status !== 'REMOVED' && member.user?.id !== user?.id ? <>
          <View style={{ flexDirection: 'row', gap: spacing.sm, flexWrap: 'wrap' }}>{roles.filter(([value]) => myRole === 'OWNER' || value !== 'MANAGER').map(([value, label]) => <Pressable key={value} accessibilityRole="radio" accessibilityState={{ selected: member.role === value }} onPress={() => member.role !== value && void act(() => updateStoreMemberRole(storeId, member.id, value, accessToken, csrfToken))} style={{ padding: spacing.sm, borderRadius: radius.sm, borderWidth: 1, borderColor: member.role === value ? colors.brand : colors.border, backgroundColor: member.role === value ? colors.brandSoft : colors.surface }}><Text style={{ color: colors.ink, fontSize: fontSizes[12] }}>{label}</Text></Pressable>)}</View>
          {myRole === 'OWNER' || member.role !== 'MANAGER' ? <PrimaryButton label="إزالة من الفريق" variant="danger" onPress={() => confirmAlert('إزالة العضو', 'سيُلغى وصول هذا العضو إلى المتجر. هل تريد المتابعة؟', [{ text: 'إلغاء', style: 'cancel' }, { text: 'إزالة', style: 'destructive', onPress: () => void act(() => removeStoreMember(storeId, member.id, accessToken, csrfToken)) }]) } /> : null}
        </> : null}
      </SectionCard>)}
      {memberPage < memberTotalPages ? <PrimaryButton label={moreBusy ? 'جارٍ تحميل المزيد…' : 'تحميل المزيد من الأعضاء'} variant="secondary" busy={moreBusy} onPress={() => void loadMoreMembers()} /> : null}
      <Text tone="muted">عرض {items.length} من {data?.total ?? items.length} عضو</Text>
    </> : null}
    {(!resource.error || data) && error ? <Notice>{error}</Notice> : null}
  </PageShell>;
}
