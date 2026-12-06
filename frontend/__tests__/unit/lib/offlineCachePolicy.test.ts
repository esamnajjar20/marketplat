/**
 * __tests__/unit/lib/offlineCachePolicy.test.ts
 * The whitelist guard for offline list-cache writes and the cache-name
 * constants the service worker relies on.
 */
import { describe, it, expect } from 'vitest';
import {
  isUnfilteredFirstPage,
  OFFLINE_DATA_LIMITS,
  SW_CACHE_LIMITS,
  UNVERSIONED_CACHES,
  VERSIONED_CACHE_PREFIXES,
} from '@/lib/offlineCachePolicy';

describe('isUnfilteredFirstPage', () => {
  it('is true for missing params', () => {
    expect(isUnfilteredFirstPage(undefined)).toBe(true);
  });

  it('is true for an empty object and for page 1', () => {
    expect(isUnfilteredFirstPage({})).toBe(true);
    expect(isUnfilteredFirstPage({ page: 1 })).toBe(true);
    expect(isUnfilteredFirstPage({ page: 1, limit: 20 })).toBe(true);
  });

  it('is false for any page beyond the first', () => {
    expect(isUnfilteredFirstPage({ page: 2 })).toBe(false);
    expect(isUnfilteredFirstPage({ page: 10, limit: 20 })).toBe(false);
  });

  it('is false when any unknown field carries a value (fail-safe direction)', () => {
    expect(isUnfilteredFirstPage({ page: 1, city: 'غزة' })).toBe(false);
    expect(isUnfilteredFirstPage({ categoryId: 'c1' })).toBe(false);
    expect(isUnfilteredFirstPage({ page: 1, minPrice: 100 })).toBe(false);
    expect(isUnfilteredFirstPage({ page: 1, futureFilterAddedLater: true })).toBe(false);
  });

  it('ignores undefined, null and blank-string values', () => {
    expect(isUnfilteredFirstPage({ page: 1, city: undefined })).toBe(true);
    expect(isUnfilteredFirstPage({ page: 1, city: null })).toBe(true);
    expect(isUnfilteredFirstPage({ page: 1, q: '   ' })).toBe(true);
  });

  it('treats zero and false as real filter values', () => {
    expect(isUnfilteredFirstPage({ minPrice: 0 })).toBe(false);
    expect(isUnfilteredFirstPage({ inStock: false })).toBe(false);
  });

  it('honors caller-declared non-filter fields such as sorting', () => {
    const params = { page: 1, sortBy: 'newest', sortOrder: 'desc' };
    expect(isUnfilteredFirstPage(params)).toBe(false);
    expect(isUnfilteredFirstPage(params, { nonFilterFields: ['sortBy', 'sortOrder'] })).toBe(true);
    expect(
      isUnfilteredFirstPage({ ...params, q: 'بحث' }, { nonFilterFields: ['sortBy', 'sortOrder'] }),
    ).toBe(false);
  });
});

describe('cache policy constants', () => {
  it('exposes positive offline list limits', () => {
    for (const value of Object.values(OFFLINE_DATA_LIMITS)) {
      expect(typeof value).toBe('number');
      expect(value).toBeGreaterThan(0);
    }
  });

  it('exposes positive service-worker cache limits', () => {
    for (const value of Object.values(SW_CACHE_LIMITS)) {
      expect(typeof value).toBe('number');
      expect(value).toBeGreaterThan(0);
    }
  });

  it('keeps saved-ads and auto-read caches unversioned so SW updates preserve them', () => {
    expect(UNVERSIONED_CACHES).toContain('market-saved-ads');
    expect(UNVERSIONED_CACHES).toContain('market-auto-read-ads');
  });

  it('never overlaps versioned prefixes with unversioned cache names', () => {
    for (const name of UNVERSIONED_CACHES) {
      for (const prefix of VERSIONED_CACHE_PREFIXES) {
        expect(name.startsWith(prefix)).toBe(false);
      }
    }
  });
});
