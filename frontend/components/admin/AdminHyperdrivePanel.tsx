'use client';

import { useCallback, useEffect, useState } from 'react';
import { Activity, AlertCircle, CheckCircle2, Database, RefreshCw } from 'lucide-react';
import { adminApi, type HyperdriveProbeSettings } from '@/api/admin.api';
import { adminRouteFetch } from '@/lib/adminRouteFetch';

const API_PATH = '/api/admin/hyperdrive';

type Status = {
  configured: boolean;
  reason?: string;
  host?: string;
  workerReachable?: boolean;
  tokenAccepted?: boolean;
  hyperdriveConfigured?: boolean;
  directConfigured?: boolean;
  checkedAt?: string;
};

type Summary = {
  attempts: number;
  successes: number;
  failures: number;
  minMs: number | null;
  medianMs: number | null;
  maxMs: number | null;
  avgMs: number | null;
};
type Sample = { ok: boolean; error?: string };
type ModeResult = { samples: Sample[]; summary: Summary };
type RunResult = { ranAt: string; results: { hyperdrive?: ModeResult; direct?: ModeResult } };

const ERROR_LABELS: Record<string, string> = {
  COOLDOWN: 'انتظر بضع ثوانٍ قبل الفحص التالي.',
  CSRF_REJECTED: 'تم رفض الطلب لأسباب أمنية. أعد تحميل الصفحة.',
  Forbidden: 'ليست لديك صلاحية.',
  PROBE_NOT_CONFIGURED: 'لم تُضبط أسرار الفحص على الخادم.',
  PROBE_DISABLED: 'الفحص معطّل من الإعدادات أدناه.',
  SETTINGS_UNAVAILABLE: 'تعذّر قراءة إعدادات الفحص من الخادم.',
};

function fmt(value: number | null | undefined): string {
  return typeof value === 'number' ? `${value} ms` : '—';
}

