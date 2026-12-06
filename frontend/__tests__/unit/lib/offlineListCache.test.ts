/**
 * __tests__/unit/lib/offlineListCache.test.ts
 * Bounded offline list slots over the cache envelope: key naming, maxItems
 * truncation, user scoping passthrough, known-key registry and mass clear.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const envelope = vi.hoisted(() => ({
  saveOfflineEnvelope: vi.fn(),
  getOfflineEnvelope: vi.fn(),
  clearOfflineEnvelope: vi.fn(),
}));
vi.mock('@/lib/offlineCacheEnvelope', () => envelope);

import {
  saveOfflineList,
  getOfflineList,
  clearOfflineList,
  clearAllOfflineLists,
  OFFLINE_LIST_KEYS,
  OFFLINE_LIST_LIMITS,
} from '@/lib/offlineListCache';

beforeEach(() => vi.clearAllMocks());

describe('saveOfflineList', () => {
  it('writes under the offline-list: key with the items field', () => {
    saveOfflineList('my-ads', [{ id: 1 }], 10, 'u1');
    expect(envelope.saveOfflineEnvelope).toHaveBeenCalledWith(
      'offline-list:my-ads', 'items', [{ id: 1 }], 'u1',
    );
  });

  it('truncates to maxItems', () => {
    const items = Array.from({ length: 25 }, (_, i) => i);
    saveOfflineList('activity', items, 10);
    expect(envelope.saveOfflineEnvelope.mock.calls[0][2]).toHaveLength(10);
    expect(envelope.saveOfflineEnvelope.mock.calls[0][2][9]).toBe(9);
  });

  it('defaults the user scope to undefined', () => {
    saveOfflineList('categories', [], 5);
    expect(envelope.saveOfflineEnvelope.mock.calls[0][3]).toBeUndefined();
  });
});

describe('getOfflineList', () => {
  it('reads the matching slot and forwards the user scope', () => {
    envelope.getOfflineEnvelope.mockReturnValue({ items: [1, 2], savedAt: '2026-06-01', userId: 'u1' });
    const result = getOfflineList('my-ads', 'u1');
    expect(envelope.getOfflineEnvelope).toHaveBeenCalledWith('offline-list:my-ads', 'items', [], 'u1');
    expect(result?.items).toEqual([1, 2]);
  });

  it('returns null when nothing was saved', () => {
    envelope.getOfflineEnvelope.mockReturnValue(null);
    expect(getOfflineList('my-ads')).toBeNull();
  });
});

describe('clearing', () => {
  it('clears one slot by name', () => {
    clearOfflineList('activity');
    expect(envelope.clearOfflineEnvelope).toHaveBeenCalledWith('offline-list:activity');
  });

  it('clearAllOfflineLists covers every registered key exactly once', () => {
    clearAllOfflineLists();
    const names = Object.values(OFFLINE_LIST_KEYS);
    expect(envelope.clearOfflineEnvelope).toHaveBeenCalledTimes(names.length);
    for (const name of names) {
      expect(envelope.clearOfflineEnvelope).toHaveBeenCalledWith(`offline-list:${name}`);
    }
  });
});

describe('registries', () => {
  it('has unique slot names', () => {
    const names = Object.values(OFFLINE_LIST_KEYS);
    expect(new Set(names).size).toBe(names.length);
  });

  it('has a positive limit for every registered key', () => {
    for (const key of Object.keys(OFFLINE_LIST_KEYS) as Array<keyof typeof OFFLINE_LIST_KEYS>) {
      expect(OFFLINE_LIST_LIMITS[key]).toBeGreaterThan(0);
    }
  });

  it('keeps homepage sections small and grid snapshots bounded', () => {
    expect(OFFLINE_LIST_LIMITS.homeProducts).toBe(8);
    expect(OFFLINE_LIST_LIMITS.homeStores).toBe(6);
    expect(OFFLINE_LIST_LIMITS.productsGridBrowse).toBe(16);
    expect(OFFLINE_LIST_LIMITS.adsGridBrowse).toBe(16);
  });
});
