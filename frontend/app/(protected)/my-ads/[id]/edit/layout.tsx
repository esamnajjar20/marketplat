import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { buildMetadata } from '@/lib/seo';

export const metadata: Metadata = buildMetadata({ title: 'تعديل الإعلان', noIndex: true });

export default function EditAdLayout({ children }: { children: ReactNode }) {
  return children;
}
