import type { Metadata } from 'next';
import dynamic from 'next/dynamic';
import { buildMetadata } from '@/lib/seo';

export const metadata: Metadata = buildMetadata({ title: 'الديون', noIndex: true });

const DebtsPage = dynamic(
  () => import('@/components/sales/DebtsPageClient'),
  { loading: () => <div className="mx-auto max-w-5xl p-4" dir="rtl">جارٍ تحميل الديون…</div> },
);

export default function Page() {
  return <DebtsPage />;
}
