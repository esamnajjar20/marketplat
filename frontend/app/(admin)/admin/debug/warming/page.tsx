'use client';

/**
 * /admin/debug/warming — read-only diagnostic view of the offline
 * warming system (routes, caches, coordination, storage).
 *
 * Not linked from any navigation. Reach it by URL:
 *   /admin/debug/warming
 *
 * Admin layout already enforces the role gate; this page does not
 * re-check auth. Pure client component — nothing here is server-safe
 * (IndexedDB, caches, navigator.connection are all browser-only).
 */

import { useEffect, useState, useCallback } from 'react';
import {
  buildWarmingReport,
  formatBytes,
  formatAge,
  type WarmingDebugReport,
  type RouteReport,
} from '@/lib/offlineWarmingDebug';
import { warmRouteShellsAtomic, warmPersonalShellsAtomic } from '@/lib/offlineRouteShells';
import { warmCoreBundle } from '@/lib/offlineCoreBundle';
import { clearSnapshot } from '@/lib/offlineWarmingState';
import { toast } from 'sonner';
import { formatClockTime } from '@/lib/formatters';

// ── small presentational bits ───────────────────────────────────

// WARMING-DEBUG-A11Y-01: local buttons here are plain <button>s (not
// the shared Button primitive) and had no keyboard focus indicator —
// add the same focus-visible ring the shared Button uses.
const focusRing =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background';

function StatusPill({ status }: { status: RouteReport['status'] }) {
  const styles: Record<RouteReport['status'], string> = {
    // TOKENS-01 [SEMANTIC]: was bg-success/10 text-success border-success/30
    complete: 'bg-success/10 text-success border-success/30',
    // TOKENS-01 [SEMANTIC]: was bg-destructive/10 text-destructive border-destructive/30
    failed: 'bg-destructive/10 text-destructive border-destructive/30',
    // TOKENS-01 [SEMANTIC]: was bg-warning/10 text-warning-strong border-warning/30
    pending: 'bg-warning/10 text-warning-strong border-warning/30',
    missing: 'bg-muted text-muted-foreground border-border',
  };
  const labels: Record<RouteReport['status'], string> = {
    complete: 'مكتمل',
    failed: 'فشل',
    pending: 'بالانتظار',
    missing: 'لم يبدأ',
  };
  return (
    <span
      className={`inline-block rounded-full border px-2 py-0.5 text-2xs font-medium ${styles[status]}`}
    >
      {labels[status]}
    </span>
  );
}

