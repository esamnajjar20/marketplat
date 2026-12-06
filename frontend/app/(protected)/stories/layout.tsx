import type { Metadata } from 'next';
import { buildMetadata } from '@/lib/seo';

export const metadata: Metadata = buildMetadata({ title: 'القصص', noIndex: true });

export default function StoriesLayout({ children }: { children: React.ReactNode }) {
  return children;
}
