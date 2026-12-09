
import { AppText as Text } from '@/components/ui/AppText';
import { AppIcon } from '@/components/Icons';
import { AccessiblePressable as Pressable } from '@/components/AccessiblePressable';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import { pushOnce } from '@/lib/navigation';
import { useAuthActions, useAuthSession, useAuthStatus, useAuthUser } from '@/features/auth/AuthContext';

import { fetchMyProfile, updateNotificationPreferences } from '@/features/account/account.api';
import { LoadingState, Notice, PageShell, PrimaryButton, SectionCard } from '@/components/ui';
import { createSettingsStyles } from '@/features/settings/settings.styles';
import { ThemeSection } from '@/features/settings/ThemeSection';
import { NotificationPreferencesSection } from '@/features/settings/NotificationPreferencesSection';
import { AccountLinksSection } from '@/features/settings/AccountLinksSection';
import { HelpSection } from '@/features/settings/HelpSection';
import { DEFAULT_PREFS, getDeviceTimeZone, normalizeTimeInput, validTime, type Preferences } from '@/features/settings/preferences';
import { sizes, spacing } from '@/theme/tokens';
import { isAndroidPushEnabled, requestAndRegisterAndroidPush, unregisterAndroidFcmToken } from '@/features/notifications/native-push';

import { useAppTheme } from '@/theme/ThemeProvider';

