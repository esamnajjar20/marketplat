'use client';

import { LayoutGrid, Megaphone, Package, Store, Wrench, type LucideIcon } from 'lucide-react';
import { TabsBar } from '@/components/shared/ui/TabsBar';
import type { SearchType } from '@/types/search.types';

interface Props {
  value: SearchType;
  onChange: (value: SearchType) => void;
  className?: string;
}

const TABS: { value: SearchType; label: string; Icon: LucideIcon }[] = [
  { value: 'all', label: 'الكل', Icon: LayoutGrid },
  { value: 'products', label: 'المنتجات', Icon: Package },
  { value: 'stores', label: 'المحلات', Icon: Store },
  { value: 'ads', label: 'الإعلانات', Icon: Megaphone },
  { value: 'services', label: 'الخدمات', Icon: Wrench },
];

/** Controlled search tabs; URL synchronization remains in SearchTabsWrapper. */
export function SearchTabs({ value, onChange, className }: Props) {
  return (
    <TabsBar
      value={value}
      onChange={onChange}
      options={TABS.map(({ Icon, ...tab }) => ({
        ...tab,
        icon: <Icon className="h-4 w-4" aria-hidden="true" />,
        panelId: 'search-results-panel',
      }))}
      ariaLabel="نوع النتائج"
      variant="underline"
      fill
      sticky
      className={className}
      idPrefix="search-type"
    />
  );
}
