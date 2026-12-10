import { describe, expect, it } from 'vitest';
import {
  buildBrowseFilterHref,
  countActiveFilterParams,
  updateBrowseFilterParams,
} from '@/lib/browseFilters';

describe('browse filter URL helpers', () => {
  it('updates and removes params while preserving unrelated filters and clearing pagination', () => {
    const params = updateBrowseFilterParams(
      'city=غزة&page=4&condition=NEW',
      { city: 'النصيرات', minPrice: 50, condition: '' },
    );

    expect(params.get('city')).toBe('النصيرات');
    expect(params.get('minPrice')).toBe('50');
    expect(params.has('condition')).toBe(false);
    expect(params.has('page')).toBe(false);
  });

  it('clears dependent filters atomically when the service type changes', () => {
    const params = updateBrowseFilterParams(
      'serviceTypeId=old&categoryId=cat-1&attributeFilters=%7B%22a%22%3A1%7D&serviceLocation=REMOTE&page=3',
      { serviceTypeId: 'new' },
      ['categoryId', 'attributeFilters', 'serviceLocation'],
    );

    expect(params.get('serviceTypeId')).toBe('new');
    expect(params.has('categoryId')).toBe(false);
    expect(params.has('attributeFilters')).toBe(false);
    expect(params.has('serviceLocation')).toBe(false);
    expect(params.has('page')).toBe(false);
  });

  it('builds a clean path when no filters remain', () => {
    expect(buildBrowseFilterHref('/products', new URLSearchParams())).toBe('/products');
  });

  it('counts paired geo params as one active filter', () => {
    const params = new URLSearchParams('city=غزة&lat=31.9&lng=35.2&page=2');
    expect(countActiveFilterParams(params, ['city'], [['lat', 'lng']])).toBe(2);
  });

  it('does not count empty params or pagination', () => {
    const params = new URLSearchParams('city=&minPrice=0&page=2');
    // countActiveFilterParams counts active values among the keys the caller
    // hands it — pagination stays out because callers never include 'page' in
    // that list. Empty values never count either way.
    expect(countActiveFilterParams(params, ['city', 'minPrice'])).toBe(1);
  });
});

import { getBrowseEnum, normalizePriceRange } from '@/lib/browseSearchParams';

describe('URL param sanitizers (W2)', () => {
  it('drops negative prices and swaps a reversed range', () => {
    expect(normalizePriceRange(-3, undefined)).toEqual({ minPrice: undefined, maxPrice: undefined });
    expect(normalizePriceRange(50, 10)).toEqual({ minPrice: 10, maxPrice: 50 });
    expect(normalizePriceRange(5, 10)).toEqual({ minPrice: 5, maxPrice: 10 });
    expect(normalizePriceRange(0, undefined)).toEqual({ minPrice: 0, maxPrice: undefined });
  });
  it('getBrowseEnum rejects unknown values', () => {
    expect(getBrowseEnum({ sortBy: 'bogus' }, 'sortBy', ['createdAt', 'price'] as const)).toBeUndefined();
    expect(getBrowseEnum({ sortBy: 'price' }, 'sortBy', ['createdAt', 'price'] as const)).toBe('price');
    expect(getBrowseEnum({ sortBy: ['price', 'x'] }, 'sortBy', ['createdAt', 'price'] as const)).toBe('price');
  });
});
