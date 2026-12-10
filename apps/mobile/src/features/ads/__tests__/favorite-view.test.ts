import { describe, expect, it } from 'vitest';
import {
  favoriteDiscovery,
  favoriteGridColumns,
  favoriteItemKey,
  favoriteItemTab,
  FAVORITE_TABS,
} from '@/components/favorites/favorite-view';
import type { FavoriteEntityRecord, FavoriteRecord } from '@/features/ads/favorites.api';

const ad: FavoriteRecord = { id: 'saved-ad', adId: 'shared-id' };
const entity = (entityType: FavoriteEntityRecord['entityType']): FavoriteEntityRecord => ({
  id: `saved-${entityType}`,
  entityId: 'shared-id',
  entityType,
  entity: { id: 'shared-id' },
});

describe('favorite view behavior', () => {
  it('does not reuse a busy-card or list key across entity types with the same id', () => {
    const records = [ad, entity('PRODUCT'), entity('STORE'), entity('SERVICE_LISTING')];
    expect(records.map(favoriteItemTab)).toEqual(FAVORITE_TABS.map(({ key }) => key));
    expect(new Set(records.map(favoriteItemKey)).size).toBe(4);
  });

  it('opens the corresponding browse route from each empty tab', () => {
    expect(FAVORITE_TABS.map(({ key }) => favoriteDiscovery(key).path)).toEqual([
      '/ads',
      '/products',
      '/stores',
      '/services',
    ]);
  });

  it('uses two columns only when scaled space is sufficient', () => {
    expect(favoriteGridColumns(390, 1)).toBe(2);
    expect(favoriteGridColumns(320, 1)).toBe(1);
    expect(favoriteGridColumns(390, 1.4)).toBe(1);
    expect(favoriteGridColumns(360, 1)).toBe(2);
  });
});
