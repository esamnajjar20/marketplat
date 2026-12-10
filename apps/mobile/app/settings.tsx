import { useCallback, useEffect, useMemo, useState } from 'react';
import { router } from 'expo-router';
import { pushOnce } from '@/lib/navigation';
import { useAuthActions, useAuthSession, useAuthStatus, useAuthUser } from '@/features/auth/AuthContext';

import { fetchMyProfile, updateNotificationPreferences } from '@/features/account/account.api';
import { LoadingState, Notice, PageShell, PrimaryButton } from '@/components/ui';
import { SettingsGroup, SettingsRow } from '@/features/settings/SettingsGroup';
import { SettingsAccountSummary } from '@/features/settings/SettingsAccountSummary';
import { ThemeSection } from '@/features/settings/ThemeSection';
import { NotificationPreferencesSection } from '@/features/settings/NotificationPreferencesSection';
import { AccountLinksSection } from '@/features/settings/AccountLinksSection';
import { HelpSection } from '@/features/settings/HelpSection';
import { DEFAULT_PREFS, getDeviceTimeZone, precheckPreferencesSave, type Preferences } from '@/features/settings/preferences';
import { isAndroidPushEnabled, requestAndRegisterAndroidPush, unregisterAndroidFcmToken } from '@/features/notifications/native-push';

export default function SettingsScreen() {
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
    const precheck = precheckPreferencesSave(prefs);
    if (!precheck.ok) {
      // امسح رسالة نجاح قديمة: لا يجوز أن تظهر «تم الحفظ» إلى جانب خطأ التحقق.
      setSaveError(precheck.feedback.saveError);
      setSaveMessage(precheck.feedback.saveMessage);
      return;
    }
    const payload = precheck.payload;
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
      {!isRestoring && accessToken ? <SettingsAccountSummary name={user?.name} email={user?.email} avatarUrl={user?.avatarUrl} /> : null}
      <ThemeSection />
      {isRestoring ? <LoadingState message="جاري التحقق من الحساب…" /> : !accessToken ? (
        <>
          <Notice tone="info">سجّل الدخول لإدارة إعدادات الحساب.</Notice>
          <PrimaryButton label="تسجيل الدخول" onPress={() => pushOnce('/login')} />
        </>
      ) : (
        <>
          <SettingsGroup title="الإشعارات">
            <SettingsRow
              title="تفضيلات الإشعارات"
              description="إشعارات الجهاز والتنبيهات وساعات الهدوء"
              icon="notification"
              tile="notification"
              expanded={showNotificationSettings}
              onPress={() => setShowNotificationSettings((value) => !value)}
            />
          </SettingsGroup>
          {showNotificationSettings ? (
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
          ) : null}

          <AccountLinksSection />
          <HelpSection />

          <SettingsGroup title="إجراءات الحساب">
            <SettingsRow
              title={isBusy ? 'جارٍ تسجيل الخروج…' : 'تسجيل الخروج'}
              icon="logout"
              action
              destructive
              onPress={() => void handleLogout()}
            />
            <SettingsRow
              title="حذف الحساب"
              description="إجراء نهائي لا يمكن التراجع عنه"
              icon="trash"
              destructive
              onPress={() => pushOnce('/delete-account')}
            />
          </SettingsGroup>
        </>
      )}
    </PageShell>
  );
}
