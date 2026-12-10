import { useAppTheme } from '@/theme/ThemeProvider';
import { formatDate } from '@/lib/formatters';
import { formatRelativeTime } from '@/lib/date-format';
import { AppText as Text } from '@/components/ui/AppText';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { memo, useRef, useState } from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import { confirmAlert } from '@/lib/confirm';

import { pushOnce } from '@/lib/navigation';
import { ApiError } from '@/api/client';
import { useAuthActions, useAuthSession, useAuthStatus, useAuthUser } from '@/features/auth/AuthContext';
import { getRegisteredAndroidFcmToken, restoreAndroidPushRegistration, unregisterAndroidFcmToken } from '@/features/notifications/native-push';
import { fetchActiveSessions, revokeActiveSession, logoutAllSessions, type ActiveSession } from '@/features/auth/sessions.api';
import { Badge, EmptyState, LoadingState, Notice, PrimaryButton, SectionCard } from '@/components/ui';
import { PageList } from '@/components/ui/PageList';
import { fontSizes, spacing, typography } from '@/theme/tokens';
import { showToast } from '@/lib/toast';
import { useAsyncResource } from '@/hooks/useAsyncResource';
import { BrandRefreshControl } from '@/components/ui/BrandRefreshControl';
import { sessionListKey } from '@/features/auth/session-list-key';

const EMPTY_SESSIONS: ActiveSession[] = [];

function dateLabel(value: string): string {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? formatDate(date) : 'غير متوفر';
}
const SessionRow = memo(function SessionRow({ session, busyId, onRevoke }: { session: ActiveSession; busyId: string; onRevoke: (session: ActiveSession) => void }) {
  const { colors } = useAppTheme();
  return <SectionCard>
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: spacing.md }}>
      <View style={{ flex: 1, gap: spacing.sm }}>
        <Text tone="ink" strong size={15}>{session.isCurrent ? 'هذا الجهاز · الجلسة الحالية' : 'جلسة نشطة أخرى'}</Text>
        <Text style={{ textAlign: 'right', color: colors.muted, fontSize: fontSizes[12], lineHeight: 19 }}>{session.userAgent || 'جهاز غير معروف'}</Text>
        <Text tone="muted" size={12}>عنوان IP: {session.ip || 'غير متوفر'}</Text>
        <Text tone="muted" size={12}>تسجيل الدخول: {dateLabel(session.createdAt)}</Text>
        <Text tone="muted" size={12}>آخر نشاط: {formatRelativeTime(session.lastSeen)} · {dateLabel(session.lastSeen)}</Text>
      </View>
      <Badge label={session.isCurrent ? 'حالي' : 'نشط'} tone={session.isCurrent ? 'success' : 'brand'} />
    </View>
    {!session.isCurrent ? <PrimaryButton label={busyId === session.sessionId ? 'جارٍ الإنهاء…' : 'إنهاء هذه الجلسة'} variant="danger" busy={busyId === session.sessionId} disabled={!!busyId} onPress={() => onRevoke(session)} /> : null}
  </SectionCard>;
});

const sessionKey = (session: ActiveSession) => session.sessionId;

