import { useAppTheme } from '@/theme/ThemeProvider';
import { AppText as Text } from '@/components/ui/AppText';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View } from 'react-native';
import { confirmAlert } from '@/lib/confirm';
import { useLocalSearchParams } from 'expo-router';
import { pushOnce } from '@/lib/navigation';
import { useAuthSession, useAuthStatus, useAuthUser } from '@/features/auth/AuthContext';
import { fetchMyStore } from '@/features/commerce/commerce.api';
import { fetchMyActiveStoreMemberships, fetchStoreMembers, inviteStoreMember, removeStoreMember, updateStoreMemberRole, type StoreMember } from '@/features/commerce/store-management.api';
import { Chip, EmptyState, ErrorState, Field, LoadingState, Notice, Badge, PageShell, PrimaryButton, SectionCard } from '@/components/ui';
import { AppIcon } from '@/components/Icons';
import { AppImage } from '@/components/AppImage';
import { spacing, radius } from '@/theme/tokens';
import { roleLabel, domainLabel } from '@/lib/status-labels';
import { formatRelativeTime } from '@/lib/date-format';
import { DOMAIN_STATUS_LABELS, STORE_MEMBER_ROLES } from '@marketplat/contracts';

const roles = STORE_MEMBER_ROLES.map((value) => [value, DOMAIN_STATUS_LABELS.storeMemberRole[value]] as const);

import { useAsyncResource } from '@/hooks/useAsyncResource';
import { storeTeamScreenState } from '@/features/commerce/store-team-screen-state';

type TeamData = { storeId: string; storeName: string; myRole: StoreMember['role'] | 'OWNER' | ''; items: StoreMember[]; total: number; totalPages: number };
const EMPTY_MEMBERS: StoreMember[] = [];
const memberStatusTone = (status: string): 'success' | 'muted' | 'accent' => (status === 'ACTIVE' ? 'success' : status === 'REMOVED' ? 'muted' : 'accent');

export default function StoreTeamScreen() {
  const { user } = useAuthUser();
  const { accessToken } = useAuthSession();
  const { isRestoring } = useAuthStatus();
  const routeParams = useLocalSearchParams<{ storeId?: string | string[] }>();
  const requestedStoreId = Array.isArray(routeParams.storeId) ? routeParams.storeId[0] : routeParams.storeId;
  const { state, key } = storeTeamScreenState(user?.id, Boolean(accessToken), isRestoring, requestedStoreId);
  if (state === 'loading') return <PageShell title="فريق المتجر"><LoadingState message="جارٍ استعادة الجلسة…" /></PageShell>;
  if (state === 'sign-in') return <PageShell title="فريق المتجر"><Notice>سجّل الدخول لعرض فريق المتجر.</Notice><PrimaryButton label="تسجيل الدخول" onPress={() => pushOnce('/login')} /></PageShell>;
  return <StoreTeam key={key} requestedStoreId={requestedStoreId} />;
}

