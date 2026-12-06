import type { Metadata } from 'next';
import dynamic from 'next/dynamic';
import { buildMetadata } from '@/lib/seo';

export const metadata: Metadata = buildMetadata({ title: 'متابعاتي', noIndex: true });

const MyFollowingList = dynamic(
  () =>
    import('@/components/follows/FollowTargetList').then(
      (module) => module.MyFollowingList,
    ),
  { loading: () => <div className="mx-auto max-w-2xl px-4 py-6" dir="rtl">جارٍ تحميل المتابعات…</div> },
);

export default function FollowingPage() {
  return <div className="mx-auto max-w-2xl px-4 py-6"><h1 className="mb-5 text-2xl font-bold">متابعاتي</h1><MyFollowingList /></div>;
}
