import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { buildMetadata } from '@/lib/seo';

export const metadata: Metadata = buildMetadata({ title: 'تعديل الخدمة', noIndex: true });

export default function EditServiceLayout({ children }: { children: ReactNode }) {
  return children;
}
