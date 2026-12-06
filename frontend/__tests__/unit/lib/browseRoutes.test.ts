import { describe, expect, it } from 'vitest';
import { BROWSE_ROUTE_PATHS, isBrowseRouteActive } from '@/lib/browse-routes';

describe('BROWSE_ROUTE_PATHS', () => {
  it('lists the nine canonical public discovery destinations', () => {
    expect(BROWSE_ROUTE_PATHS).toEqual([
      '/', '/search', '/ads', '/products', '/services',
      '/requests', '/stores', '/service-providers', '/sellers/ranking',
    ]);
  });
});

describe('isBrowseRouteActive', () => {
  it('matches the home route only exactly', () => {
    expect(isBrowseRouteActive('/', '/')).toBe(true);
    expect(isBrowseRouteActive('/ads', '/')).toBe(false);
  });

  it('matches a route and its detail pages', () => {
    expect(isBrowseRouteActive('/ads', '/ads')).toBe(true);
    expect(isBrowseRouteActive('/ads/123', '/ads')).toBe(true);
    expect(isBrowseRouteActive('/products/9', '/products')).toBe(true);
  });

  it('ignores query strings and trailing slashes', () => {
    expect(isBrowseRouteActive('/ads?page=2', '/ads')).toBe(true);
    expect(isBrowseRouteActive('/ads/', '/ads')).toBe(true);
    expect(isBrowseRouteActive('/ads#top', '/ads/')).toBe(true);
  });

  it('does not match sibling routes', () => {
    expect(isBrowseRouteActive('/products', '/ads')).toBe(false);
    expect(isBrowseRouteActive('/ads', '/products')).toBe(false);
  });

  it('excludes private account actions below /ads', () => {
    expect(isBrowseRouteActive('/ads/create', '/ads')).toBe(false);
  });

  it('excludes private account actions below /requests', () => {
    expect(isBrowseRouteActive('/requests/me', '/requests')).toBe(false);
    expect(isBrowseRouteActive('/requests/offers', '/requests')).toBe(false);
    expect(isBrowseRouteActive('/requests/offers/5', '/requests')).toBe(false);
    expect(isBrowseRouteActive('/requests/new', '/requests')).toBe(false);
  });

  it('still matches public request detail pages', () => {
    expect(isBrowseRouteActive('/requests/42', '/requests')).toBe(true);
  });
});
