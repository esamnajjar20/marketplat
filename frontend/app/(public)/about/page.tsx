import type { Metadata } from 'next';
import IntentPrefetchLink from '@/components/navigation/IntentPrefetchLink';
import { Megaphone, Store, Wrench, MessageSquare } from 'lucide-react';
import { LegalPageShell } from '@/components/shared/legal/LegalPageShell';
import { buildMetadata } from '@/lib/seo';
import { ROUTES } from '@/lib/constants';

export const metadata: Metadata = buildMetadata({
  title: 'من نحن',
  description: 'سوق غزة — منصة محلية للبيع والشراء والخدمات بين أهل غزة.',
  path: '/about',
});

const FEATURES = [
  { Icon: Megaphone, title: 'إعلانات الأفراد', desc: 'انشر وتصفّح إعلانات السلع بسرعة.' },
  { Icon: Store, title: 'متاجر ومنتجات', desc: 'متاجر كاملة مع إدارة سهلة لصاحب المتجر.' },
  { Icon: Wrench, title: 'خدمات ومقدمو خدمة', desc: 'اطلب خدمة أو قدّمها مع طلبات ومواعيد.' },
  { Icon: MessageSquare, title: 'محادثات مباشرة', desc: 'تواصل بين البائع والمشتري داخل المنصة.' },
] as const;

export default function AboutPage() {
  return (
    <LegalPageShell
      title="من نحن"
      description="منصة محلية تجمع الجيران للبيع والشراء وطلب الخدمات بثقة ووضوح."
    >
      <div className="content-prose space-y-5">
      <h2>رسالتنا</h2>
      <p>
        سوق غزة وُجد لتسهيل التبادل التجاري اليومي داخل القطاع: إعلانات فردية،
        متاجر، ومقدمو خدمات — في مكان واحد بواجهة عربية واضحة.
      </p>
      <h2>ماذا نقدّم؟</h2>
      {/*
        ABOUT-CARDS-01 (round 2, approved): the plain bullet list is now
        a grid of icon cards — the same four features, scannable at a
        glance. Deliberately no numbers bar: the platform has no public
        stats endpoint (only /admin/stats behind ADMIN), so any figure
        here would be fabricated.
      */}
      <ul className="not-prose grid list-none grid-cols-1 gap-3 p-0 sm:grid-cols-2">
        {FEATURES.map(({ Icon, title, desc }) => (
          <li
            key={title}
            className="flex items-start gap-3 rounded-2xl border border-border bg-card p-4 shadow-xs"
          >
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
              <Icon className="h-5 w-5" aria-hidden />
            </span>
            <span className="min-w-0">
              <span className="block text-sm font-bold text-foreground">{title}</span>
              <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">{desc}</span>
            </span>
          </li>
        ))}
      </ul>
      <h2>ابدأ الآن</h2>
      <p>
        تصفّح <IntentPrefetchLink href={ROUTES.search} prefetch={false}>البحث</IntentPrefetchLink> أو{' '}
        <IntentPrefetchLink href={ROUTES.register} prefetch={false}>أنشئ حسابًا</IntentPrefetchLink> لنشر أول إعلان.
      </p>
      </div>
    </LegalPageShell>
  );
}
