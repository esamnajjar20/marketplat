import type { Metadata } from 'next';
import dynamic from 'next/dynamic';
import { Suspense } from 'react';
import { buildMetadata } from '@/lib/seo';
import { SuspenseFallback } from '@/components/shared/feedback/SuspenseFallback';
import { AuthBrand } from '@/components/auth/AuthBrand';
import { APP_NAME } from '@/lib/constants';

const LoginForm = dynamic(
  () => import('@/components/auth/LoginForm').then((module) => module.LoginForm),
  { loading: () => <SuspenseFallback /> },
);

export const metadata: Metadata = buildMetadata({ title: 'تسجيل الدخول', noIndex: true });

export default function LoginPage() {
  return (
    <div className="space-y-6">
      <div className="flex flex-col items-center text-center">
        <AuthBrand />
        <h1 className="text-[28px] font-extrabold tracking-tight text-[var(--color-primary-strong)] sm:text-[32px]">
          تسجيل الدخول
        </h1>
        <p className="mt-2 text-sm text-[var(--color-text-muted)]">مرحبًا بك مجددًا في {APP_NAME}</p>
      </div>
      <div className="rounded-2xl border border-[var(--color-border)] bg-card p-5 shadow-[0_1px_3px_rgba(42,36,29,0.06)] sm:p-7">
        <Suspense fallback={<SuspenseFallback />}>
          <LoginForm />
        </Suspense>
      </div>
    </div>
  );
}