function StoreTeam({ requestedStoreId }: { requestedStoreId?: string }) {
  const { colors } = useAppTheme();
  const { user } = useAuthUser();
  const { accessToken, csrfToken } = useAuthSession();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<StoreMember['role']>('STAFF');
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const [moreMembers, setMoreMembers] = useState<StoreMember[]>([]);
  const [memberPage, setMemberPage] = useState(1);
  const [memberTotalPages, setMemberTotalPages] = useState(1);
  const [moreBusy, setMoreBusy] = useState(false);
  // تحديثات محلية فورية بعد نجاح العملية (دور/إزالة/دعوة جديدة) كي لا نعيد جلب القائمة كاملة ونفقد الصفحات المحمّلة.
  const [patches, setPatches] = useState<Record<string, Partial<StoreMember>>>({});
  const [invited, setInvited] = useState<StoreMember[]>([]);
  const busyRef = useRef(false);
  const storeIdRef = useRef('');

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
      manual: !accessToken,
      tag: 'store-team',
      mapError: (e) => (e instanceof Error && e.message ? e.message : 'تعذر تحميل فريق المتجر.'),
    },
  );
  const { data, loading, reload } = resource;
  const storeId = data?.storeId ?? '';
  const storeName = data?.storeName ?? '';
  const myRole = data?.myRole ?? '';
  storeIdRef.current = storeId;
  // تبديل المتجر فقط يصفّر الصفحات المحمّلة؛ إعادة الجلب الناعمة بعد عملية لا تفقدها.
  useEffect(() => {
    setMoreMembers([]);
    setMemberPage(1);
    setMemberTotalPages(data?.totalPages ?? 1);
    setPatches({});
    setInvited([]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeId]);
  // بيانات الصفحة الأولى الجديدة من الخادم تحسم ما سبق أن عدّلناه محليًا؛ ما في الصفحات اللاحقة يبقى معدّلًا.
  useEffect(() => {
    if (!data) return;
    const ids = new Set(data.items.map((member) => member.id));
    setInvited([]);
    setPatches((previous) => {
      const keep = Object.entries(previous).filter(([id]) => !ids.has(id));
      return keep.length === Object.keys(previous).length ? previous : Object.fromEntries(keep);
    });
  }, [data]);
  const items = useMemo(() => {
    const base = data?.items ?? EMPTY_MEMBERS;
    const seen = new Set<string>();
    const merged: StoreMember[] = [];
    for (const member of [...invited, ...base, ...moreMembers]) {
      if (seen.has(member.id)) continue;
      seen.add(member.id);
      merged.push(patches[member.id] ? { ...member, ...patches[member.id] } : member);
    }
    return merged;
  }, [data, invited, moreMembers, patches]);
  const error = actionError || resource.error || '';
  const canManage = myRole === 'OWNER' || myRole === 'MANAGER';
  const load = useCallback(() => reload({ soft: true }), [reload]);
  const loadMoreMembers = async () => {
    if (!storeId || !accessToken || moreBusy || memberPage >= memberTotalPages) return;
    const requestedFor = storeId;
    setMoreBusy(true);
    setActionError('');
    try {
      const next = await fetchStoreMembers(storeId, accessToken, { page: memberPage + 1, limit: 20 });
      if (storeIdRef.current !== requestedFor) return;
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
    if (busyRef.current) return;
    if (!accessToken) return pushOnce('/login');
    if (!canManage) return setActionError('لا تملك صلاحية إدارة أعضاء هذا المتجر.');
    if (!storeId) return setActionError('لا يوجد متجر مرتبط بحسابك.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return setActionError('أدخل بريدًا إلكترونيًا صحيحًا.');
    busyRef.current = true; setBusy(true); setActionError('');
    try {
      const created = await inviteStoreMember(storeId, email.trim().toLowerCase(), role, accessToken, csrfToken);
      setEmail('');
      if (created?.id) setInvited((previous) => [created, ...previous.filter((member) => member.id !== created.id)]);
      void load();
    } catch (e) { setActionError(e instanceof Error ? e.message : 'تعذر إرسال الدعوة.'); }
    finally { busyRef.current = false; setBusy(false); }
  };

  // عملية واحدة في كل مرة؛ النجاح يُطبَّق محليًا فورًا ثم تحديث خلفي، وفشل التحديث يترك زر إعادة المحاولة.
  const act = async (fn: () => Promise<unknown>, memberId: string, patch: Partial<StoreMember>) => {
    if (!accessToken || !canManage || busyRef.current) return;
    busyRef.current = true; setBusy(true); setActionError('');
    try {
      await fn();
      setPatches((previous) => ({ ...previous, [memberId]: { ...previous[memberId], ...patch } }));
      void load();
    }
    catch (e) { setActionError(e instanceof Error ? e.message : 'تعذر تنفيذ العملية.'); }
    finally { busyRef.current = false; setBusy(false); }
  };

  const changeRole = (member: StoreMember, value: StoreMember['role']) => {
    if (busy || !accessToken || member.role === value) return;
    const run = () => void act(() => updateStoreMemberRole(storeId, member.id, value, accessToken, csrfToken), member.id, { role: value });
    if (value === 'MANAGER') confirmAlert('ترقية إلى مدير', 'سيحصل هذا العضو على صلاحية إدارة الفريق (دعوة الأعضاء وإزالتهم). هل تريد المتابعة؟', [{ text: 'إلغاء', style: 'cancel' }, { text: 'ترقية', onPress: run }]);
    else run();
  };

  const removeMember = (member: StoreMember) => {
    if (busy || !accessToken) return;
    const pending = member.status === 'PENDING';
    confirmAlert(
      pending ? 'إلغاء الدعوة' : 'إزالة العضو',
      pending ? 'ستُلغى الدعوة المرسلة ولن يتمكن من الانضمام بها. هل تريد المتابعة؟' : 'سيُلغى وصول هذا العضو إلى المتجر. هل تريد المتابعة؟',
      [{ text: 'تراجع', style: 'cancel' }, { text: pending ? 'إلغاء الدعوة' : 'إزالة', style: 'destructive', onPress: () => void act(() => removeStoreMember(storeId, member.id, accessToken, csrfToken), member.id, { status: 'REMOVED' }) }],
    );
  };

  return <PageShell title="فريق المتجر">
    {accessToken && loading ? <LoadingState message="جارٍ تحميل أعضاء الفريق…" /> : null}
    {accessToken && !loading && !storeId && !resource.error ? <SectionCard><Notice tone="muted">لا يوجد متجر تملكه أو عضوية متجر نشطة مرتبطة بحسابك.</Notice><PrimaryButton label="المتاجر التي أعمل بها" variant="secondary" onPress={() => pushOnce('/my-stores')} /><PrimaryButton label="إنشاء متجر" onPress={() => pushOnce('/my-store')} /></SectionCard> : null}
    {accessToken && !loading && resource.error && !data ? <ErrorState title="تعذر تحميل فريق المتجر" description={resource.error} onAction={() => void reload()} /> : null}
    {accessToken && !loading && storeId ? <>
      <SectionCard>
        <Text tone="ink" strong size={17}>{storeName || 'فريق المتجر'}</Text>
        <Text tone="muted">صلاحيتك: {myRole === 'OWNER' ? 'مالك المتجر' : roleLabel(myRole)}</Text>
        {canManage ? <>
          <Text tone="ink" strong size={16}>دعوة عضو جديد</Text>
          <Field label="البريد الإلكتروني" value={email} onChangeText={setEmail} keyboardType="email-address" autoCapitalize="none" autoCorrect={false} maxLength={254} placeholder="person@example.com" />
          <Text tone="ink" strong>الصلاحية</Text>
          <View style={{ flexDirection: 'row', gap: spacing.sm, flexWrap: 'wrap' }}>{roles.filter(([value]) => myRole === 'OWNER' || value !== 'MANAGER').map(([value, label]) => <Chip key={value} label={label} selected={role === value} onPress={busy ? undefined : () => setRole(value)} />)}</View>
          <PrimaryButton label="إرسال الدعوة" onPress={() => void invite()} busy={busy} />
          <PrimaryButton label="الدعوات الواردة إليّ" variant="secondary" disabled={busy} onPress={() => pushOnce('/store-invites')} />
        </> : <Notice tone="muted">يمكنك الاطلاع على أعضاء الفريق. تعديل الصلاحيات أو دعوة أعضاء متاح لمالك المتجر والمدير فقط.</Notice>}
      </SectionCard>
      {items.length === 0 ? <EmptyState icon="user" title="لا يوجد أعضاء آخرون حاليًا" description={canManage ? 'يمكنك دعوة عضو من النموذج أعلاه.' : undefined} /> : items.map((member) => <SectionCard key={member.id}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
          {member.user?.avatarUrl ? <AppImage uri={member.user.avatarUrl} variant="list" style={{ width: 44, height: 44, borderRadius: radius.pill, backgroundColor: colors.border }} fallback={<View style={{ width: 44, height: 44, borderRadius: radius.pill, backgroundColor: colors.brandSoft, alignItems: 'center', justifyContent: 'center' }}><AppIcon name="user" size={22} color={colors.brandOnSoft} /></View>} /> : <View style={{ width: 44, height: 44, borderRadius: radius.pill, backgroundColor: colors.brandSoft, alignItems: 'center', justifyContent: 'center' }}><AppIcon name="user" size={22} color={colors.brandOnSoft} /></View>}
          <View style={{ flex: 1, gap: spacing.xs }}>
            <Text tone="ink" strong size={15}>{member.user?.name || member.user?.email || 'عضو فريق'}</Text>
            <Text tone="muted" size={12}>{member.user?.email || '—'}</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs }}><Badge label={roleLabel(member.role)} tone="brand" /><Badge label={domainLabel('storeMember', member.status, 'حالة غير معروفة')} tone={memberStatusTone(member.status)} /></View>{member.status === 'PENDING' && member.invitedAt ? <Text tone="muted" size={12}>دُعي {formatRelativeTime(member.invitedAt)}</Text> : member.status === 'ACTIVE' && member.acceptedAt ? <Text tone="muted" size={12}>انضم {formatRelativeTime(member.acceptedAt)}</Text> : null}
          </View>
        </View>
        {canManage && member.status !== 'REMOVED' && member.user?.id !== user?.id ? <>
          <View style={{ flexDirection: 'row', gap: spacing.sm, flexWrap: 'wrap' }}>{roles.filter(([value]) => myRole === 'OWNER' || value !== 'MANAGER').map(([value, label]) => <Chip key={value} label={label} selected={member.role === value} onPress={busy ? undefined : () => changeRole(member, value)} />)}</View>
          {myRole === 'OWNER' || member.role !== 'MANAGER' ? <PrimaryButton label={member.status === 'PENDING' ? 'إلغاء الدعوة' : 'إزالة من الفريق'} variant="danger" disabled={busy} onPress={() => removeMember(member)} /> : null}
        </> : null}
      </SectionCard>)}
      {memberPage < memberTotalPages ? <PrimaryButton label={moreBusy ? 'جارٍ تحميل المزيد…' : 'تحميل المزيد من الأعضاء'} variant="secondary" busy={moreBusy} onPress={() => void loadMoreMembers()} /> : null}
      <Text tone="muted">عرض {items.length} من {Math.max(data?.total ?? 0, items.length)} عضو</Text>
    </> : null}
    {(!resource.error || data) && error ? <Notice>{error}</Notice> : null}
    {accessToken && data && resource.error && !actionError ? <PrimaryButton label="إعادة تحديث القائمة" variant="secondary" busy={resource.refreshing} onPress={() => void load()} /> : null}
  </PageShell>;
}
