'use client';

import { useCallback, useEffect, useState } from 'react';
import { AlertCircle, History, RefreshCw } from 'lucide-react';
import { adminRouteFetch } from '@/lib/adminRouteFetch';

const API_PATH = '/api/admin/gateway/health-history';

type ServerSummary = {
  serverId: string;
  serverUrl: string;
  samples: number;
  coveragePct: number;
  uptimePct: number | null;
  p50Ms: number | null;
  p95Ms: number | null;
  errorRatePct: number | null;
  maxFailures: number;
  quarantinedSamples: number;
  lastRecordedAt: number;
  lastHealthy: boolean | null;
};

type Report = {
  ok: boolean;
  generatedAt: string;
  intervalSec: number;
  retentionSec: number;
  truncated: boolean;
  windows: { '24h': ServerSummary[]; '7d': ServerSummary[] };
};

const ERROR_LABELS: Record<string, string> = {
  FORBIDDEN: 'ليست لديك صلاحية.',
  GATEWAY_ADMIN_TOKEN_NOT_CONFIGURED_ON_FRONTEND: 'رمز إدارة البوابة غير مضبوط على خادم الواجهة.',
  GATEWAY_ADMIN_NOT_CONFIGURED: 'رمز إدارة البوابة غير مضبوط على Worker.',
  GATEWAY_HEALTH_HISTORY_NOT_CONFIGURED: 'قاعدة D1 غير مربوطة بـ Worker.',
  GATEWAY_HEALTH_HISTORY_READ_FAILED: 'تعذّرت قراءة سجل الصحة من D1.',
  GATEWAY_WORKER_UNAVAILABLE: 'تعذّر الوصول إلى Worker البوابة.',
};

type WindowKey = '24h' | '7d';

function pct(value: number | null): string {
  return typeof value === 'number' ? `${value}%` : '—';
}

function ms(value: number | null): string {
  return typeof value === 'number' ? `${value} ms` : '—';
}

function formatRecordedAt(unixSec: number): string {
  if (!unixSec) return '—';
  return new Date(unixSec * 1000).toLocaleString('ar', { dateStyle: 'short', timeStyle: 'short' });
}

