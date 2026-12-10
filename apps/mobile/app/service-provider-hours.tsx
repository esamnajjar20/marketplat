import { useState } from 'react';

import { EmptyState, ErrorState, LoadingState, Notice, PageShell, PrimaryButton } from '@/components/ui';
import { useAuthActions, useAuthSession, useAuthStatus, useAuthUser } from '@/features/auth/AuthContext';
import { WeeklyHoursEditor } from '@/features/hours/WeeklyHoursEditor';
import { emptyWeeklyHours, normalizeWeeklyHours, validateWeeklyHours, type WeeklyHours } from '@/features/hours/weekly-hours';
import { fetchMyServiceProvider, updateMyServiceProviderWorkingHours } from '@/features/services/providers.api';
import { pushOnce } from '@/lib/navigation';
import { useAsyncResource } from '@/hooks/useAsyncResource';
import { serviceProviderHoursState } from '@/features/hours/service-provider-hours-state';

export default function ServiceProviderHoursScreen() {
  const { user } = useAuthUser();
  const { accessToken, csrfToken } = useAuthSession();
  const { getAccessToken } = useAuthActions();
  const { isRestoring } = useAuthStatus();
  const userId = user?.id;
  const [hours, setHours] = useState<WeeklyHours>(emptyWeeklyHours());
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const [message, setMessage] = useState('');

  // دورة الجلب الموحّدة؛ محرّر الساعات يُهيَّأ من ملف مقدم الخدمة المُحمَّل.
  const resource = useAsyncResource<{ hasProfile: boolean }>(
    async (signal) => {
      const provider = await fetchMyServiceProvider(getAccessToken() as string);
      if (!provider) return { hasProfile: false };
      if (!signal?.aborted) setHours(normalizeWeeklyHours(provider.workingHours));
      return { hasProfile: true };
    },
    {
      key: userId ?? '',
      manual: !userId || !accessToken || isRestoring,
      tag: 'service-provider-hours',
      mapError: (e) => (e instanceof Error && e.message ? e.message : 'تعذر تحميل ساعات العمل.'),
    },
  );
  const state = serviceProviderHoursState({ restoring: isRestoring, signedIn: Boolean(userId && accessToken), loading: resource.loading, profile: resource.data?.hasProfile, error: Boolean(resource.error) });

  const save = async () => {
    const token = getAccessToken();
    if (!token) return pushOnce('/login');
    if (state !== 'editor' || busy) return;
    const invalid = validateWeeklyHours(hours);
    if (invalid) { setActionError(invalid); return; }
    setBusy(true);
    setActionError('');
    setMessage('');
    try {
      await updateMyServiceProviderWorkingHours(hours, token, csrfToken);
      setMessage('تم حفظ ساعات عمل مقدم الخدمة.');
    } catch (e) {
      setActionError(e instanceof Error ? e.message : 'تعذر حفظ ساعات العمل.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <PageShell title="ساعات عمل مقدم الخدمة">
      {state === 'loading' ? (
        <LoadingState message="جارٍ تحميل ساعات العمل…" />
      ) : state === 'sign-in' ? (
        <>
          <Notice>سجّل الدخول لإدارة ساعات العمل.</Notice>
          <PrimaryButton label="تسجيل الدخول" onPress={() => pushOnce('/login')} />
        </>
      ) : state === 'error' ? (
        <ErrorState title="تعذر تحميل ساعات العمل" description={resource.error ?? undefined} onAction={() => void resource.reload()} />
      ) : state === 'no-profile' ? (
        <EmptyState icon="calendar" title="أنشئ ملف مقدم الخدمة أولًا" description="يمكنك ضبط أوقات الحجوزات بعد إنشاء الملف." actionLabel="فتح ملف مقدم الخدمة" onAction={() => pushOnce('/service-provider-profile')} />
      ) : (
        <>
          <Notice tone="muted">حدد أوقات توفر نشاطك. اترك اليوم مغلقًا إذا لم تكن تستقبل الحجوزات فيه.</Notice>
          <WeeklyHoursEditor hours={hours} onChange={setHours} />
          <PrimaryButton label="حفظ ساعات العمل" onPress={() => void save()} busy={busy} />
        </>
      )}
      {state === 'editor' && actionError ? <Notice>{actionError}</Notice> : null}
      {state === 'editor' && message ? <Notice tone="success">{message}</Notice> : null}
    </PageShell>
  );
}
