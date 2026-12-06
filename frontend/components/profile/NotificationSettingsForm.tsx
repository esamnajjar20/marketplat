'use client';

/**
 * شاشة إعدادات إشعارات موحّدة —
 * 1) إذن الجهاز (Web Push / FCM)
 * 2) ماذا يصلك (تفضيلات المحتوى)
 * 3) متى يصلك (ساعات الهدوء)
 *
 * يُعرض من تبويب الإعدادات → الإشعارات كمصدر وحيد للتجربة.
 */

import { useState, useEffect, useRef } from 'react';
import { Smartphone, ListChecks, Moon, type LucideIcon } from 'lucide-react';
import { useMe } from '@/hooks/queries/useAuth';
import { useUpdateNotificationPreferences } from '@/hooks/mutations/useUpdateProfile';
import { LoadingSpinner } from '@/components/shared/feedback/LoadingSpinner';
import { Button } from '@/components/shared/ui/Button';
import { PushNotificationToggle } from '@/components/pwa/PushNotificationToggle';
import { NotificationDevicesList } from '@/components/pwa/NotificationDevicesList';
import type { NotificationPreferences, NotificationContentPreferenceKey } from '@marketplat/contracts/notifications';
import { NOTIFICATION_PREFERENCE_DEFAULTS, NOTIFICATION_PREFERENCE_GROUPS } from '@marketplat/contracts/notifications';
import { cn } from '@/lib/utils';

import { Spinner } from '@/components/ui/spinner';
type PrefKey = keyof NotificationPreferences;
type BooleanPrefKey = NotificationContentPreferenceKey;
interface PreferenceGroup {
  readonly title: string;
  readonly description: string;
  readonly items: readonly { readonly key: BooleanPrefKey; readonly label: string; readonly desc: string }[];
}
const GROUPS: readonly PreferenceGroup[] = NOTIFICATION_PREFERENCE_GROUPS;
const DEFAULT_PREFS: NotificationPreferences = { ...NOTIFICATION_PREFERENCE_DEFAULTS };
const DEFAULT_QUIET_TIME_ZONE = 'Asia/Gaza';

/** IANA time zone reported by the browser, or null when unavailable. */
function getDeviceTimeZone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
}

function SectionHeading({
  icon: Icon,
  title,
  subtitle,
}: {
  icon: LucideIcon;
  title: string;
  subtitle?: string;
}) {
  return (
    <div className="flex items-start gap-3">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
        <Icon className="h-5 w-5" aria-hidden="true" />
      </span>
      <div className="min-w-0">
        <h2 className="text-base font-extrabold text-foreground">{title}</h2>
        {subtitle ? <p className="mt-0.5 text-xs text-muted-foreground">{subtitle}</p> : null}
      </div>
    </div>
  );
}

/** Shared preference row toggle matching design (green pill switch). */
function PrefSwitch({
  on,
  busy,
  label,
  onToggle,
}: {
  on: boolean;
  busy?: boolean;
  label: string;
  onToggle: () => void;
}) {
  return (
    <div className="flex shrink-0 items-center gap-2">
      {busy ? <Spinner size="sm" className="text-muted-foreground" /> : null}
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-label={label}
        disabled={busy}
        onClick={onToggle}
        className={cn(
          'relative inline-flex h-7 w-12 rounded-full transition-colors disabled:opacity-50',
          on ? 'bg-primary' : 'bg-input',
        )}
      >
        <span
          className={cn(
            'absolute top-0.5 h-6 w-6 rounded-full bg-background shadow transition-transform',
            on ? 'start-[1.375rem]' : 'start-0.5',
          )}
        />
      </button>
    </div>
  );
}

