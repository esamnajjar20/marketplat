import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { buildMetadata } from '@/lib/seo';

export const metadata: Metadata = buildMetadata({ title: 'تعديل المنتج', noIndex: true });

export default function EditProductLayout({ children }: { children: ReactNode }) {
  return children;
}
