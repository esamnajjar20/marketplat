/**
 * __tests__/lib/searchQueryParams.test.ts
 *
 * Covers lib/searchQueryParams.ts makeSearchQuery():
 *   - type/sort are validated against the backend's allow-lists instead of
 *     being cast through; unknown values fall back to 'all' / 'relevance'.
 *   - valid type/sort values pass through unchanged.
 *   - lat/lng must arrive as a pair, and coordinates upgrade a
 *     relevance/distance sort to 'distance'.
 */
import { describe, it, expect } from 'vitest';
import { ALLOWED_SEARCH_SORTS, ALLOWED_SEARCH_TYPES, makeSearchQuery } from '@/lib/searchQueryParams';

describe('makeSearchQuery', () => {
  it('falls back to the defaults for unknown type/sort values', () => {
    const query = makeSearchQuery({ type: 'everything', sort: 'oldest' });
    expect(query.type).toBe('all');
    expect(query.sort).toBe('relevance');
  });

  it('accepts every allow-listed type and sort', () => {
    for (const type of ALLOWED_SEARCH_TYPES) {
      expect(makeSearchQuery({ type }).type).toBe(type);
    }
    for (const sort of ALLOWED_SEARCH_SORTS) {
      if (sort === 'distance') continue; // requires coordinates, covered below
      expect(makeSearchQuery({ sort }).sort).toBe(sort);
    }
  });

  it('only applies condition for ads searches', () => {
    expect(makeSearchQuery({ type: 'ads', condition: 'NEW' }).condition).toBe('NEW');
    expect(makeSearchQuery({ type: 'products', condition: 'NEW' }).condition).toBeUndefined();
  });

  it('drops a malformed half-pair of coordinates', () => {
    const query = makeSearchQuery({ lat: '31.5', lng: 'not-a-number', sort: 'distance' });
    expect(query.lat).toBeUndefined();
    expect(query.lng).toBeUndefined();
    expect(query.sort).toBe('distance');
  });

  it('upgrades a relevance sort to distance when coordinates are present', () => {
    const query = makeSearchQuery({ lat: '31.5', lng: '34.4' });
    expect(query.sort).toBe('distance');
    expect(query.lat).toBe(31.5);
    expect(query.lng).toBe(34.4);
  });

  it('takes the first value of repeated params', () => {
    const query = makeSearchQuery({ type: ['stores', 'ads'], q: ['حذاء', 'قميص'] });
    expect(query.type).toBe('stores');
    expect(query.q).toBe('حذاء');
  });
});