function Badge({ ok, label }: { ok: boolean | undefined; label: string }) {
  const Icon = ok ? CheckCircle2 : AlertCircle;
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-semibold ${ok ? 'text-success-strong dark:text-success' : 'text-warning-strong dark:text-warning'}`}>
      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
      {label}
    </span>
  );
}

function ResultCard({ title, result }: { title: string; result: ModeResult | undefined }) {
  if (!result) return null;
  const errors = Array.from(new Set(result.samples.filter((s) => !s.ok).map((s) => s.error ?? 'UNKNOWN')));
  return (
    <div className="rounded-xl border p-3">
      <h3 className="text-sm font-semibold">{title}</h3>
      <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
        <dt className="text-muted-foreground">نجاح / محاولات</dt><dd dir="ltr" className="text-left">{result.summary.successes} / {result.summary.attempts}</dd>
        <dt className="text-muted-foreground">الأدنى</dt><dd dir="ltr" className="text-left">{fmt(result.summary.minMs)}</dd>
        <dt className="text-muted-foreground">الوسيط</dt><dd dir="ltr" className="text-left">{fmt(result.summary.medianMs)}</dd>
        <dt className="text-muted-foreground">المتوسط</dt><dd dir="ltr" className="text-left">{fmt(result.summary.avgMs)}</dd>
        <dt className="text-muted-foreground">الأعلى</dt><dd dir="ltr" className="text-left">{fmt(result.summary.maxMs)}</dd>
      </dl>
      {errors.length > 0 && <p className="mt-2 text-xs text-warning-strong dark:text-warning" dir="ltr">{errors.join(', ')}</p>}
    </div>
  );
}

export function AdminHyperdrivePanel() {
  const [status, setStatus] = useState<Status | null>(null);
  const [loading, setLoading] = useState(false);
  const [running, setRunning] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [run, setRun] = useState<RunResult | null>(null);
  const [samples, setSamples] = useState(3);
  const [settings, setSettings] = useState<HyperdriveProbeSettings | null>(null);
  const [saving, setSaving] = useState(false);

  const loadSettings = useCallback(async () => {
    try {
      const response = await adminApi.getHyperdriveProbeSetting();
      const data = response.data.data;
      if (data) {
        setSettings(data);
        setSamples((current) => Math.min(current, data.maxSamples));
      }
    } catch {
      setMessage('تعذّر جلب إعدادات الفحص.');
    }
  }, []);

  const saveSettings = useCallback(async (patch: Parameters<typeof adminApi.setHyperdriveProbeSetting>[0]) => {
    setSaving(true);
    setMessage(null);
    try {
      const response = await adminApi.setHyperdriveProbeSetting(patch);
      const data = response.data.data;
      if (data) {
        setSettings(data);
        setSamples((current) => Math.min(current, data.maxSamples));
      }
    } catch {
      setMessage('تعذّر حفظ الإعدادات.');
    } finally {
      setSaving(false);
    }
  }, []);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    setMessage(null);
    try {
      const response = await adminRouteFetch(API_PATH);
      const payload = (await response.json().catch(() => null)) as (Status & { error?: string }) | null;
      if (!response.ok || !payload) {
        setStatus(null);
        setMessage(ERROR_LABELS[payload?.error ?? ''] ?? 'تعذّر جلب حالة Hyperdrive.');
        return;
      }
      setStatus(payload);
    } catch {
      setMessage('تعذّر الاتصال بالخادم.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
    void loadSettings();
  }, [loadStatus, loadSettings]);

  const runProbe = useCallback(async (mode: 'hyperdrive' | 'direct' | 'compare') => {
    setRunning(true);
    setMessage(null);
    try {
      const response = await adminRouteFetch(API_PATH, { method: 'POST', body: { mode, samples } });
      const payload = (await response.json().catch(() => null)) as (RunResult & { error?: string }) | null;
      if (!response.ok || !payload) {
        setMessage(ERROR_LABELS[payload?.error ?? ''] ?? 'فشل تنفيذ الفحص.');
        return;
      }
      setRun(payload);
    } catch {
      setMessage('تعذّر الاتصال بالخادم.');
    } finally {
      setRunning(false);
    }
  }, [samples]);

  const probeEnabled = settings?.enabled === true;
  const ready = Boolean(probeEnabled && status?.configured && status.workerReachable && status.tokenAccepted);
  const sampleOptions = [1, 2, 3, 5].filter((count) => count <= (settings?.maxSamples ?? 1));

  return (
    <section className="rounded-2xl border bg-card p-4 sm:p-5" aria-labelledby="hyperdrive-panel-title">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2"><Database className="h-5 w-5 text-primary" /><h2 id="hyperdrive-panel-title" className="font-bold">Cloudflare Hyperdrive — فحص الاتصال</h2></div>
        <button type="button" onClick={() => void loadStatus()} disabled={loading || running} className="inline-flex h-11 items-center gap-2 rounded-lg border px-4 text-sm font-semibold hover:bg-muted disabled:opacity-50">
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> تحديث الحالة
        </button>
      </div>

      {status && !status.configured && (
        <p className="mt-3 rounded-lg bg-warning/10 p-3 text-xs leading-5 text-warning-strong dark:text-warning">
          غير مُفعّل: أضف السرّين HYPERDRIVE_PROBE_URL وHYPERDRIVE_PROBE_TOKEN (32 محرفًا على الأقل) إلى إعدادات خادم الواجهة.
        </p>
      )}

      {status?.configured && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Badge ok={status.workerReachable} label="Worker يعمل" />
          <Badge ok={status.tokenAccepted} label="التوكن مقبول" />
          <Badge ok={status.hyperdriveConfigured} label="Hyperdrive Binding" />
          <Badge ok={status.directConfigured} label="اتصال مباشر (للمقارنة)" />
          {status.host && <span className="text-xs text-muted-foreground" dir="ltr">{status.host}</span>}
        </div>
      )}

      {settings && (
        <fieldset className="mt-4 rounded-xl border p-3" disabled={saving}>
          <legend className="px-1 text-xs font-semibold">إعدادات الفحص (يحفظها الأدمن)</legend>
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 text-xs font-medium">
              <input
                type="checkbox"
                className="h-5 w-5"
                checked={settings.enabled}
                onChange={(event) => void saveSettings({ enabled: event.target.checked })}
              />
              تفعيل الفحص
            </label>
            <label className="flex items-center gap-2 text-xs font-medium text-muted-foreground">أقصى عدد عينات
              <select
                value={settings.maxSamples}
                onChange={(event) => void saveSettings({ maxSamples: Number(event.target.value) })}
                className="h-11 rounded-lg border bg-background px-3 text-sm text-foreground"
              >
                {[1, 2, 3, 4, 5].filter((n) => n >= settings.limits.maxSamples.min && n <= settings.limits.maxSamples.max).map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
            </label>
            <label className="flex items-center gap-2 text-xs font-medium text-muted-foreground">الفاصل بين الفحوص (ثانية)
              <select
                value={settings.cooldownSeconds}
                onChange={(event) => void saveSettings({ cooldownSeconds: Number(event.target.value) })}
                className="h-11 rounded-lg border bg-background px-3 text-sm text-foreground"
              >
                {[4, 10, 20, 30, 60].filter((n) => n >= settings.limits.cooldownSeconds.min && n <= settings.limits.cooldownSeconds.max).map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
            </label>
          </div>
          <p className="mt-2 text-xs text-muted-foreground">أسرار الفحص (الرابط والتوكن) لا تُدار من هنا؛ تبقى في أسرار Cloudflare.</p>
        </fieldset>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2 text-xs font-medium text-muted-foreground">عدد العينات
          <select value={samples} onChange={(event) => setSamples(Number(event.target.value))} className="h-11 rounded-lg border bg-background px-3 text-sm text-foreground">
            {sampleOptions.map((count) => <option key={count} value={count}>{count}</option>)}
          </select>
        </label>
        <button type="button" onClick={() => void runProbe('hyperdrive')} disabled={!ready || running} className="inline-flex h-11 items-center gap-2 rounded-lg border px-4 text-sm font-semibold hover:bg-muted disabled:opacity-50"><Activity className="h-4 w-4" /> فحص Hyperdrive</button>
        <button type="button" onClick={() => void runProbe('direct')} disabled={!ready || running || !status?.directConfigured} className="inline-flex h-11 items-center gap-2 rounded-lg border px-4 text-sm font-semibold hover:bg-muted disabled:opacity-50"><Activity className="h-4 w-4" /> فحص مباشر</button>
        <button type="button" onClick={() => void runProbe('compare')} disabled={!ready || running || !status?.directConfigured} className="inline-flex h-11 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground disabled:opacity-50">{running ? 'جارٍ الفحص…' : 'مقارنة'}</button>
      </div>

      {message && <p className="mt-3 text-xs font-semibold text-warning-strong dark:text-warning" role="status" aria-live="polite">{message}</p>}

      {run && (
        <div className="mt-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <ResultCard title="Hyperdrive" result={run.results.hyperdrive} />
            <ResultCard title="اتصال مباشر بـ Aiven" result={run.results.direct} />
          </div>
          <p className="mt-2 text-xs text-muted-foreground" dir="ltr">{run.ranAt}</p>
        </div>
      )}

      <p className="mt-4 rounded-lg bg-muted p-3 text-xs leading-5 text-muted-foreground">
        هذا الفحص للقراءة فقط (SELECT 1) ويقيس الاتصال من Cloudflare Worker. لا يحوّل أي حركة إنتاجية إلى Hyperdrive؛ خدمات Express وGo تبقى على الاتصال المباشر لأنها لا تستطيع استخدام Binding الخاص بـ Workers.
      </p>
    </section>
  );
}
