import type { Metadata } from 'next';
import dynamic from 'next/dynamic';
import { buildMetadata } from '@/lib/seo';

export const metadata: Metadata = buildMetadata({ title: 'عروضي', noIndex: true });

const MyRequestOffersPage = dynamic(
  () => import('@/components/requests/MyRequestOffersPageClient'),
  { loading: () => <div className="mx-auto max-w-3xl p-4" dir="rtl">جاري تحميل العروض…</div> },
);

export default function Page() {
  return <MyRequestOffersPage />;
}