function RouteTable({
  title,
  routes,
}: {
  title: string;
  routes: RouteReport[];
}) {
  const complete = routes.filter((r) => r.status === 'complete').length;
  return (
    <div className="rounded-lg border bg-card">
      <div className="border-b px-4 py-2.5 flex items-center justify-between">
        <h3 className="text-sm font-semibold">{title}</h3>
        <span className="text-xs text-muted-foreground">
          {complete} / {routes.length} مكتمل
        </span>
      </div>
      <div className="divide-y text-xs">
        {routes.map((r) => (
          <div key={r.route} className="flex items-center gap-2 px-4 py-1.5">
            <StatusPill status={r.status} />
            <code className="flex-1 truncate font-mono" dir="ltr">
              {r.route}
            </code>
            <span className="text-2xs text-muted-foreground tabular-nums">
              {r.chunks}c
            </span>
            <span className="text-2xs text-muted-foreground tabular-nums">
              {r.attempts}×
            </span>
            <span className="text-2xs text-muted-foreground tabular-nums">
              {formatAge(r.warmedAt)}
            </span>
            {r.lastError && (
              <span
                className="text-2xs text-destructive truncate max-w-[120px]"
                title={r.lastError}
                dir="ltr"
              >
                {r.lastError}
              </span>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

// ── manual tools ────────────────────────────────────────────────

const STAGING_CACHE = 'market-warming-staging';

function ManualTools({ onDone }: { onDone: () => Promise<void> }) {
  const [busy, setBusy] = useState<string | null>(null);
  // CONFIRM-WARMING-DEBUG-01
  const [armed, setArmed] = useState(false);

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    try {
      await fn();
      toast.success(`${label}: تم`);
      await onDone();
    } catch (e) {
      toast.error(`${label}: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(null);
    }
  };

  const clearStaging = async () => {
    const c = await caches.open(STAGING_CACHE);
    const keys = await c.keys();
    for (const k of keys) await c.delete(k);
    toast.success(`staging: حُذف ${keys.length} مدخل`);
    await onDone();
  };

  const wipeSnapshot = async () => {
    // CONFIRM-WARMING-DEBUG-01: replace window.confirm with a
    // two-tap pattern (admin debug surface; a full ConfirmDialog mount
    // here is heavier than the tool warrants). First click arms, second
    // click commits within 3s.
    if (!armed) {
      setArmed(true);
      window.setTimeout(() => setArmed(false), 3000);
      toast.message('اضغط مرة أخرى للتأكيد خلال 3 ثوانٍ');
      return;
    }
    setArmed(false);
    await clearSnapshot();
    toast.success('اللقطة: حُذفت');
    await onDone();
  };

  return (
    <div className="rounded-lg border bg-card">
      <div className="border-b px-4 py-2.5">
        <h3 className="text-sm font-semibold">أدوات يدوية</h3>
      </div>
      <div className="space-y-3 p-4">
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={!!busy}
            onClick={() => run('core', () => warmCoreBundle({ force: true }))}
            className={`rounded border px-3 py-1.5 text-xs hover:bg-muted disabled:opacity-50 ${focusRing}`}
          >
            {busy === 'core' ? '…' : 'أعد تسخين الأساسيات'}
          </button>
          <button
            type="button"
            disabled={!!busy}
            onClick={() => run('routes', () => warmRouteShellsAtomic())}
            className={`rounded border px-3 py-1.5 text-xs hover:bg-muted disabled:opacity-50 ${focusRing}`}
          >
            {busy === 'routes' ? '…' : 'أعد تسخين المسارات'}
          </button>
          <button
            type="button"
            disabled={!!busy}
            onClick={() => run('personal', () => warmPersonalShellsAtomic())}
            className={`rounded border px-3 py-1.5 text-xs hover:bg-muted disabled:opacity-50 ${focusRing}`}
          >
            {busy === 'personal' ? '…' : 'أعد التسخين الشخصي'}
          </button>
        </div>
        <div className="flex flex-wrap gap-2 border-t pt-3">
          <button
            type="button"
            disabled={!!busy}
            onClick={() => run('staging', clearStaging)}
            className={`rounded border px-3 py-1.5 text-xs hover:bg-muted disabled:opacity-50 ${focusRing}`}
          >
            {busy === 'staging' ? '…' : 'امسح كاش التجهيز (staging)'}
          </button>
          <button
            type="button"
            disabled={!!busy}
            onClick={wipeSnapshot}
            className={`rounded border border-destructive/30 px-3 py-1.5 text-xs text-destructive hover:bg-destructive/10 disabled:opacity-50 ${focusRing}`}
          >
            امسح اللقطة (خطر)
          </button>
        </div>
        <div className="border-t pt-3 text-2xs text-muted-foreground">
          ملاحظة: التسخين يعمل في الخلفية — قد لا ترى الأثر فوراً. اضغط تحديث
          بعد 5-10 ثوانٍ.
        </div>
      </div>
    </div>
  );
}

// ── the page ────────────────────────────────────────────────────

export default function WarmingDebugPage() {
  const [report, setReport] = useState<WarmingDebugReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const r = await buildWarmingReport();
      setReport(r);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    // WARMING-DEBUG-VIS-01: skip the 10s poll while the tab is hidden —
    // the cadence only matters when someone is looking at the page, and
    // hidden-tab polling wastes battery/radio on a diagnostic surface.
    // Refresh once when the tab becomes visible again.
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') void refresh();
    }, 10_000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [refresh]);

  if (loading && !report) {
    return (
      <div dir="rtl" className="p-6 text-sm text-muted-foreground">
        جارٍ التحميل…
      </div>
    );
  }

  if (error) {
    return (
      <div dir="rtl" className="p-6">
        <p className="text-sm text-destructive">فشل: {error}</p>
        <button
          type="button"
          onClick={() => void refresh()}
          className={`mt-3 rounded border px-3 py-1 text-xs ${focusRing}`}
        >
          أعد المحاولة
        </button>
      </div>
    );
  }

  if (!report) return null;

  const planTierLabels: Record<string, string> = {
    none: 'معطّل',
    critical: 'حرج فقط',
    core: 'أساسي',
    full: 'كامل',
  };

  return (
    <div dir="rtl" className="space-y-4 p-4 md:p-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-semibold">تشخيص التسخين</h1>
          <p className="text-xs text-muted-foreground">
            آخر تحديث: {formatClockTime(report.generatedAt)}{' '}
            — يُحدَّث تلقائياً كل 10 ثوانٍ
          </p>
        </div>
        <button
          type="button"
          onClick={() => void refresh()}
          disabled={loading}
          className={`rounded border px-3 py-1.5 text-xs hover:bg-muted disabled:opacity-50 ${focusRing}`}
        >
          {loading ? '…' : 'تحديث'}
        </button>
      </div>

      {/* ── top summary grid ── */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <div className="rounded-lg border bg-card p-3">
          <p className="text-2xs text-muted-foreground">الشبكة</p>
          <p className="mt-1 flex items-center gap-1.5 text-sm font-medium">
            <span
              aria-hidden="true"
              className={`inline-block h-2 w-2 rounded-full ${
                report.online ? 'bg-success' : 'bg-destructive'
              }`}
            />
            {report.online ? 'متصل' : 'غير متصل'}
          </p>
        </div>
        <div className="rounded-lg border bg-card p-3">
          <p className="text-2xs text-muted-foreground">
            خطة التسخين
          </p>
          <p className="mt-1 text-sm font-medium">
            {planTierLabels[report.plan.tier] ?? report.plan.tier}
          </p>
          <p className="text-2xs text-muted-foreground" dir="ltr">
            {report.plan.reason}
          </p>
        </div>
        <div className="rounded-lg border bg-card p-3">
          <p className="text-2xs text-muted-foreground">التنسيق</p>
          <p className="mt-1 text-sm font-medium" dir="ltr">
            {report.coordination}
          </p>
        </div>
        <div className="rounded-lg border bg-card p-3">
          <p className="text-2xs text-muted-foreground">
            الروابط النشطة
          </p>
          <p className="mt-1 text-sm font-medium tabular-nums">
            {report.liveUrlsCount}
          </p>
        </div>
      </div>

      <ManualTools onDone={refresh} />

      {/* ── storage ── */}
      {report.storage && report.storage.quota > 0 && (
        <div className="rounded-lg border bg-card p-3">
          <div className="flex items-center justify-between text-xs">
            <span className="text-muted-foreground">التخزين</span>
            <span className="tabular-nums" dir="ltr">
              {formatBytes(report.storage.usage)} /{' '}
              {formatBytes(report.storage.quota)} ({report.storage.usagePct}%)
            </span>
          </div>
          <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-muted">
            <div
              className={`h-full rounded-full ${
                report.storage.usagePct > 80
                  ? 'bg-destructive'
                  : report.storage.usagePct > 50
                    ? 'bg-warning'
                    : 'bg-success'
              }`}
              style={{ width: `${Math.min(100, report.storage.usagePct)}%` }}
            />
          </div>
        </div>
      )}

      {/* ── throttle ── */}
      <div className="rounded-lg border bg-card p-3">
        <h3 className="text-sm font-semibold">تقييد المعدل (آخر تشغيل)</h3>
        <div className="mt-2 grid grid-cols-3 gap-2 text-xs">
          <div>
            <p className="text-2xs text-muted-foreground">أصداف المسارات</p>
            <p className="tabular-nums" dir="ltr">
              {formatAge(report.throttle.routeShells || null)}
            </p>
          </div>
          <div>
            <p className="text-2xs text-muted-foreground">الشخصية</p>
            <p className="tabular-nums" dir="ltr">
              {formatAge(report.throttle.personalShells || null)}
            </p>
          </div>
          <div>
            <p className="text-2xs text-muted-foreground">الحزمة الأساسية</p>
            <p className="tabular-nums" dir="ltr">
              {formatAge(report.throttle.coreBundle || null)}
            </p>
          </div>
        </div>
      </div>

      {/* ── caches ── VISUAL-BATCH4-04: long cache identifiers used to
          share one flex line with the counters and wrapped into them on
          mobile. Identifier gets its own LTR line; counters form a labeled
          group on the next line. ── */}
      <div className="rounded-lg border bg-card">
        <div className="border-b px-4 py-2.5">
          <h3 className="text-sm font-semibold">الكاشات</h3>
        </div>
        <div className="divide-y text-xs">
          {report.caches.map((c) => (
            <div key={c.name} className="px-4 py-2">
              <code className="block break-all font-mono text-2xs-tight" dir="ltr">
                {c.name}
              </code>
              <div className="mt-1 flex gap-4 tabular-nums text-muted-foreground">
                <span>المدخلات: {c.entries}</span>
                <span>الحجم: <span dir="ltr">{formatBytes(c.approxBytes)}</span></span>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* ── route tables ── */}
      <RouteTable title="مسارات عامة" routes={report.publicRoutes} />
      <RouteTable title="مسارات شخصية" routes={report.personalRoutes} />

      <p className="text-center text-2xs text-muted-foreground">
        هذه الصفحة للتشخيص: الأزرار أعلاه تُشغّل التسخين أو تمسح الـ staging
        واللقطة المحفوظة على هذا الجهاز فقط، ولا تغيّر بيانات الخادم.
      </p>
    </div>
  );
}
