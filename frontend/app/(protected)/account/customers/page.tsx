import type { Metadata } from 'next';
import dynamic from 'next/dynamic';
import { buildMetadata } from '@/lib/seo';

export const metadata: Metadata = buildMetadata({ title: 'إدارة العملاء', noIndex: true });

const CustomersPage = dynamic(
  () => import('@/components/sales/CustomersPageClient'),
  { loading: () => <div className="mx-auto max-w-6xl p-4" dir="rtl">جارٍ تحميل العملاء…</div> },
);

export default function Page() {
  return <CustomersPage />;
}
