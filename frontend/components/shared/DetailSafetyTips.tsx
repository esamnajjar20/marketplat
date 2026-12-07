'use client';

import { useState } from 'react';
import { ChevronDown, ShieldCheck } from 'lucide-react';
import { cn } from '@/lib/utils';

const ITEM_TIPS = [
  'قابل البائع في مكان عام وآمن.',
  'تأكد من حالة السلعة قبل الدفع.',
  'لا تحوّل أموالاً مسبقاً لشخص لا تعرفه.',
] as const;

// Services have no "item" to inspect and no seller to meet: different advice.
const SERVICE_TIPS = [
  'اتفق على السعر ونطاق العمل قبل أن يبدأ مقدّم الخدمة.',
  'لا تدفع كامل المبلغ مسبقًا؛ ادفع عند إنجاز العمل أو على دفعات.',
  'اطلب موعدًا واضحًا، وراجع تقييمات مقدّم الخدمة قبل التعامل.',
] as const;

/**
 * Shared safe-buying tips for detail pages (UI-).
 * Open by default so safety tips are visible near the contact moment.
 */
export function DetailSafetyTips({
  className,
  defaultOpen,
  variant = 'item',
}: {
  className?: string;
  /** Starts open when defaultOpen is true; defaults to open. */
  defaultOpen?: boolean;
  /** 'service' swaps in advice that fits service listings. */
  variant?: 'item' | 'service';
}) {
  const TIPS = variant === 'service' ? SERVICE_TIPS : ITEM_TIPS;
  const [open, setOpen] = useState(defaultOpen ?? true);

  return (
    <div
      className={cn(
        'overflow-hidden rounded-2xl border border-border/70 bg-muted/50',
        className,
      )}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex min-h-11 w-full items-center justify-between gap-3 rounded-xl px-3.5 py-3 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background sm:px-4"
        aria-expanded={open}
        aria-label={open ? 'طي نصائح السلامة' : 'فتح نصائح السلامة'}
      >
        <span className="flex items-center gap-2 text-sm font-semibold text-primary">
          <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden />
          نصائح للسلامة
        </span>
        <ChevronDown
          className={cn(
            'h-5 w-5 shrink-0 text-muted-foreground transition-transform duration-200',
            open && 'rotate-180',
          )}
          aria-hidden
        />
      </button>
      {open ? (
        <ul className="space-y-1.5 border-t border-border/60 px-4 py-3 text-xs leading-relaxed text-muted-foreground">
          {TIPS.map((tip) => (
            <li key={tip} className="flex gap-2">
              <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-primary/60" aria-hidden />
              <span>{tip}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