export default function SettingsScreen() {
  const { colors } = useAppTheme();
  const styles = useMemo(() => createSettingsStyles(colors), [colors]);

  const { user } = useAuthUser();
  const { accessToken, csrfToken } = useAuthSession();
  const { isBusy, isRestoring } = useAuthStatus();
  const { getAccessToken, logout } = useAuthActions();
  const [prefs, setPrefs] = useState<Preferences>(DEFAULT_PREFS);
  const [loadingPreferences, setLoadingPreferences] = useState(true);
  const [preferencesLoaded, setPreferencesLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saveError, setSaveError] = useState('');
  const [saveMessage, setSaveMessage] = useState('');
  const [pushMessage, setPushMessage] = useState('');
  const [pushError, setPushError] = useState('');
  const [pushBusy, setPushBusy] = useState(false);
  const [pushEnabled, setPushEnabled] = useState(false);
  const [showNotificationSettings, setShowNotificationSettings] = useState(false);
  const deviceTimeZone = useMemo(() => getDeviceTimeZone(), []);

  const load = useCallback(async () => {
    if (isRestoring) return;
    const token = getAccessToken();
    if (!token) {
      setLoadingPreferences(false);
      setPreferencesLoaded(false);
      return;
    }
    setLoadingPreferences(true);
    setPreferencesLoaded(false);
    setError('');
    setSaveMessage('');
    try {
      const profile = await fetchMyProfile(token, user?.id);
      const saved = profile.notificationPreferences ?? {};
      const merged: Preferences = { ...DEFAULT_PREFS };
      for (const key of Object.keys(DEFAULT_PREFS) as Array<keyof Preferences>) {
        const fallback = DEFAULT_PREFS[key];
        const value = saved[key];
        if (typeof fallback === 'boolean' && typeof value === 'boolean') {
          Object.assign(merged, { [key]: value });
        } else if (typeof fallback === 'string' && typeof value === 'string') {
          Object.assign(merged, { [key]: value });
        }
      }
      // This is optional by design: do not inject a default here, because the
      // first activation should pin the device's current timezone.
      if (typeof saved.quietHoursTimeZone === 'string' && saved.quietHoursTimeZone.trim()) {
        merged.quietHoursTimeZone = saved.quietHoursTimeZone;
      }
      setPrefs(merged);
      setPreferencesLoaded(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'تعذر تحميل الإعدادات. حاول مرة أخرى قبل الحفظ.');
    } finally {
      setLoadingPreferences(false);
    }
  }, [getAccessToken, isRestoring, user?.id]);

  useEffect(() => {
    if (showNotificationSettings) void load();
  }, [load, showNotificationSettings]);

  useEffect(() => {
    if (!showNotificationSettings) return undefined;
    let active = true;
    void isAndroidPushEnabled().then((enabled) => {
      if (active) setPushEnabled(enabled);
    });
    return () => {
      active = false;
    };
  }, [showNotificationSettings, user?.id]);

  const toggle = (key: string, value: boolean) => setPrefs((p) => ({ ...p, [key]: value }));

  const save = async () => {
    if (isRestoring || !accessToken || !preferencesLoaded || loadingPreferences || busy) return;
    // أخطاء الحفظ تُعرض داخل القسم فوق زر الحفظ: زر الحفظ عميق داخل الصفحة
    // والتنبيه العام أعلى الشاشة خارج الرؤية عند الضغط.
    // Read the latest prefs and normalize the quiet-hours times (Arabic digits, missing colon) before validating and sending.
    const quietEnabled = prefs.quietHoursEnabled === true;
    const quietStart = normalizeTimeInput(String(prefs.quietHoursStart ?? ''));
    const quietEnd = normalizeTimeInput(String(prefs.quietHoursEnd ?? ''));
    if (quietEnabled && (!validTime(quietStart) || !validTime(quietEnd))) {
      setSaveError('أدخل وقتًا صحيحًا بصيغة 24 ساعة مثل 22:00.');
      return;
    }
    const payload: Preferences = {
      ...prefs,
      // الحقول مخفية عند إيقاف ساعات الهدوء؛ نرسل قيمة صالحة دائمًا كي لا يرفض
      // الخادم قيمة فارغة ورثها المستخدم من تحرير سابق ولا يراها الآن.
      quietHoursStart: validTime(quietStart) ? quietStart : DEFAULT_PREFS.quietHoursStart,
      quietHoursEnd: validTime(quietEnd) ? quietEnd : DEFAULT_PREFS.quietHoursEnd,
    };
    setBusy(true);
    setSaveError('');
    setSaveMessage('');
    try {
      const token = getAccessToken();
      if (!token) {
        pushOnce('/login');
        return;
      }
      const saved = await updateNotificationPreferences(payload, token, csrfToken, user?.id);
      setPrefs((current) => ({ ...current, ...(saved.notificationPreferences ?? {}) }));
      setSaveMessage('تم حفظ تفضيلات الإشعارات.');
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : 'تعذر حفظ الإعدادات.');
    } finally {
      setBusy(false);
    }
  };

  const enableDevicePush = async () => {
    const token = getAccessToken();
    if (!token) {
      pushOnce('/login');
      return;
    }
    if (pushBusy) return;
    setPushBusy(true);
    setPushError('');
    setPushMessage('');
    try {
      await requestAndRegisterAndroidPush(token, csrfToken);
      setPushEnabled(true);
      setPushMessage('تم تفعيل إشعارات الجهاز وربطه بحسابك.');
    } catch (e) {
      setPushError(e instanceof Error ? e.message : 'تعذر تفعيل إشعارات الجهاز.');
    } finally {
      setPushBusy(false);
    }
  };

  const disableDevicePush = async () => {
    const token = getAccessToken();
    if (!token) {
      pushOnce('/login');
      return;
    }
    if (pushBusy) return;
    setPushBusy(true);
    setPushError('');
    setPushMessage('');
    try {
      await unregisterAndroidFcmToken(token, csrfToken);
      setPushEnabled(false);
      setPushMessage('تم إيقاف إشعارات الجهاز لهذا الحساب.');
    } catch (e) {
      setPushError(e instanceof Error ? e.message : 'تعذر إيقاف إشعارات الجهاز.');
    } finally {
      setPushBusy(false);
    }
  };

  const handleLogout = async () => {
    try {
      const result = await logout();
      if (result === 'done') router.replace('/');
    } catch {
      setError('تعذر إكمال تسجيل الخروج. لم يتم تأكيد العملية.');
    }
  };

  return (
    <PageShell title="الإعدادات">
      {/* التغذية الراجعة أعلى الصفحة: كانت تظهر أسفل زر الخروج خارج الشاشة. */}
      {error ? <Notice>{error}</Notice> : null}
      <ThemeSection />
      {isRestoring ? <LoadingState message="جاري التحقق من الحساب…" /> : !accessToken ? (
        <>
          <Notice>سجّل الدخول لإدارة إعدادات الحساب.</Notice>
          <PrimaryButton label="تسجيل الدخول" onPress={() => pushOnce('/login')} />
        </>
      ) : (
        <>
          <SectionCard style={styles.cardPad}>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: showNotificationSettings }}
              onPress={() => setShowNotificationSettings((value) => !value)}
              style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: sizes.touchTargetLg, gap: spacing.md }}
            >
              <AppIcon name={showNotificationSettings ? 'back' : 'forward'} size={18} color={colors.brand} />
              <View style={{ flex: 1, gap: spacing.xs }}>
                <Text tone="ink" strong>إدارة تفضيلات الإشعارات</Text>
                <Text tone="muted" size={12}>إعدادات اختيارية؛ افتحها عند الحاجة فقط</Text>
              </View>
              <AppIcon name="notification" size={20} color={colors.brand} />
            </Pressable>
          </SectionCard>
          {showNotificationSettings ? <>
          <NotificationPreferencesSection
            prefs={prefs}
            setPrefs={setPrefs}
            toggle={toggle}
            loadingPreferences={loadingPreferences}
            preferencesLoaded={preferencesLoaded}
            busy={busy}
            pushEnabled={pushEnabled}
            pushBusy={pushBusy}
            deviceTimeZone={deviceTimeZone}
            enableDevicePush={enableDevicePush}
            disableDevicePush={disableDevicePush}
            save={save}
            saveError={saveError}
            saveMessage={saveMessage}
            pushMessage={pushMessage}
            pushError={pushError}
          />
          </> : null}

          <AccountLinksSection />

          <HelpSection />

          <PrimaryButton
            label="تسجيل الخروج"
            variant="danger"
            busy={isBusy}
            onPress={() => void handleLogout()}
          />
          <Notice tone="muted">الحساب الحالي: {user?.email ?? 'مستخدم مسجل'}</Notice>
        </>
      )}
    </PageShell>
  );
}
