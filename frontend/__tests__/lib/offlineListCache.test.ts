/**
 * Unit tests for the bounded offline list cache.
 * Place under: frontend/__tests__/lib/offlineListCache.test.ts
 * Run: npx vitest run __tests__/lib/offlineListCache.test.ts
 */

import { describe, it, expect, beforeEach } from 'vitest';
import {
  saveOfflineList,
  getOfflineList,
  clearOfflineList,
  clearAllOfflineLists,
  OFFLINE_LIST_KEYS,
  OFFLINE_LIST_LIMITS,
} from '@/lib/offlineListCache';

beforeEach(() => {
  window.localStorage.clear();
});

describe('saveOfflineList / getOfflineList', () => {
  it('round-trips items with a savedAt timestamp', () => {
    saveOfflineList('test-list', [{ id: 1 }, { id: 2 }], 10);
    const env = getOfflineList<{ id: number }>('test-list');
    expect(env?.items).toEqual([{ id: 1 }, { id: 2 }]);
    expect(typeof env?.savedAt).toBe('string');
    expect(env?.savedAt).not.toBe('');
  });

  it('returns null for a list that was never saved', () => {
    expect(getOfflineList('missing-list')).toBeNull();
  });

  it('truncates items to maxItems', () => {
    const items = Array.from({ length: 25 }, (_, i) => i);
    saveOfflineList('bounded', items, 10);
    expect(getOfflineList<number>('bounded')?.items).toHaveLength(10);
    expect(getOfflineList<number>('bounded')?.items[9]).toBe(9);
  });

  it('serves owner-scoped data only to the same user', () => {
    saveOfflineList('scoped', ['mine'], 5, 'user-a');
    expect(getOfflineList('scoped', 'user-a')?.items).toEqual(['mine']);
    expect(getOfflineList('scoped', 'user-b')).toBeNull();
  });

  it('fails closed for unscoped legacy entries when a userId is given', () => {
    saveOfflineList('legacy', ['old'], 5);
    expect(getOfflineList('legacy')).not.toBeNull();
    expect(getOfflineList('legacy', 'user-a')).toBeNull();
  });
});

describe('clearOfflineList / clearAllOfflineLists', () => {
  it('clears one list without touching others', () => {
    saveOfflineList('a', [1], 5);
    saveOfflineList('b', [2], 5);
    clearOfflineList('a');
    expect(getOfflineList('a')).toBeNull();
    expect(getOfflineList('b')).not.toBeNull();
  });

  it('clearAllOfflineLists removes every known key', () => {
    for (const name of Object.values(OFFLINE_LIST_KEYS)) {
      saveOfflineList(name, [1], 5);
    }
    clearAllOfflineLists();
    for (const name of Object.values(OFFLINE_LIST_KEYS)) {
      expect(getOfflineList(name)).toBeNull();
    }
  });
});

describe('OFFLINE_LIST_LIMITS invariants', () => {
  it('has a limit for every known list key', () => {
    for (const key of Object.keys(OFFLINE_LIST_KEYS)) {
      expect(OFFLINE_LIST_LIMITS[key as keyof typeof OFFLINE_LIST_LIMITS]).toBeGreaterThan(0);
    }
  });

  it('keeps homepage snapshots small', () => {
    expect(OFFLINE_LIST_LIMITS.homeProducts).toBe(8);
    expect(OFFLINE_LIST_LIMITS.homeStores).toBe(6);
  });

  it('keeps grid browse snapshots at one page', () => {
    expect(OFFLINE_LIST_LIMITS.productsGridBrowse).toBe(16);
    expect(OFFLINE_LIST_LIMITS.adsGridBrowse).toBe(16);
  });
});