export default function SessionsScreen() {
  const { colors } = useAppTheme();

  const { accessToken, csrfToken } = useAuthSession();
  const { user } = useAuthUser();
  const { isRestoring } = useAuthStatus();
  const canLoad = Boolean(accessToken && user?.id && !isRestoring);
  const { forceLocalSignOut } = useAuthActions();
  const [busyId, setBusyId] = useState('');
  const busyRef = useRef(false);
  const resource = useAsyncResource<ActiveSession[]>(
    () => fetchActiveSessions(accessToken as string),
    {
      key: sessionListKey(user?.id),
      manual: !canLoad,
      tag: 'sessions',
      mapError: (e) => (e instanceof Error && e.message ? e.message : 'تعذر تحميل الجلسات.'),
    },
  );
  const { loading, setData: setSessionsData } = resource;
  const sessions = canLoad ? resource.data ?? EMPTY_SESSIONS : EMPTY_SESSIONS;
  const error = isRestoring ? '' : !canLoad ? 'سجّل الدخول لإدارة الجلسات.' : resource.error ?? '';
  const initialLoading = isRestoring || (canLoad && (loading || (!resource.data && !error)));
  const load = resource.reload;
  const revoke = (session: ActiveSession) => {
    if (session.isCurrent) { showToast('الجلسة الحالية', 'لا يمكن إنهاء الجلسة الحالية من هذه الشاشة. استخدم تسجيل الخروج.', 'error'); return; }
    confirmAlert('إنهاء الجلسة', 'سيتم إلغاء صلاحية هذا الجهاز في التجديد التالي للجلسة.', [
      { text: 'إلغاء', style: 'cancel' },
      { text: 'إنهاء الجلسة', style: 'destructive', onPress: () => {
        if (!accessToken || busyRef.current) return;
        busyRef.current = true;
        setBusyId(session.sessionId);
        const drop = () => setSessionsData((items) => (items ? items.filter((item) => item.sessionId !== session.sessionId) : items));
        void revokeActiveSession(session.sessionId, accessToken, csrfToken)
          .then(drop)
          .catch((e) => {
            // 404: الجلسة انتهت أصلا (من جهاز آخر أو بانتهاء الصلاحية)؛ احذف الصف بدل تركه قديما.
            if (e instanceof ApiError && e.status === 404) { drop(); showToast('الجلسة منتهية', 'هذه الجلسة منتهية بالفعل.', 'info'); return; }
            showToast('تعذر إنهاء الجلسة', e instanceof Error ? e.message : 'حاول مرة أخرى.', 'error');
          })
          .finally(() => { busyRef.current = false; setBusyId(''); });
      } },
    ]);
  };
  const logoutEverywhere = () => {
    if (!accessToken || busyRef.current) return;
    confirmAlert('تسجيل الخروج من جميع الأجهزة', 'سيتم إنهاء جميع جلسات هذا الحساب، بما فيها الجلسة الحالية. ستحتاج إلى تسجيل الدخول من جديد.', [
      { text: 'إلغاء', style: 'cancel' },
      { text: 'تسجيل الخروج من الكل', style: 'destructive', onPress: () => {
        if (busyRef.current) return;
        busyRef.current = true;
        setBusyId('all');
        void (async () => {
          // Best-effort cleanup for this device. Session revocation must not be
          // blocked by a stale/unreadable local FCM registration.
          let pushUnregisterFailed = false;
          let previousFcmToken: string | null = null;
          try {
            previousFcmToken = await getRegisteredAndroidFcmToken();
          } catch {
            previousFcmToken = null;
          }
          try {
            await unregisterAndroidFcmToken(accessToken, csrfToken);
          } catch {
            pushUnregisterFailed = true;
          }

          // The server call is authoritative: after it succeeds, always clear
          // local credentials and leave this screen, even if local storage warns.
          try {
            await logoutAllSessions(accessToken, csrfToken);
          } catch (serverError) {
            // The server refused: this session is still valid, so give this device its push registration back.
            if (!pushUnregisterFailed && previousFcmToken) {
              await restoreAndroidPushRegistration(accessToken, csrfToken, previousFcmToken).catch(() => undefined);
            }
            throw serverError;
          }
          let localSessionRemoved = false;
          try {
            const result = await forceLocalSignOut();
            localSessionRemoved = result.sessionRemoved;
          } catch {
            // AuthContext clears in-memory credentials before secure-store cleanup.
          }
          router.replace('/login');
          const detail = !localSessionRemoved
            ? 'انتهت الجلسات على الخادم، لكن التخزين الآمن لم يؤكد حذف الجلسة المحلية. تحقق من حالة الدخول قبل مشاركة الجهاز.'
            : pushUnregisterFailed
              ? 'انتهت الجلسات، لكن تعذر إلغاء تسجيل إشعارات هذا الجهاز. قد يبقى مسجلًا لاستقبال الإشعارات حتى إزالته من إدارة الأجهزة بعد تسجيل الدخول.'
              : 'انتهت الجلسات المسجلة. سجّل الدخول مجددًا عند الحاجة.';
          showToast(
            'تم تسجيل الخروج من جميع الأجهزة',
            detail,
            localSessionRemoved && !pushUnregisterFailed ? 'success' : 'warning',
          );
        })()
          .catch((cause) => showToast('تعذر تسجيل الخروج من جميع الأجهزة', cause instanceof Error ? cause.message : 'حاول مرة أخرى.', 'error'))
          .finally(() => { busyRef.current = false; setBusyId(''); });
      } },
    ]);
  };

  const renderItem = ({ item }: { item: ActiveSession }) => <SessionRow session={item} busyId={busyId} onRevoke={revoke} />;
  const header = <>
    <Notice tone="muted">تعرض هذه القائمة الجلسات النشطة التي سجّلها الخادم. عنوان IP معروض بصيغته المحجوبة من الخادم.</Notice>
    {canLoad ? <PrimaryButton label={busyId === 'all' ? 'جارٍ إنهاء جميع الجلسات…' : 'تسجيل الخروج من جميع الأجهزة'} variant="danger" busy={busyId === 'all'} disabled={!!busyId} onPress={logoutEverywhere} /> : null}
    {initialLoading ? <LoadingState message="جارٍ تحميل الجلسات…" /> : null}
    {error ? <SectionCard><Notice>{error}</Notice>{canLoad
      ? <PrimaryButton label="إعادة المحاولة" onPress={() => void load()} />
      : <PrimaryButton label="تسجيل الدخول" onPress={() => pushOnce('/login')} />}</SectionCard> : null}
    {!initialLoading && !error && sessions.length === 0 ? <EmptyState icon="shield" title="لا توجد جلسات نشطة مسجّلة" /> : null}
  </>;
  const footer = <PrimaryButton label="العودة للإعدادات" variant="secondary" onPress={() => pushOnce('/settings')} />;
  return <PageList
    refreshControl={canLoad ? <BrandRefreshControl refreshing={resource.refreshing} onRefresh={() => void resource.reload({ soft: true })} /> : undefined}
    title="الأجهزة والجلسات"
    right={canLoad ? <Pressable accessibilityRole="button" onPress={() => void load()} style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}><Text style={{ color: colors.brand, ...typography.captionStrong }}>تحديث</Text></Pressable> : undefined}
    data={sessions}
    keyExtractor={sessionKey}
    renderItem={renderItem}
    extraData={busyId}
    header={header}
    footer={footer}
  />;
}
