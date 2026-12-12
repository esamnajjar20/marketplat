'use client';

import { useEffect, useRef, useState } from 'react';
import { adminRouteFetch } from '@/lib/adminRouteFetch';
import { API_BASE_URL } from '@/lib/constants';
import { getCsrfToken } from '@/lib/csrf';
import { useAuthStore } from '@/store/auth.store';

type StageSample = {
  diagId: string;
  status: string;
  elapsedMs: number;
  dispatchMs: number | null;
  storageMs: number | null;
};

const milliseconds = (ms: unknown): ms is number => typeof ms === 'number' && Number.isFinite(ms) && ms >= 0;

function isStageSample(value: unknown): value is StageSample {
  if (!value || typeof value !== 'object') return false;
  const sample = value as Partial<StageSample>;
  return typeof sample.diagId === 'string' && /^[a-f0-9-]{36}$/.test(sample.diagId) &&
    ['ok', 'timeout', 'not-configured', 'empty', 'invalid', 'unavailable'].includes(sample.status ?? '') &&
    milliseconds(sample.elapsedMs) && (sample.dispatchMs === null || milliseconds(sample.dispatchMs)) &&
    (sample.storageMs === null || milliseconds(sample.storageMs));
}

type Result = { kind: 'ok'; version: number; elapsedMs: number } | { kind: 'error'; text: string }
  | { kind: 'stages'; samples: StageSample[]; publicBudgetMs: number; budgetMs: number };