function HealthBadge({ healthy }: { healthy: boolean | null }) {
  const label = healthy === null ? 'غير معروف' : healthy ? 'سليم' : 'متعذّر';
  const tone = healthy === null
    ? 'text-muted-foreground'
    : healthy
      ? 'text-success-strong dark:text-success'
      : 'text-warning-strong dark:text-warning';
  return <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${tone}`}>{label}</span>;
}

function SummaryTable({ rows }: { rows: ServerSummary[] }) {
  if (rows.length === 0) {
    return <p className="mt-3 text-sm text-muted-foreground">لا توجد عيّنات محفوظة في هذه النافذة بعد. يُسجَّل لقطة لكل خادم كل 15 دقيقة.</p>;
  }
  return (
    <div className="mt-3 overflow-x-auto">
      <table className="w-full min-w-[720px] border-collapse text-xs">
        <thead>
          <tr className="border-b text-muted-foreground">
            <th className="px-2 py-1.5 text-start font-semibold">الخادم</th>
            <th className="px-2 py-1.5 text-start font-semibold">العيّنات</th>
            <th className="px-2 py-1.5 text-start font-semibold">التغطية</th>
            <th className="px-2 py-1.5 text-start font-semibold">الجاهزية</th>
            <th className="px-2 py-1.5 text-start font-semibold">p50</th>
            <th className="px-2 py-1.5 text-start font-semibold">p95</th>
            <th className="px-2 py-1.5 text-start font-semibold">معدل الأخطاء</th>
            <th className="px-2 py-1.5 text-start font-semibold">عزل</th>
            <th className="px-2 py-1.5 text-start font-semibold">آخر حالة</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={`${row.serverId}|${row.serverUrl}`} className="border-b last:border-0">
              <td className="px-2 py-1.5">
                <div className="font-semibold">{row.serverId}</div>
                <div dir="ltr" className="text-left text-[11px] text-muted-foreground">{row.serverUrl}</div>
              </td>
              <td className="px-2 py-1.5" dir="ltr">{row.samples}</td>
              <td className="px-2 py-1.5" dir="ltr">{pct(row.coveragePct)}</td>
              <td className="px-2 py-1.5" dir="ltr">{pct(row.uptimePct)}</td>
              <td className="px-2 py-1.5" dir="ltr">{ms(row.p50Ms)}</td>
              <td className="px-2 py-1.5" dir="ltr">{ms(row.p95Ms)}</td>
              <td className="px-2 py-1.5" dir="ltr">{pct(row.errorRatePct)}</td>
              <td className="px-2 py-1.5" dir="ltr">{row.quarantinedSamples}</td>
              <td className="px-2 py-1.5">
                <div className="flex flex-col items-start gap-1">
                  <HealthBadge healthy={row.lastHealthy} />
                  <span className="text-[11px] text-muted-foreground">{formatRecordedAt(row.lastRecordedAt)}</span>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function AdminGatewayHealthHistory() {
  const [report, setReport] = useState<Report | null>(null);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [window, setWindowKey] = useState<WindowKey>('24h');

  const load = useCallback(async () => {
    setLoading(true);
    setMessage(null);
    try {
      const response = await adminRouteFetch(API_PATH);
      const payload = (await response.json().catch(() => null)) as (Report & { error?: string }) | null;
      if (!response.ok || !payload || payload.ok !== true) {
        setReport(null);
        setMessage(ERROR_LABELS[payload?.error ?? ''] ?? 'تعذّر جلب سجل الصحة.');
        return;
      }
      setReport(payload);
    } catch {
      setMessage('تعذّر الاتصال بالخادم.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const rows = report ? report.windows[window] : [];

  return (
    <section className="rounded-2xl border bg-card p-4 sm:p-5" aria-labelledby="gateway-health-history-title">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2"><History className="h-5 w-5 text-primary" /><h2 id="gateway-health-history-title" className="font-bold">سجل صحة البوابة — D1</h2></div>
        <div className="flex items-center gap-2">
          <div className="inline-flex overflow-hidden rounded-lg border text-sm font-semibold" role="group" aria-label="النافذة الزمنية">
            {(['24h', '7d'] as const).map((key) => (
              <button
                key={key}
                type="button"
                onClick={() => setWindowKey(key)}
                aria-pressed={window === key}
                className={`h-11 px-4 ${window === key ? 'bg-primary text-primary-foreground' : 'hover:bg-muted'}`}
              >
                {key === '24h' ? '24 ساعة' : '7 أيام'}
              </button>
            ))}
          </div>
          <button type="button" onClick={() => void load()} disabled={loading} className="inline-flex h-11 items-center gap-2 rounded-lg border px-4 text-sm font-semibold hover:bg-muted disabled:opacity-50">
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> تحديث
          </button>
        </div>
      </div>

      <p className="mt-2 text-xs leading-5 text-muted-foreground">
        ملخص من جدول gateway_health_history في D1: لقطة واحدة لكل خادم كل 15 دقيقة مع احتفاظ 30 يومًا.
        النسبة p50/p95 محسوبة من زمن فحوص اللقطات المحفوظة وليست توزيع زمن الطلبات الحقيقية.
      </p>

      {message && (
        <p className="mt-3 flex items-center gap-2 rounded-lg bg-warning/10 p-3 text-xs leading-5 text-warning-strong dark:text-warning" role="alert">
          <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" /> {message}
        </p>
      )}

      {report && (
        <>
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
            <span>آخر تحديث: {new Date(report.generatedAt).toLocaleString('ar', { dateStyle: 'short', timeStyle: 'short' })}</span>
            {report.truncated && <span className="text-warning-strong dark:text-warning">تجاوز السجل حد القراءة؛ الأرقام تغطي أحدث الجزء فقط.</span>}
          </div>
          <SummaryTable rows={rows} />
        </>
      )}
    </section>
  );
}
