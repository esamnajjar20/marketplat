import type { Metadata } from 'next';
import { CompleteProfileForm } from '@/components/auth/CompleteProfileForm';
import { AuthBrand } from '@/components/auth/AuthBrand';
import { buildMetadata } from '@/lib/seo';
import { APP_NAME } from '@/lib/constants';

export const metadata: Metadata = buildMetadata({ title: 'أكمل ملفك الشخصي', noIndex: true });

/**
 * /complete-profile — خطوة أخيرة بعد تسجيل Google.
 */
export default function CompleteProfilePage() {
  return (
    <div className="mx-auto w-full max-w-lg space-y-6 px-3 py-10 sm:px-4 lg:py-14">
      <div className="flex flex-col items-center text-center">
        <AuthBrand />
        <h1 className="text-[28px] font-extrabold leading-tight text-foreground sm:text-[32px]">
          أكمل ملفك الشخصي
        </h1>
        <p className="mt-2 max-w-sm text-sm leading-relaxed text-muted-foreground">
          خطوة أخيرة قبل أن تبدأ في استخدام {APP_NAME}.
        </p>
      </div>
      <div className="rounded-2xl border border-border bg-card p-5 shadow-sm sm:p-7">
        <CompleteProfileForm />
      </div>
    </div>
  );
}