export function AdminGatewayAuthorityCheck() {
  const role = useAuthStore((s) => s.user?.role);
  const accessToken = useAuthStore((s) => s.accessToken);
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const busy = useRef(false);
  const [arming, setArming] = useState(false);
  const [probeMessage, setProbeMessage] = useState('');
  const [probeUntil, setProbeUntil] = useState(0);
  const admin = role === 'ADMIN' || role === 'SUPER_ADMIN';
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    setProbeUntil(0);
    if (admin && accessToken) {
      void fetch(`${API_BASE_URL}/auth/refresh/probe/ready`, {
        method: 'GET', credentials: 'include', redirect: 'error', cache: 'no-store', signal: controller.signal,
        headers: { Authorization: `Bearer ${accessToken}` },
      }).then(response => {
        if (response.status === 204 && !controller.signal.aborted) {
          setProbeUntil(Date.now() + 30_000);
          timer = setTimeout(() => setProbeUntil(0), 30_000);
        }
      }).catch(() => {});
    }
    return () => { controller.abort(); if (timer !== undefined) clearTimeout(timer); };
  }, [admin, accessToken]);
  if (role !== 'ADMIN' && role !== 'SUPER_ADMIN') return null;

  async function armRefreshProbe() {
    const csrf = getCsrfToken();
    if (!accessToken || busy.current || Date.now() >= probeUntil) return;
    if (!csrf) { setProbeMessage('لم يتم تفعيل القياس: الجلسة غير جاهزة.'); return; }
    busy.current = true;
    setArming(true);
    setProbeMessage('');
    try {
      // No automatic refresh/retry: arm only the authenticated browser session.
      const response = await fetch(`${API_BASE_URL}/auth/refresh/probe/arm`, {
        method: 'POST', credentials: 'include', redirect: 'error', cache: 'no-store',
        headers: { Authorization: `Bearer ${accessToken}`, 'X-CSRF-Token': csrf },
      });
      if (response.status !== 204) setProbeUntil(0);
      setProbeMessage(response.status === 204 ? 'القياس جاهز لدقيقة واحدة. افتح الصفحة مرة واحدة بنفس المتصفح.' : 'لم يتم تفعيل القياس.');
    } catch {
      setProbeUntil(0);
      setProbeMessage('لم يتم تفعيل القياس.');
    } finally {
      busy.current = false;
      setArming(false);
    }
  }

  async function check(stages = false) {
    if (!accessToken || busy.current) return;
    busy.current = true;
    setPending(true);
    setResult(null);
    try {
      const path = stages ? '/api/admin/gateway/registry/authority/stages?samples=3' : '/api/admin/gateway/registry/authority';
      const response = await adminRouteFetch(path, {
        method: 'GET', headers: { Authorization: `Bearer ${accessToken}` },
      });
      const data = await response.json();
      if (stages) {
        if ((response.ok || response.status === 503) && milliseconds(data?.publicBudgetMs) && milliseconds(data?.budgetMs) &&
            data.budgetMs > data.publicBudgetMs && Array.isArray(data.samples) && data.samples.length > 0 &&
            data.samples.length <= 3 && data.samples.every(isStageSample)) {
          setResult({ kind: 'stages', samples: data.samples, budgetMs: data.budgetMs, publicBudgetMs: data.publicBudgetMs });
        } else {
          setResult({ kind: 'error', text: response.status === 403 ? 'تعذّر التحقق من جلسة الإدارة.' : 'لم تصل نتيجة الفحص الموسّع.' });
        }
      } else if (response.ok && data?.ok === true && data.source === 'durable-object' &&
          Number.isSafeInteger(data.version) && data.version > 0 &&
          Number.isFinite(data.elapsedMs) && data.elapsedMs >= 0 && data.elapsedMs <= 450) {
        setResult({ kind: 'ok', version: data.version, elapsedMs: data.elapsedMs });
      } else {
        const message = response.status === 403 ? 'تعذّر التحقق من جلسة الإدارة.'
          : data?.status === 'timeout' ? 'المصدر الرئيسي لم يردّ خلال مهلة 450 مللي ثانية.'
            : data?.status === 'empty' ? 'قائمة التوجيه غير موجودة في المصدر الرئيسي.'
              : 'لم نتمكّن من التحقق من المصدر الرئيسي.';
        setResult({ kind: 'error', text: message });
      }
    } catch {
      setResult({ kind: 'error', text: 'تعذّر الاتصال بخدمة الفحص.' });
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  return (
    <section aria-labelledby="gateway-authority-heading" className="rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="gateway-authority-heading" className="text-base font-semibold">مصدر توجيه الطلبات</h2>
          <p className="mt-1 text-sm text-muted-foreground">الفحص السريع يحاكي مهلة 450 مللي ثانية. فحص المراحل يراقب ثلاث قراءات فقط.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => void check()} disabled={pending || !accessToken}
            className="min-h-10 rounded-lg border px-4 text-sm font-medium hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50">
            فحص التوجيه
          </button>
          <button type="button" onClick={() => void check(true)} disabled={pending || !accessToken}
            className="min-h-10 rounded-lg border px-4 text-sm font-medium hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50">
            فحص مراحل التوجيه
          </button>
        </div>
      </div>
      {(probeUntil > Date.now() || probeMessage) && (
        <div className="mt-3">
          {probeUntil > Date.now() && <button type="button" onClick={() => void armRefreshProbe()} disabled={arming || pending || !accessToken}
            className="min-h-10 rounded-lg border px-4 text-sm font-medium disabled:opacity-50">
            فعّل قياس تجديد الجلسة لمرة واحدة
          </button>}
          <p role="status" className="mt-2 text-sm">{probeMessage}</p>
        </div>
      )}
      <div role="status" className={result ? 'mt-3 text-sm' : 'sr-only'}>
        {pending ? 'جارٍ فحص المصدر الرئيسي.' : result?.kind === 'ok' ? (
          <span>المصدر: <bdi>Durable Object</bdi> · النسخة: <bdi>{result.version}</bdi> · زمن الردّ: <bdi>{result.elapsedMs}</bdi> مللي ثانية</span>
        ) : result?.kind === 'stages' ? (
          <ul className="space-y-2">
            {result.samples.map((sample) => (
              <li key={sample.diagId} className="break-words">
                {sample.status === 'timeout' ? `انتهت مهلة الفحص (${result.budgetMs} مللي ثانية) دون قياسات للمراحل.`
                  : sample.status !== 'ok' ? `القراءة غير ناجحة (${sample.status}).`
                  : sample.elapsedMs > result.publicBudgetMs ? 'وصل الرد بعد مهلة المسار العام.' : 'وصل الرد ضمن مهلة المسار العام.'}
                {' '}الزمن الكلي: <bdi>{sample.elapsedMs}</bdi> مللي ثانية.
                {sample.dispatchMs !== null && <> زمن الذهاب والعودة: <bdi>{sample.dispatchMs}</bdi> مللي ثانية.</>}
                {sample.storageMs !== null && <> زمن قراءة التخزين: <bdi>{sample.storageMs}</bdi> مللي ثانية.</>}
                {' '}معرّف العينة: <bdi>{sample.diagId}</bdi>
              </li>
            ))}
          </ul>
        ) : result?.kind === 'error' ? result.text : null}
      </div>
    </section>
  );
}
