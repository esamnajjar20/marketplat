import { useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { StoreHoursIntro } from '@/components/store-hours/StoreHoursIntro';
import { spacing } from '@/theme/tokens';

import { EmptyState, ErrorState, LoadingState, Notice, PageShell, PrimaryButton, SectionCard, SectionHeader } from '@/components/ui';
import { fetchMyStore, type StoreSummary } from '@/features/commerce/commerce.api';
import { saveStoreHours } from '@/features/commerce/store-management.api';
import { useAuthActions, useAuthSession, useAuthUser } from '@/features/auth/AuthContext';
import { WeeklyHoursEditor } from '@/features/hours/WeeklyHoursEditor';
import { canonicalizeWeeklyHours, emptyWeeklyHours, normalizeWeeklyHours, validateWeeklyHours, type WeeklyHours } from '@/features/hours/weekly-hours';
import { pushOnce } from '@/lib/navigation';
import { useAsyncResource } from '@/hooks/useAsyncResource';

export default function StoreHoursScreen() {
  const { user } = useAuthUser();
  const { accessToken, csrfToken } = useAuthSession();
  const { getAccessToken } = useAuthActions();
  const userId = user?.id;
  const [hours, setHours] = useState<WeeklyHours>(emptyWeeklyHours());
  const savingRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const [message, setMessage] = useState('');

  // دورة الجلب الموحّدة؛ محرّر الساعات يُهيَّأ من المتجر المُحمَّل.
  const resource = useAsyncResource<StoreSummary | null>(
    async () => {
      const mine = await fetchMyStore(getAccessToken() as string);
      setHours(normalizeWeeklyHours(mine?.workingHours));
      return mine;
    },
    {
      key: userId ?? '',
      manual: !userId || !accessToken,
      tag: 'store-hours',
      mapError: (e) => (e instanceof Error && e.message ? e.message : 'تعذر تحميل ساعات العمل.'),
    },
  );
  const { data: store, loading, setData: setStore } = resource;
  const error = actionError || resource.error || '';

  const save = async () => {
    const token = getAccessToken();
    if (!token) return pushOnce('/login');
    if (savingRef.current) return;
    const canonical = canonicalizeWeeklyHours(hours);
    const invalid = validateWeeklyHours(canonical);
    if (invalid) { setActionError(invalid); return; }
    savingRef.current = true;
    setHours(canonical);
    setBusy(true);
    setActionError('');
    setMessage('');
    try {
      const updated = await saveStoreHours(canonical, token, csrfToken);
      setStore(updated);
      setMessage('تم حفظ ساعات العمل.');
    } catch (e) {
      setActionError(e instanceof Error ? e.message : 'تعذر حفظ ساعات العمل.');
    } finally {
      savingRef.current = false;
      setBusy(false);
    }
  };

  return (
    <PageShell title="ساعات عمل المتجر">
      {!accessToken ? (
        <EmptyState icon="time" title="ساعات عمل متجرك" description="سجّل الدخول لضبط أيام الدوام وأوقاته."
          actionLabel="تسجيل الدخول" onAction={() => pushOnce('/login')} />
      ) : loading ? (
        <LoadingState message="جارٍ تحميل ساعات العمل…" />
      ) : resource.error && !store ? (
        <ErrorState title="تعذر تحميل ساعات العمل" description={resource.error} onAction={() => void resource.reload()} />
      ) : !store ? (
        <EmptyState icon="store" title="لا يوجد متجر باسمك بعد" description="أنشئ متجرًا أولًا لتتمكن من ضبط ساعات عمله."
          actionLabel="إنشاء متجر" onAction={() => pushOnce('/my-store')} />
      ) : (
        <>
          <StoreHoursIntro storeName={store.name} />
          <View style={styles.schedule}>
            <SectionHeader title="أيام العمل" subtitle="اختر الأيام المفتوحة واكتب أوقات الفتح والإغلاق بنظام ٢٤ ساعة." />
            <WeeklyHoursEditor hours={hours} onChange={setHours} />
          </View>
          <SectionCard>
            <SectionHeader title="حفظ التغييرات" subtitle="يمكن أن يمتد وقت الإغلاق إلى اليوم التالي." />
            {error ? <Notice>{error}</Notice> : null}
            {message ? <Notice tone="success">{message}</Notice> : null}
            <PrimaryButton label="حفظ ساعات العمل" onPress={() => void save()} busy={busy} />
          </SectionCard>
        </>
      )}
    </PageShell>
  );
}

const styles = StyleSheet.create({ schedule: { gap: spacing.md } });
