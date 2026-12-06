/**
 * __tests__/unit/lib/navigation.test.ts
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  BROWSE_LINKS,
  SALES_GROUP,
  ACTIVITY_GROUP,
  requestsGroupFor,
  settingsGroupFor,
  navChildIsActive,
  safeBack,
} from '@/lib/navigation';
import { ROUTES } from '@/lib/constants';
import { BROWSE_ROUTE_PATHS } from '@/lib/browse-routes';

describe('BROWSE_LINKS', () => {
  it('covers every browse route with an Arabic label and an icon', () => {
    expect(BROWSE_LINKS).toHaveLength(BROWSE_ROUTE_PATHS.length);
    for (const link of BROWSE_LINKS) {
      expect(link.label).toBeTruthy();
      expect(link.icon).toBeTruthy();
      expect(BROWSE_ROUTE_PATHS).toContain(link.href);
    }
  });
});

describe('account groups', () => {
  it('requestsGroupFor drops the market link when browse already shows it', () => {
    const withMarket = requestsGroupFor(true);
    const withoutMarket = requestsGroupFor(false);
    expect(withMarket.children.some((c) => c.href === ROUTES.requests)).toBe(true);
    expect(withoutMarket.children.some((c) => c.href === ROUTES.requests)).toBe(false);
    expect(withoutMarket.children.length).toBe(withMarket.children.length - 1);
  });

  it('settingsGroupFor never exposes the seller workspace inside settings', () => {
    for (const isSeller of [true, false]) {
      const group = settingsGroupFor(isSeller);
      expect(group.children.some((c) => c.href === ROUTES.myStore)).toBe(false);
    }
  });

  it('sales and activity groups point at their hub roots', () => {
    expect(SALES_GROUP.href).toBe(ROUTES.sales);
    expect(SALES_GROUP.children[0]!.href).toBe(ROUTES.sales);
    expect(ACTIVITY_GROUP.href).toBe(ROUTES.activity);
  });
});

describe('navChildIsActive', () => {
  it('resolves /my-store hub tabs by query, defaulting to overview', () => {
    expect(navChildIsActive('/my-store', { href: '/my-store' }, '')).toBe(true);
    expect(navChildIsActive('/my-store', { href: '/my-store' }, '?tab=products')).toBe(false);
    expect(navChildIsActive('/my-store', { href: '/my-store?tab=products' }, '?tab=products')).toBe(true);
    expect(navChildIsActive('/my-store', { href: '/my-store?tab=products' }, '?tab=orders')).toBe(false);
    expect(navChildIsActive('/other', { href: '/my-store' }, '')).toBe(false);
  });

  it('resolves /my-services hub tabs by query', () => {
    expect(navChildIsActive('/my-services', { href: '/my-services' }, '')).toBe(true);
    expect(navChildIsActive('/my-services', { href: '/my-services?tab=requests' }, '?tab=requests')).toBe(true);
    expect(navChildIsActive('/my-services', { href: '/my-services?tab=requests' }, '')).toBe(false);
  });

  it('resolves sales workspace tabs by query', () => {
    expect(navChildIsActive('/account/sales', { href: '/account/sales' }, '')).toBe(true);
    expect(navChildIsActive('/account/sales', { href: '/account/sales?tab=debts' }, '?tab=debts')).toBe(true);
    expect(navChildIsActive('/account/sales', { href: '/account/sales?tab=debts' }, '?tab=sales')).toBe(false);
  });

  it('resolves settings and activity hub tabs by query', () => {
    expect(navChildIsActive('/settings', { href: '/settings' }, '')).toBe(true);
    expect(navChildIsActive('/settings', { href: '/settings?tab=security' }, '?tab=security')).toBe(true);
    expect(navChildIsActive('/activity', { href: '/activity' }, '')).toBe(true);
    expect(navChildIsActive('/activity', { href: '/activity?tab=reports' }, '?tab=ads')).toBe(false);
  });

  it('delegates browse routes to the shared browse matcher', () => {
    expect(navChildIsActive('/products', { href: '/products' })).toBe(true);
    expect(navChildIsActive('/ads', { href: '/products' })).toBe(false);
  });

  it('matches exact hrefs and nested paths for other routes', () => {
    expect(navChildIsActive('/dashboard', { href: '/dashboard' })).toBe(true);
    expect(navChildIsActive('/dashboard/orders', { href: '/dashboard' })).toBe(true);
    expect(navChildIsActive('/dashboards', { href: '/dashboard' })).toBe(false);
  });
});

describe('safeBack', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('pushes the fallback on the server (no window)', () => {
    const router = { back: vi.fn(), push: vi.fn() };
    vi.stubGlobal('window', undefined);
    safeBack(router, '/home');
    expect(router.push).toHaveBeenCalledWith('/home');
    expect(router.back).not.toHaveBeenCalled();
  });

  it('goes back when the referrer is same-origin and history exists', () => {
    const router = { back: vi.fn(), push: vi.fn() };
    vi.stubGlobal('window', {
      location: { origin: 'https://marketplat.ps' },
      history: { length: 3 },
    });
    vi.stubGlobal('document', { referrer: 'https://marketplat.ps/products' });
    safeBack(router);
    expect(router.back).toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();
  });

  it('pushes the fallback for cross-origin or empty referrers', () => {
    const router = { back: vi.fn(), push: vi.fn() };
    vi.stubGlobal('window', {
      location: { origin: 'https://marketplat.ps' },
      history: { length: 3 },
    });
    vi.stubGlobal('document', { referrer: 'https://evil.example/x' });
    safeBack(router, '/home');
    expect(router.push).toHaveBeenCalledWith('/home');
    expect(router.back).not.toHaveBeenCalled();
  });

  it('pushes the fallback when history has nowhere to go and calls onFallback', () => {
    const router = { back: vi.fn(), push: vi.fn() };
    const onFallback = vi.fn();
    vi.stubGlobal('window', {
      location: { origin: 'https://marketplat.ps' },
      history: { length: 1 },
    });
    vi.stubGlobal('document', { referrer: 'https://marketplat.ps/products' });
    safeBack(router, '/home', onFallback);
    expect(onFallback).toHaveBeenCalledWith('/home');
    expect(router.push).toHaveBeenCalledWith('/home');
  });
});