export function NotificationSettingsForm() {
  const { data: me, isLoading } = useMe();
  // NOTIF-PREFS-UX-01: one inline status instead of a toast per switch.
  const updatePrefs = useUpdateNotificationPreferences({ silent: true });
  const isSaving = (updatePrefs.pendingCount ?? 0) > 0;
  const justSaved = Boolean(updatePrefs.justSaved) && !isSaving;
  const deviceTimeZone = getDeviceTimeZone();
  const [prefs, setPrefs] = useState<NotificationPreferences>(DEFAULT_PREFS);
  const [pendingKeys, setPendingKeys] = useState<Set<PrefKey>>(() => new Set());
  const pendingKeysRef = useRef<Set<PrefKey>>(new Set());
  const [bulkPending, setBulkPending] = useState(false);
  const bulkPendingRef = useRef(false);
  const [saveError, setSaveError] = useState(false);
  const quietTimeZone = prefs.quietHoursTimeZone ?? DEFAULT_QUIET_TIME_ZONE;

  useEffect(() => {
    if (me?.notificationPreferences) {
      setPrefs({ ...DEFAULT_PREFS, ...me.notificationPreferences });
    }
  }, [me?.notificationPreferences]);

  async function savePatch(patch: Partial<NotificationPreferences>) {
    const keys = Object.keys(patch) as PrefKey[];
    if (bulkPendingRef.current || keys.some((key) => pendingKeysRef.current.has(key))) return;
    const previous = { ...prefs };
    setSaveError(false);
    const nextPending = new Set(pendingKeysRef.current);
    keys.forEach((key) => nextPending.add(key));
    pendingKeysRef.current = nextPending;
    setPendingKeys(nextPending);
    setPrefs((current) => ({ ...current, ...patch }));
    try {
      await updatePrefs.mutateAsync(patch);
    } catch {
      setSaveError(true);
      // Never roll back a newer local value if a request completes late.
      setPrefs((current) => {
        const rollback: Partial<NotificationPreferences> = {};
        for (const key of keys) {
          if (Object.is(current[key], patch[key])) rollback[key] = previous[key] as never;
        }
        return { ...current, ...rollback };
      });
    } finally {
      const remaining = new Set(pendingKeysRef.current);
      keys.forEach((key) => remaining.delete(key));
      pendingKeysRef.current = remaining;
      setPendingKeys(remaining);
    }
  }

  function toggle(key: PrefKey) {
    void savePatch({ [key]: !prefs[key] });
  }

  async function setAll(value: boolean) {
    if (bulkPendingRef.current || pendingKeysRef.current.size > 0) return;
    const patch: Partial<Record<BooleanPrefKey, boolean>> = {};
    for (const g of GROUPS) {
      for (const item of g.items) {
        if (prefs[item.key] !== value) patch[item.key] = value;
      }
    }
    if (Object.keys(patch).length === 0) return;
    setSaveError(false);
    bulkPendingRef.current = true;
    setBulkPending(true);
    const prev = { ...prefs };
    setPrefs((p) => ({ ...p, ...patch }));
    try {
      await updatePrefs.mutateAsync(patch);
    } catch {
      setSaveError(true);
      setPrefs((current) => ({ ...current, ...Object.fromEntries(
        Object.keys(patch).filter((key) => Object.is(current[key as PrefKey], patch[key as BooleanPrefKey]))
          .map((key) => [key, prev[key as PrefKey]]),
      ) }));
    } finally {
      bulkPendingRef.current = false;
      setBulkPending(false);
    }
  }

  if (isLoading) {
    return (
      <div className="flex justify-center py-8">
        <LoadingSpinner />
      </div>
    );
  }

  const enabledCount = GROUPS.flatMap((g) => g.items).filter((i) => prefs[i.key]).length;
  const totalCount = GROUPS.flatMap((g) => g.items).length;

  return (
    <div className="mx-auto max-w-lg space-y-3">
      {saveError ? (
        <p className="rounded-xl border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive" role="alert">
          تعذّر حفظ أحد التغييرات. أُعيدت قيمته السابقة؛ تحقق من الاتصال ثم أعد المحاولة.
        </p>
      ) : null}
      {/* ─── 1 · الجهاز ─── */}
      <section
        className="space-y-3 rounded-2xl border border-border/70 bg-card p-4 shadow-xs sm:p-5"
        aria-labelledby="notif-device-heading"
      >
        <div id="notif-device-heading">
          <SectionHeading
            icon={Smartphone}
            title="هذا الجهاز"
            subtitle="إشعارات الدفع على هذا الجهاز"
          />
        </div>
        <PushNotificationToggle />
        <NotificationDevicesList />
      </section>

      {/* ─── 2 · المحتوى ─── */}
      <section className="space-y-3" aria-labelledby="notif-content-heading">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-border/70 bg-card px-4 py-3 shadow-xs">
          <div id="notif-content-heading" className="min-w-0">
            <p className="text-sm font-bold text-foreground">تفضيلات المحتوى</p>
            <p className="text-xs text-muted-foreground">
              {enabledCount}/{totalCount} مفعّل
              {isSaving ? ' · جارٍ الحفظ…' : justSaved ? ' · تم الحفظ ✓' : ''}
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-9 rounded-xl text-xs font-bold"
              disabled={bulkPending || isSaving}
              onClick={() => setAll(true)}
            >
              تفعيل الكل
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-9 rounded-xl text-xs font-bold"
              disabled={bulkPending || isSaving}
              onClick={() => setAll(false)}
            >
              إيقاف الكل
            </Button>
          </div>
        </div>

        <div className="space-y-3">
          {GROUPS.map((group) => (
            <div
              key={group.title}
              className="overflow-hidden rounded-2xl border border-border/70 bg-card shadow-xs"
            >
              <div className="flex items-start justify-between gap-3 border-b border-border/50 px-4 py-3">
                <div className="min-w-0 text-end sm:text-start">
                  <h3 className="text-sm font-bold text-foreground">{group.title}</h3>
                  <p className="text-xs text-muted-foreground">{group.description}</p>
                </div>
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary-soft text-primary">
                  <ListChecks className="h-4 w-4" aria-hidden />
                </div>
              </div>
              <div className="divide-y divide-border/60">
                {group.items.map(({ key, label, desc }) => {
                  const on = Boolean(prefs[key]);
                  const busy = pendingKeys.has(key) || bulkPending;
                  return (
                    <div
                      key={key}
                      className="flex items-center justify-between gap-3 px-4 py-3.5"
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-bold text-foreground">{label}</p>
                        <p className="text-xs leading-relaxed text-muted-foreground">{desc}</p>
                      </div>
                      <PrefSwitch
                        on={on}
                        busy={busy}
                        label={label}
                        onToggle={() => toggle(key)}
                      />
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* ─── 3 · التوقيت ─── */}
      <section className="space-y-3" aria-labelledby="notif-timing-heading">
        <div
          id="notif-timing-heading"
          className="rounded-2xl border border-border/70 bg-card p-4 shadow-xs sm:p-5"
        >
          <SectionHeading
            icon={Moon}
            title="متى يصلك؟"
            subtitle="ساعات الهدوء وتفضيلات التوقيت — الإشعارات داخل التطبيق تُحفظ وتظهر عند فتح المنصة."
          />
        </div>

        <div className="overflow-hidden rounded-2xl border border-border/70 bg-card shadow-xs">
          <div className="flex items-center justify-between gap-3 px-4 py-3.5">
            <div className="min-w-0">
              <p id="email-fallback-label" className="text-sm font-bold">
                تنبيه بالبريد عند عدم القراءة
              </p>
              <p className="text-xs leading-relaxed text-muted-foreground">
                إن بقيت رسائلك أو طلباتك أو عروضك غير مقروءة نصف ساعة تقريباً، نرسل لك بريداً واحداً ملخّصاً (بحد أقصى مرة كل ساعة)
              </p>
            </div>
            <PrefSwitch
              on={Boolean(prefs.emailFallback)}
              busy={pendingKeys.has('emailFallback') || bulkPending}
              label="تنبيه بالبريد عند عدم القراءة"
              onToggle={() => toggle('emailFallback')}
            />
          </div>
        </div>

        <div className="overflow-hidden rounded-2xl border border-border/70 bg-card shadow-xs divide-y divide-border/60">
          <div className="flex items-center justify-between gap-3 px-4 py-3.5">
            <div className="min-w-0">
              <p className="text-sm font-bold">ساعات الهدوء</p>
              <p className="text-xs leading-relaxed text-muted-foreground">
                لا تصلك إشعارات الجهاز بين الوقتين أدناه (ما عدا العاجل إن سمحت)
              </p>
            </div>
            <PrefSwitch
              on={Boolean(prefs.quietHoursEnabled)}
              busy={pendingKeys.has('quietHoursEnabled') || bulkPending}
              label="ساعات الهدوء"
              onToggle={() => {
                const next = !prefs.quietHoursEnabled;
                // First enable: pin the window to this device's zone so "22:00"
                // means the user's 22:00, not the server's.
                const pinZone = next && !prefs.quietHoursTimeZone && deviceTimeZone;
                const patch: Partial<NotificationPreferences> = pinZone
                  ? { quietHoursEnabled: next, quietHoursTimeZone: deviceTimeZone }
                  : { quietHoursEnabled: next };
                void savePatch(patch);
              }}
            />
          </div>

          {prefs.quietHoursEnabled && (
            <>
              <div className="flex flex-wrap items-center gap-3 px-4 py-3.5">
                <label className="flex flex-col gap-1 text-xs">
                  <span className="text-muted-foreground">من</span>
                  <input
                    type="time"
                    value={prefs.quietHoursStart ?? '22:00'}
                    disabled={pendingKeys.has('quietHoursStart') || bulkPending}
                    onChange={(e) => {
                      const quietHoursStart = e.target.value || '22:00';
                      void savePatch({ quietHoursStart });
                    }}
                    className="h-10 rounded-xl border bg-background px-3 py-2 text-sm"
                  />
                </label>
                <label className="flex flex-col gap-1 text-xs">
                  <span className="text-muted-foreground">إلى</span>
                  <input
                    type="time"
                    value={prefs.quietHoursEnd ?? '08:00'}
                    disabled={pendingKeys.has('quietHoursEnd') || bulkPending}
                    onChange={(e) => {
                      const quietHoursEnd = e.target.value || '08:00';
                      void savePatch({ quietHoursEnd });
                    }}
                    className="h-10 rounded-xl border bg-background px-3 py-2 text-sm"
                  />
                </label>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs text-muted-foreground">
                <span>
                  التوقيت المعتمد: <bdi className="font-medium text-foreground/80">{quietTimeZone}</bdi>
                </span>
                {deviceTimeZone && deviceTimeZone !== quietTimeZone && (
                  <button
                    type="button"
                    className="font-medium text-primary underline-offset-2 hover:underline"
                    onClick={() => {
                      void savePatch({ quietHoursTimeZone: deviceTimeZone });
                    }}
                    disabled={pendingKeys.has('quietHoursTimeZone') || bulkPending}
                  >
                    استخدم توقيت جهازي ({deviceTimeZone})
                  </button>
                )}
              </div>
              <div className="flex items-center justify-between gap-3 px-4 py-3.5">
                <div className="min-w-0">
                  <p className="text-sm font-bold">السماح بالعاجل أثناء الهدوء</p>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    رسائل جديدة (وأحداث عاجلة مشابهة) تصل حتى في ساعات الهدوء
                  </p>
                </div>
                <PrefSwitch
                  on={prefs.quietHoursAllowUrgent !== false}
                  busy={pendingKeys.has('quietHoursAllowUrgent') || bulkPending}
                  label="السماح بالعاجل أثناء الهدوء"
                  onToggle={() => {
                    const next = prefs.quietHoursAllowUrgent === false;
                    void savePatch({ quietHoursAllowUrgent: next });
                  }}
                />
              </div>
            </>
          )}
        </div>
      </section>
    </div>
  );
}
