import type { Metadata } from 'next';
import IntentPrefetchLink from '@/components/navigation/IntentPrefetchLink';
import { LegalPageShell } from '@/components/shared/legal/LegalPageShell';
import { buildMetadata } from '@/lib/seo';
import { ROUTES } from '@/lib/constants';
import { getRawSupportEmail } from '@/lib/env';
import { buildMailtoUrl } from '@/lib/contactLinks';

export const metadata: Metadata = buildMetadata({
  title: 'تواصل معنا',
  description: 'قنوات التواصل مع فريق سوق غزة.',
  path: '/contact',
});

export default function ContactPage() {
  const supportEmail = getRawSupportEmail()?.trim() ?? '';

  return (
    <LegalPageShell
      title="تواصل معنا"
      description="نسعد بملاحظاتك وبلاغات المشاكل. اختر القناة الأنسب لحالتك."
    >
      <div className="content-prose space-y-5">
      <h2>الدعم العام</h2>
      <p>
        للأسئلة حول الحساب أو النشر، راسلنا على البريد:
        <br />
        {supportEmail ? (
          <a
            href={buildMailtoUrl(supportEmail)}
            dir="ltr"
            className="font-medium text-foreground underline underline-offset-4"
          >
            {supportEmail}
          </a>
        ) : (
          <span className="font-medium text-muted-foreground">بريد الدعم غير مهيأ حاليًا.</span>
        )}
      </p>
      <h2>الإبلاغ عن محتوى</h2>
      <p>
        من صفحة الإعلان أو الملف الشخصي استخدم زر «إبلاغ» عند توفره، أو صف المشكلة
        في رسالة الدعم مع رابط الصفحة.
      </p>
      <h2>روابط مفيدة</h2>
      <ul>
        <li>
          <IntentPrefetchLink href={ROUTES.privacy} prefetch={false}>سياسة الخصوصية</IntentPrefetchLink>
        </li>
        <li>
          <IntentPrefetchLink href={ROUTES.terms} prefetch={false}>شروط الاستخدام</IntentPrefetchLink>
        </li>
        <li>
          <IntentPrefetchLink href={ROUTES.about} prefetch={false}>من نحن</IntentPrefetchLink>
        </li>
      </ul>
      </div>
    </LegalPageShell>
  );
}
