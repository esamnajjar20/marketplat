'use client';

import { useEffect, useState } from 'react';
import { ShieldCheck, Terminal, ToggleLeft, ToggleRight, ChevronDown } from 'lucide-react';
import { adminApi } from '@/api/admin.api';
import { loadAdminDeveloperToolsSetting, publishAdminDeveloperToolsSetting } from '@/lib/adminDeveloperToolsSetting';
import { useAuthStore, selectUser } from '@/store/auth.store';
import { toast } from 'sonner';

import { Spinner } from '@/components/ui/spinner';
import { formatTimestamp } from '@/lib/formatters';
export function AdminDeveloperToolsControl() {
  const role = useAuthStore(selectUser)?.role;
  const [enabled, setEnabled] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);

  useEffect(() => {
    if (role !== 'ADMIN' && role !== 'SUPER_ADMIN') return;
    let active = true;
    void loadAdminDeveloperToolsSetting().then(({ value }) => {
      if (!active) return;
      setEnabled(value.enabled === true);
      setUpdatedAt(value.updatedAt ?? null);
    }).catch(() => {
      if (active) toast.error('تعذّر قراءة إعدادات أدوات المطوّر');
    }).finally(() => {
      if (active) setLoaded(true);
    });
    return () => { active = false; };
  }, [role]);

  if (role !== 'ADMIN' && role !== 'SUPER_ADMIN') return null;

  async function toggle() {
    if (saving || !loaded) return;
    const next = !enabled;
    setSaving(true);
    try {
      const response = await adminApi.setDeveloperToolsSetting(next);
      const saved = response.data.data;
      const actual = saved?.enabled === true;
      setEnabled(actual);
      const timestamp = saved?.updatedAt ?? new Date().toISOString();
      setUpdatedAt(timestamp);
      if (saved) publishAdminDeveloperToolsSetting({ ...saved, enabled: actual, updatedAt: timestamp });
      toast.success(actual ? 'تم تفعيل أدوات المطوّر لجميع حسابات الإدارة' : 'تم تعليق أدوات المطوّر');
    } catch {
      toast.error('تعذّر حفظ إعداد أدوات المطوّر');
    } finally {
      setSaving(false);
    }
  }

  // VISUAL-BATCH4-02: collapsed by default — the block used to sit at the
  // top of the dashboard and push the work queue below the fold on mobile.
  return (
    <details className="group rounded-xl border border-warning/30 bg-card shadow-sm" aria-labelledby="admin-devtools-heading">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-3 p-4 [&::-webkit-details-marker]:hidden">
        <span className="rounded-lg bg-warning/10 p-2 text-warning-strong"><Terminal className="h-5 w-5" /></span>
        <span className="min-w-0 flex-1">
          <span id="admin-devtools-heading" className="block font-semibold">أدوات المطوّر على مستوى الموقع</span>
          <span className="mt-0.5 block text-xs text-muted-foreground">
            {loaded ? (enabled ? 'مفعّلة حالياً — اضغط للإدارة' : 'معلّقة حالياً — اضغط للإدارة') : 'جارٍ التحميل…'}
          </span>
        </span>
        <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" aria-hidden />
      </summary>
      <section className="border-t border-warning/20 p-4">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div className="flex min-w-0 items-start gap-3">
          <div className="min-w-0">
            <p className="text-sm text-muted-foreground">كونسول، طلبات الشبكة، فحص DOM، التخزين، الأداء، وأخطاء JavaScript. تظهر فقط لحسابات ADMIN وSUPER_ADMIN.</p>
            <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground"><ShieldCheck className="h-3.5 w-3.5 shrink-0" /> تنفيذ السكربتات الحرة متاح في بيئة التطوير فقط؛ الإنتاج لا يضعف CSP.</p>
            {updatedAt && <p className="mt-1 text-2xs-tight text-muted-foreground">آخر تعديل: {formatTimestamp(updatedAt)}</p>}
          </div>
        </div>
        <button type="button" onClick={() => void toggle()} disabled={!loaded || saving} aria-pressed={enabled} className={`inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-50 ${enabled ? 'bg-success text-white hover:bg-success/90' : 'border bg-background hover:bg-muted'}`}>
          {saving || !loaded ? <Spinner size="sm" /> : enabled ? <ToggleRight className="h-5 w-5" /> : <ToggleLeft className="h-5 w-5" />}
          {saving ? 'جارٍ الحفظ…' : !loaded ? 'جارٍ التحميل…' : enabled ? 'مفعّلة — اضغط للتعليق' : 'معلّقة — اضغط للتفعيل'}
        </button>
      </div>
      <p className="mt-3 text-xs leading-5 text-muted-foreground">التفعيل عام ومحفوظ في قاعدة البيانات. عند التعليق يختفي الزر العائم من صفحات الموقع لدى جميع الإداريين بعد تحديث حالة الإعداد. لا يتم تسجيل أجسام الطلبات أو ترويساتها، وتُخفى مفاتيح التخزين الحساسة.</p>
      </section>
    </details>
  );
}
