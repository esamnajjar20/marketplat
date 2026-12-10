import type { Metadata } from 'next';
import dynamic from 'next/dynamic';
import { Suspense } from 'react';
import { buildMetadata } from '@/lib/seo';
import { SuspenseFallback } from '@/components/shared/feedback/SuspenseFallback';
import { AuthBrand } from '@/components/auth/AuthBrand';
import { APP_NAME } from '@/lib/constants';
import { CheckCircle2 } from 'lucide-react';

// REG-2COL-01 (round 2, approved): on wide screens the form column was
// alone in the auth shell. A benefits column sits beside it at lg+ —
// same three perks, no fabricated stats. Mobile keeps the single column.
const PERKS = [
  'انشر أول إعلان خلال دقائق',
  'محادثات مباشرة مع البائعين والمشترين',
  'متجر ومنتجات وخدمات من حساب واحد',
] as const;

const RegisterForm = dynamic(
  () => import('@/components/auth/RegisterForm').then((module) => module.RegisterForm),
  { loading: () => <SuspenseFallback /> },
);

export const metadata: Metadata = buildMetadata({ title: 'إنشاء حساب', noIndex: true });

export default function RegisterPage() {
  return (
    <div className="lg:flex lg:justify-center">
      <div className="lg:grid lg:w-[min(56rem,calc(100vw-2rem))] lg:shrink-0 lg:grid-cols-2 lg:items-start lg:gap-10">
        <div className="space-y-6">
          <div className="flex flex-col items-center text-center">
            <AuthBrand />
            <h1 className="text-[28px] font-extrabold tracking-tight text-[var(--color-primary-strong)] sm:text-[32px]">
              إنشاء حساب جديد
            </h1>
            <p className="mt-2 max-w-sm text-sm leading-relaxed text-[var(--color-text-muted)]">
              انضم إلى مجتمع {APP_NAME} وابدأ في البيع والشراء بكل سهولة
            </p>
          </div>
          <div className="rounded-2xl border border-[var(--color-border)] bg-card p-5 shadow-[0_1px_3px_rgba(42,36,29,0.06)] sm:p-7">
            <Suspense fallback={<SuspenseFallback />}>
              <RegisterForm />
            </Suspense>
          </div>
        </div>
        <aside className="mt-6 hidden rounded-2xl border border-[var(--color-border)] bg-card p-7 shadow-[0_1px_3px_rgba(42,36,29,0.06)] lg:mt-0 lg:block">
          <h2 className="text-lg font-extrabold text-[var(--color-primary-strong)]">
            لماذا تنضم إلى {APP_NAME}؟
          </h2>
          <ul className="mt-4 space-y-3">
            {PERKS.map((perk) => (
              <li key={perk} className="flex items-start gap-2.5 text-sm leading-relaxed">
                <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
                <span>{perk}</span>
              </li>
            ))}
          </ul>
        </aside>
      </div>
    </div>
  );
}
