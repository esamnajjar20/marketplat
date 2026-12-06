import type { Metadata } from 'next';
import dynamic from 'next/dynamic';
import { buildMetadata } from '@/lib/seo';

export const metadata: Metadata = buildMetadata({ title: 'الأقساط', noIndex: true });

const InstallmentsPage = dynamic(
  () => import('@/components/sales/InstallmentsPageClient'),
  { loading: () => <div className="mx-auto max-w-5xl p-4" dir="rtl">جارٍ تحميل الأقساط…</div> },
);

export default function Page() {
  return <InstallmentsPage />;
}
