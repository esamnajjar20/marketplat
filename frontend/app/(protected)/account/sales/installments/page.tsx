import type { Metadata } from 'next';
import dynamic from 'next/dynamic';
import { LoadingState } from '@/components/shared/feedback/LoadingState';
import { buildMetadata } from '@/lib/seo';

export const metadata: Metadata = buildMetadata({ title: 'الأقساط', noIndex: true });

const InstallmentsPage = dynamic(
  () => import('@/components/sales/InstallmentsPageClient'),
  { loading: () => <LoadingState variant="section" label="جارٍ تحميل الأقساط" /> },
);

export default function Page() {
  return <InstallmentsPage />;
}
