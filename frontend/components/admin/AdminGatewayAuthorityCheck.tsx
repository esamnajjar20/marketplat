'use client';

import { useRef, useState } from 'react';
import { adminRouteFetch } from '@/lib/adminRouteFetch';
import { useAuthStore } from '@/store/auth.store';

type Result = { kind: 'ok'; version: number; elapsedMs: number } | { kind: 'error'; text: string };

export function AdminGatewayAuthorityCheck() {
  const role = useAuthStore((s) => s.user?.role);
  const accessToken = useAuthStore((s) => s.accessToken);
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const busy = useRef(false);
  if (role !== 'ADMIN' && role !== 'SUPER_ADMIN') return null;

  async function check() {
    if (!accessToken || busy.current) return;
    busy.current = true;
    setPending(true);
    setResult(null);
    try {
      const response = await adminRouteFetch('/api/admin/gateway/registry/authority', {
        method: 'GET', headers: { Authorization: `Bearer ${accessToken}` },
      });
      const data = await response.json();
      if (response.ok && data?.ok === true && data.source === 'durable-object' &&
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
          <p className="mt-1 text-sm text-muted-foreground">فحص قراءة فقط لقائمة التوجيه، ضمن مهلة 450 مللي ثانية.</p>
        </div>
        <button type="button" onClick={() => void check()} disabled={pending || !accessToken}
          className="min-h-10 rounded-lg border px-4 text-sm font-medium hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50">
          {pending ? 'جارٍ الفحص…' : 'فحص التوجيه'}
        </button>
      </div>
      <div role="status" className={result ? 'mt-3 text-sm' : 'sr-only'}>
        {pending ? 'جارٍ فحص المصدر الرئيسي.' : result?.kind === 'ok' ? (
          <span>المصدر: <bdi>Durable Object</bdi> · النسخة: <bdi>{result.version}</bdi> · زمن الردّ: <bdi>{result.elapsedMs}</bdi> مللي ثانية</span>
        ) : result?.kind === 'error' ? result.text : null}
      </div>
    </section>
  );
}
