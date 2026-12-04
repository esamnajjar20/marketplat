'use client';

import { LayoutGrid, Megaphone, Star, Store, Wrench, type LucideIcon } from 'lucide-react';
import { TabsBar } from '@/components/shared/ui/TabsBar';

export type ProfileTabValue = 'overview' | 'ads' | 'store' | 'services' | 'ratings';

interface Props {
  value: ProfileTabValue;
  onChange: (value: ProfileTabValue) => void;
  /** Which tabs to render, in order — sections without data are omitted. */
  available: { value: ProfileTabValue; label: string }[];
  className?: string;
}

const TAB_ICONS: Record<ProfileTabValue, LucideIcon> = {
  overview: LayoutGrid,
  ads: Megaphone,
  store: Store,
  services: Wrench,
  ratings: Star,
};

/**
 * Profile content tabs: same look as the sales hub (icons, bold labels,
 * sticky under the header) and spread across the full width on desktop.
 */
export function ProfileTabs({ value, onChange, available, className }: Props) {
  return (
    <TabsBar
      value={value}
      onChange={onChange}
      options={available.map((tab) => {
        const Icon = TAB_ICONS[tab.value];
        return { ...tab, icon: <Icon className="h-4 w-4" aria-hidden="true" /> };
      })}
      ariaLabel="أقسام الملف الشخصي"
      variant="underline"
      fill
      sticky
      className={className}
      idPrefix="profile-sections"
    />
  );
}
