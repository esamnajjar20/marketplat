import type { Metadata } from 'next';
import dynamic from 'next/dynamic';
import { Suspense } from 'react';
import { buildMetadata } from '@/lib/seo';
import { SuspenseFallback } from '@/components/shared/feedback/SuspenseFallback';
import { AuthBrand } from '@/components/auth/AuthBrand';

const ForgotPasswordForm = dynamic(
  () =>
    import('@/components/auth/ForgotPasswordForm').then(
      (module) => module.ForgotPasswordForm,
    ),
  { loading: () => <SuspenseFallback /> },
);

export const metadata: Metadata = buildMetadata({ title: 'نسيت كلمة المرور', noIndex: true });

export default function ForgotPasswordPage() {
  return (
    <div className="space-y-6">
      <div className="flex flex-col items-center text-center">
        <AuthBrand />
        <h1 className="text-[28px] font-extrabold leading-tight text-foreground sm:text-[32px]">
          نسيت كلمة المرور؟
        </h1>
        <p className="mt-2 max-w-sm text-sm leading-relaxed text-[var(--color-text-muted)]">
          أدخل بريدك الإلكتروني لطلب رابط إعادة تعيين كلمة المرور.
        </p>
      </div>
      <div className="rounded-2xl border border-border bg-card p-5 shadow-sm sm:p-7">
        <Suspense fallback={<SuspenseFallback />}>
          <ForgotPasswordForm />
        </Suspense>
      </div>
    </div>
  );
}
