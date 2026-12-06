import type { Metadata } from 'next';
import dynamic from 'next/dynamic';
import { Suspense } from 'react';
import { buildMetadata } from '@/lib/seo';
import { SuspenseFallback } from '@/components/shared/feedback/SuspenseFallback';
import { AuthBrand } from '@/components/auth/AuthBrand';
import { APP_NAME } from '@/lib/constants';

const RegisterForm = dynamic(
  () => import('@/components/auth/RegisterForm').then((module) => module.RegisterForm),
  { loading: () => <SuspenseFallback /> },
);

export const metadata: Metadata = buildMetadata({ title: 'إنشاء حساب', noIndex: true });

export default function RegisterPage() {
  return (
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
  );
}
