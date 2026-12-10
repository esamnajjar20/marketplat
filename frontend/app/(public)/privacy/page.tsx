import type { Metadata } from 'next';
import IntentPrefetchLink from '@/components/navigation/IntentPrefetchLink';
import { LegalPageShell } from '@/components/shared/legal/LegalPageShell';
import { buildMetadata } from '@/lib/seo';
import { ROUTES } from '@/lib/constants';

export const metadata: Metadata = buildMetadata({
  title: 'سياسة الخصوصية',
  description: 'كيف تجمع سوق غزة بياناتك وتستخدمها وتحميها.',
  path: '/privacy',
});

export default function PrivacyPage() {
  return (
    <LegalPageShell
      title="سياسة الخصوصية"
      description="نوضح هنا أنواع البيانات التي قد نجمعها وكيف نستخدمها. هذه نسخة تعريفية عامة وينبغي مواءمتها قانونيًا قبل الإطلاق الرسمي."
    >
      <section className="space-y-2 border-b border-border/60 pb-5 last:border-b-0 last:pb-0 [&_h2]:mt-0">
        <h2>البيانات التي قد نجمعها</h2>
        <ul>
          <li>بيانات الحساب: الاسم، البريد أو رقم الهاتف، وكلمة المرور بشكل مشفّر.</li>
          <li>محتوى تنشره: إعلانات، صور، رسائل، تقييمات.</li>
          <li>بيانات تقنية أساسية: نوع الجهاز، سجلات أخطاء، وعنوان IP عند الحاجة للأمان.</li>
        </ul>
      </section>
      <section className="space-y-2 border-b border-border/60 pb-5 last:border-b-0 last:pb-0 [&_h2]:mt-0">
        <h2>بيانات التحليلات</h2>
        <p>
          قد نستخدم تحليلات استخدام أساسية مثل مشاهدات الصفحات والبحث ومشاهدة الإعلانات
          لتحسين المنصة. تُحفظ الأحداث الخام لمدة محدودة، ولا نستخدمها لبيع بياناتك.
          يمكنك رفض التحليلات من شريط الخصوصية دون تعطيل استخدام الموقع.
        </p>
      </section>
      <section className="space-y-2 border-b border-border/60 pb-5 last:border-b-0 last:pb-0 [&_h2]:mt-0">
        <h2>كيف نستخدم البيانات</h2>
        <ul>
          <li>تشغيل الحساب وإظهار إعلاناتك ومحادثاتك.</li>
          <li>تحسين الأمان ومنع الإساءة والاحتيال.</li>
          <li>إرسال إشعارات متعلقة بنشاطك (يمكن ضبطها من الإعدادات).</li>
        </ul>
      </section>
      <section className="space-y-2 border-b border-border/60 pb-5 last:border-b-0 last:pb-0 [&_h2]:mt-0">
        <h2>المشاركة مع أطراف أخرى</h2>
        <p>
          لا نبيع بياناتك. قد تُستخدم خدمات بنية تحتية (استضافة، تخزين صور، بريد)
          ضمن حدود تشغيل المنصة فقط.
        </p>
      </section>
      <section className="space-y-2 border-b border-border/60 pb-5 last:border-b-0 last:pb-0 [&_h2]:mt-0">
        <h2>حقوقك</h2>
        <p>
          يمكنك تحديث ملفك من الإعدادات، وطلب الدعم عبر{' '}
          <IntentPrefetchLink href={ROUTES.contact} className="underline" prefetch={false}>صفحة التواصل</IntentPrefetchLink>.
        </p>
      </section>
      <section className="space-y-2 border-b border-border/60 pb-5 last:border-b-0 last:pb-0 [&_h2]:mt-0">
        <h2>التحديثات</h2>
        <p>قد نحدّث هذه الصفحة عند تغيّر الممارسات؛ تاريخ السريان يظهر عند النشر الرسمي.</p>
      </section>
    </LegalPageShell>
  );
}
