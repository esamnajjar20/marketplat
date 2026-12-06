/**
 * __tests__/unit/lib/queryInvalidation.test.ts
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { QueryClient } from '@tanstack/react-query';
import {
  invalidateAdBrowseCaches,
  invalidateAdEntityCaches,
  invalidateProductBrowseCaches,
  invalidateStoreProfileCaches,
  invalidateServiceListingCaches,
  invalidateCustomerCaches,
  invalidateRequestCaches,
} from '@/lib/queryInvalidation';

const invalidateQueries = vi.fn().mockResolvedValue(undefined);
const queryClient = { invalidateQueries } as unknown as QueryClient;

/** Flatten the invalidated query keys into comparable arrays. */
const keys = () => invalidateQueries.mock.calls.map(([arg]) => (arg as { queryKey: readonly unknown[] }).queryKey);

beforeEach(() => invalidateQueries.mockClear());

describe('invalidateAdBrowseCaches', () => {
  it('invalidates ad collections and home, never unrelated ad details', async () => {
    await invalidateAdBrowseCaches(queryClient);
    expect(keys()).toEqual([
      ['ads', 'list'],
      ['ads', 'search'],
      ['ads', 'infinite'],
      ['ads', 'me'],
      ['ads', 'related'],
      ['home', 'page'],
    ]);
  });
});

describe('invalidateAdEntityCaches', () => {
  it('adds the exact ad detail on top of browse caches', async () => {
    await invalidateAdEntityCaches(queryClient, 'ad-7');
    const ks = keys();
    expect(ks).toContainEqual(['ads', 'detail', 'ad-7']);
    expect(ks).toHaveLength(7);
    // no other ad detail was touched
    expect(ks.filter((k) => k[0] === 'ads' && k[1] === 'detail')).toHaveLength(1);
  });
});

describe('invalidateProductBrowseCaches', () => {
  it('invalidates the base product collections and home by default', async () => {
    await invalidateProductBrowseCaches(queryClient);
    expect(keys()).toEqual([
      ['products', 'list'],
      ['products', 'infinite'],
      ['products', 'promoted'],
      ['products', 'me'],
      ['home', 'page'],
    ]);
  });

  it('opts into detail, all-details, stock and stock-history keys', async () => {
    await invalidateProductBrowseCaches(queryClient, {
      productId: 'p1',
      includeAllDetails: true,
      includeStock: true,
      includeStockHistory: true,
    });
    const ks = keys();
    expect(ks).toContainEqual(['products', 'detail', 'p1']);
    expect(ks).toContainEqual(['products', 'detail']);
    expect(ks).toContainEqual(['products', 'stock', 'summary']);
    expect(ks.some((k) => k[0] === 'products' && k[1] === 'stock' && k[2] === 'history')).toBe(true);
  });
});

describe('invalidateStoreProfileCaches', () => {
  it('invalidates store collections without a detail when no id is given', async () => {
    await invalidateStoreProfileCaches(queryClient);
    const ks = keys();
    expect(ks).toContainEqual(['stores', 'list']);
    expect(ks).toContainEqual(['stores', 'me']);
    expect(ks).toContainEqual(['home', 'page']);
    expect(ks.some((k) => k[1] === 'detail')).toBe(false);
  });

  it('adds the exact store detail when an id is given', async () => {
    await invalidateStoreProfileCaches(queryClient, 's1');
    expect(keys()).toContainEqual(['stores', 'detail', 's1']);
  });
});

describe('invalidateServiceListingCaches', () => {
  it('targets listing collections, home and an optional detail', async () => {
    await invalidateServiceListingCaches(queryClient, 'l1');
    const ks = keys();
    expect(ks).toContainEqual(['service-listings', 'list']);
    expect(ks).toContainEqual(['service-listings', 'infinite']);
    expect(ks).toContainEqual(['service-listings', 'me']);
    expect(ks).toContainEqual(['home', 'page']);
    expect(ks).toContainEqual(['service-listings', 'detail', 'l1']);
  });
});

describe('invalidateCustomerCaches', () => {
  it('refreshes customer collections and summary, plus a known detail', async () => {
    await invalidateCustomerCaches(queryClient, 'c1');
    const ks = keys();
    expect(ks).toContainEqual(['customers', 'list']);
    expect(ks).toContainEqual(['customers', 'search']);
    expect(ks).toContainEqual(['customers', 'detail', 'c1']);
  });
});

describe('invalidateRequestCaches', () => {
  it('refreshes request feeds without touching unrelated details', async () => {
    await invalidateRequestCaches(queryClient);
    const ks = keys();
    expect(ks.some((k) => k[0] === 'requests')).toBe(true);
    expect(ks.some((k) => k[1] === 'detail')).toBe(false);
  });

  it('adds the exact request detail when known', async () => {
    await invalidateRequestCaches(queryClient, 'r1');
    expect(keys()).toContainEqual(['requests', 'detail', 'r1']);
  });
});
