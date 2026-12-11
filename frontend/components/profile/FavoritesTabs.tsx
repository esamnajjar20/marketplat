'use client';

import dynamic from 'next/dynamic';
import { Megaphone, Package, Store, Wrench, type LucideIcon } from 'lucide-react';
import { TabsBar } from '@/components/shared/ui/TabsBar';
import { ROUTES } from '@/lib/constants';
import { useUnifiedFilters } from '@/hooks/useUnifiedFilters';
import { parseFilterEnum } from '../../../shared/filters';
import { SuspenseFallback } from '@/components/shared/feedback/SuspenseFallback';

const FavoritesList = dynamic(
  () => import('@/components/profile/FavoritesList').then((module) => module.FavoritesList),
  { loading: () => <SuspenseFallback /> },
);
const EntityFavoritesList = dynamic(
  () => import('@/components/profile/EntityFavoritesList').then((m) => m.EntityFavoritesList),
  { loading: () => <SuspenseFallback /> },
);

type FavoritesTabValue = 'ad' | 'product' | 'store' | 'service';

const TABS: { value: FavoritesTabValue; label: string; Icon: LucideIcon }[] = [
  { value: 'ad', label: 'الإعلانات', Icon: Megaphone },
  { value: 'product', label: 'المنتجات', Icon: Package },
  { value: 'store', label: 'المتاجر', Icon: Store },
  { value: 'service', label: 'الخدمات', Icon: Wrench },
];

/**
 * FEAT-FAVORITE-POLYMORPHIC PR3: the backend has no combined/mixed
 * response for GET /favorites (favorites.validation.ts's
 * getFavoritesSchema comment), so the page picks exactly one type at
 * a time via a URL-bound tab strip backed by the shared TabsBar.
 * Defaulting to 'ad' with no ?type=
 * param at all preserves the pre-PR3 favorites page exactly: same
 * URL, same default view, same FavoritesList component untouched.
 */
export function FavoritesTabs() {
  const filters = useUnifiedFilters({ basePath: ROUTES.favorites, profile: 'favorites', mode: 'replace' });
  const type: FavoritesTabValue = parseFilterEnum(filters.get('type'), ['product', 'store', 'service'] as const) ?? 'ad';

  function handleChange(next: FavoritesTabValue) {
    filters.update('type', next === 'ad' ? null : next, { mode: 'replace' });
  }

  return (
    <div className="space-y-4">
      <TabsBar
        value={type}
        onChange={handleChange}
        options={TABS.map(({ Icon, ...tab }) => ({
          ...tab,
          icon: <Icon className="h-4 w-4" aria-hidden="true" />,
          panelId: `favorites-panel-${tab.value}`,
        }))}
        ariaLabel="نوع المفضلة"
        variant="underline"
        fill
        sticky
        idPrefix="favorites-type"
        // VISUAL-BATCH2-03: tighter mobile padding so all four category tabs
        // get closer to fitting a 334px scroller (was ~451px); the TabsBar
        // edge fades now mark the remaining overflow.
        itemClassName="px-2 sm:px-3.5 md:px-5"
      />

      <div id={`favorites-panel-${type}`} role="tabpanel" tabIndex={-1} aria-label={TABS.find((tab) => tab.value === type)?.label}>
        {type === 'ad' && <FavoritesList />}
        {type === 'product' && <EntityFavoritesList type="PRODUCT" />}
        {type === 'store' && <EntityFavoritesList type="STORE" />}
        {type === 'service' && <EntityFavoritesList type="SERVICE_LISTING" />}
      </div>
    </div>
  );
}
