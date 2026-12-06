import { describe, expect, it } from 'vitest';
import {
  parseSearchParams,
  stateToSearchParams,
  buildSearchHref,
  countActiveFilters,
} from '@/lib/filterUrl';

describe('parseSearchParams', () => {
  it('parses a full query string', () => {
    const sp = new URLSearchParams('q=هاتف&type=ads&city=غزة&categoryId=c1&minPrice=10&maxPrice=200&condition=NEW&sort=newest&page=3');
    expect(parseSearchParams(sp)).toEqual({
      q: 'هاتف', type: 'ads', city: 'غزة', categoryId: 'c1',
      minPrice: 10, maxPrice: 200, condition: 'NEW', sort: 'newest',
      lat: undefined, lng: undefined, radius: undefined, page: 3,
    });
  });

  it('defaults type to all for missing or unknown values', () => {
    expect(parseSearchParams(new URLSearchParams()).type).toBe('all');
    expect(parseSearchParams(new URLSearchParams('type=bogus')).type).toBe('all');
  });

  it('rejects unknown condition values', () => {
    expect(parseSearchParams(new URLSearchParams('condition=BROKEN')).condition).toBeUndefined();
    expect(parseSearchParams(new URLSearchParams('condition=USED')).condition).toBe('USED');
  });

  it('treats empty numeric params as undefined', () => {
    const s = parseSearchParams(new URLSearchParams('minPrice=&page='));
    expect(s.minPrice).toBeUndefined();
    expect(s.page).toBeUndefined();
  });
});

describe('stateToSearchParams', () => {
  it('never serializes geo fields (GPS-free URLs)', () => {
    const sp = stateToSearchParams({ type: 'all', lat: 31.5, lng: 34.4, radius: 10 });
    expect(sp.get('lat')).toBeNull();
    expect(sp.get('lng')).toBeNull();
    expect(sp.get('radius')).toBeNull();
  });

  it('omits default type and sort values', () => {
    const sp = stateToSearchParams({ type: 'all', sort: 'relevance' });
    expect(sp.get('type')).toBeNull();
    expect(sp.get('sort')).toBeNull();
  });

  it('serializes non-default values', () => {
    const sp = stateToSearchParams({ type: 'ads', sort: 'newest', q: 'x', minPrice: 5 });
    expect(sp.get('type')).toBe('ads');
    expect(sp.get('sort')).toBe('newest');
    expect(sp.get('q')).toBe('x');
    expect(sp.get('minPrice')).toBe('5');
  });
});

describe('buildSearchHref', () => {
  it('builds a search path with patched params', () => {
    const href = buildSearchHref(new URLSearchParams('q=x'), { city: 'غزة' });
    expect(href.startsWith('/search?')).toBe(true);
    expect(href).toContain('q=x');
    expect(href).toContain(encodeURIComponent('غزة'));
  });

  it('resets the page when filters change', () => {
    const href = buildSearchHref(new URLSearchParams('page=5'), { city: 'غزة' });
    expect(href).not.toContain('page=5');
  });

  it('drops geo params and distance sort when lat is cleared', () => {
    const href = buildSearchHref(
      new URLSearchParams('lat=31&lng=34&radius=5&sort=distance'),
      { clearKeys: ['lat'] },
    );
    expect(href).not.toContain('lat=');
    expect(href).not.toContain('sort=distance');
  });

  it('removes default type and sort from the URL', () => {
    const href = buildSearchHref(new URLSearchParams('type=all&sort=relevance&q=x'), {});
    expect(href).not.toContain('type=all');
    expect(href).not.toContain('sort=relevance');
    expect(href).toContain('q=x');
  });
});

describe('countActiveFilters', () => {
  it('counts zero for an empty state', () => {
    expect(countActiveFilters({ type: 'all' })).toBe(0);
  });
  it('counts configured filters', () => {
    expect(countActiveFilters({ type: 'all', city: 'غزة', minPrice: 10 })).toBe(2);
  });
});
