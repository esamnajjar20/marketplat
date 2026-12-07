import { FavoriteEntityType } from '@prisma/client';
import {
  favoriteAdSchema, favoriteEntitySchema, getFavoritesSchema, FAVORITE_QUERY_TYPE_MAP,
} from '../../src/modules/engagement/favorites/favorites.validation';

describe('favorites validation', () => {
  it('favoriteAdSchema needs an ad id', () => {
    expect(favoriteAdSchema.safeParse({ params: { adId: 'a' } }).success).toBe(true);
    const r = favoriteAdSchema.safeParse({ params: { adId: '' } });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0].message).toBe('Ad ID is required');
  });

  it.each([
    ['ads', FavoriteEntityType.AD], ['products', FavoriteEntityType.PRODUCT],
    ['stores', FavoriteEntityType.STORE], ['services', FavoriteEntityType.SERVICE_LISTING],
  ])('favoriteEntitySchema maps %s', (param, expected) => {
    const r = favoriteEntitySchema.parse({ params: { entityType: param, entityId: 'x' } });
    expect(r.params.entityType).toBe(expected);
  });

  it('favoriteEntitySchema rejects unsupported types and empty ids', () => {
    const bad = favoriteEntitySchema.safeParse({ params: { entityType: 'conversations', entityId: 'x' } });
    expect(bad.success).toBe(false);
    expect(bad.error?.issues[0].message).toContain('Unsupported favorite entity type');
    expect(favoriteEntitySchema.safeParse({ params: { entityType: 'ads', entityId: '' } }).success).toBe(false);
    expect(favoriteEntitySchema.safeParse({ params: { entityType: 'toString', entityId: 'x' } }).success).toBe(true);
  });

  it('getFavoritesSchema parses paging strings and filters', () => {
    const r = getFavoritesSchema.parse({ query: { page: '2', limit: '20', type: 'store', listId: 'l1' } });
    expect(r.query).toMatchObject({ page: 2, limit: 20, type: 'store', listId: 'l1' });
    expect(getFavoritesSchema.safeParse({ query: {} }).success).toBe(true);
  });

  it('getFavoritesSchema rejects bad paging, types and empty list ids', () => {
    for (const query of [{ page: 'x' }, { page: '0' }, { page: '1001' }, { limit: '101' }, { type: 'order' }, { listId: '' }]) {
      expect(getFavoritesSchema.safeParse({ query }).success).toBe(false);
    }
  });

  it('FAVORITE_QUERY_TYPE_MAP covers every accepted query type', () => {
    expect(FAVORITE_QUERY_TYPE_MAP).toEqual({
      ad: FavoriteEntityType.AD, product: FavoriteEntityType.PRODUCT,
      store: FavoriteEntityType.STORE, service: FavoriteEntityType.SERVICE_LISTING,
    });
  });
});
