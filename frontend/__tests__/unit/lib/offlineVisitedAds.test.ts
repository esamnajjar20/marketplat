import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Ad } from '@/types/ad.types';

const h = vi.hoisted(() => ({
  store: new Map<string, unknown>(),
  saved: [] as string[],
  cleared: [] as string[],
  saveOk: true,
  localSetOk: true,
}));

vi.mock('@/lib/offlineJsonCache', () => ({
  getOfflineJson: vi.fn((k: string, fb: unknown) => {
    const v = h.store.get(k);
    return v === undefined ? fb : { data: v };
  }),
  saveOfflineJson: vi.fn((k: string, v: unknown) => {
    if (h.saveOk) h.store.set(k, v);
    h.saved.push(k);
    return h.saveOk;
  }),
  clearOfflineJson: vi.fn((k: string) => {
    h.store.delete(k);
    h.cleared.push(k);
  }),
}));

vi.mock('@/lib/localStore', () => ({
  localGet: vi.fn((k: string, fb: unknown) => (h.store.has(k) ? h.store.get(k) : fb)),
  localSet: vi.fn((k: string, v: unknown) => {
    if (h.localSetOk) h.store.set(k, v);
    return h.localSetOk;
  }),
}));

import {
  saveVisitedAd,
  getVisitedAd,
  clearVisitedAds,
} from '@/lib/offlineVisitedAds';

const INDEX_KEY = 'offline-visited-ads:index';
const ad = (id: string, status = 'ACTIVE') => ({ id, status }) as unknown as Ad;
const snap = (id: string, cachedAt = Date.now(), status = 'ACTIVE') => ({
  id,
  cachedAt,
  ad: ad(id, status),
});

beforeEach(() => {
  h.store.clear();
  h.saved = [];
  h.cleared = [];
  h.saveOk = true;
  h.localSetOk = true;
});

describe('saveVisitedAd', () => {
  it('ignores ads without id or with DELETED status', () => {
    saveVisitedAd({} as Ad);
    saveVisitedAd(ad('x', 'DELETED'));
    expect(h.saved).toHaveLength(0);
  });

  it('stores the snapshot and puts the ad first in the index', () => {
    saveVisitedAd(ad('a1'));
    saveVisitedAd(ad('a2'));
    expect(h.store.get('visited-ad:a1')).toMatchObject({ id: 'a1' });
    expect(h.store.get(INDEX_KEY)).toEqual(['a2', 'a1']);
  });

  it('re-saving moves the ad to the front without duplicating', () => {
    saveVisitedAd(ad('a1'));
    saveVisitedAd(ad('a2'));
    saveVisitedAd(ad('a1'));
    expect(h.store.get(INDEX_KEY)).toEqual(['a1', 'a2']);
  });

  it('caps the index at 15 and evicts snapshots beyond it', () => {
    for (let i = 1; i <= 17; i++) saveVisitedAd(ad(`ad${i}`));
    const index = h.store.get(INDEX_KEY) as string[];
    expect(index).toHaveLength(15);
    expect(index[0]).toBe('ad17');
    expect(h.cleared).toContain('visited-ad:ad1');
    expect(h.cleared).toContain('visited-ad:ad2');
    expect(h.store.has('visited-ad:ad1')).toBe(false);
  });

  it('removes the id from the index when the snapshot could not be persisted', () => {
    h.store.set(INDEX_KEY, ['a1']);
    h.saveOk = false;
    saveVisitedAd(ad('a1'));
    expect(h.store.get(INDEX_KEY)).toEqual([]);
  });

  it('keeps the id in the index when a previous valid snapshot still exists', () => {
    saveVisitedAd(ad('a1'));
    h.saveOk = false;
    // existing snapshot is still valid, so index keeps the id
    saveVisitedAd(ad('a1'));
    // second failed save: getOfflineJson returns the valid existing snapshot
    // so it proceeds to update the index
    const index = h.store.get(INDEX_KEY) as string[];
    expect(index).toContain('a1');
  });

  it('rolls back the snapshot when the index write fails for a new ad', () => {
    h.localSetOk = false;
    saveVisitedAd(ad('a9'));
    expect(h.cleared).toContain('visited-ad:a9');
  });
});

describe('getVisitedAd', () => {
  it('returns null for empty id', () => {
    expect(getVisitedAd('')).toBeNull();
  });

  it('returns the ad for a valid snapshot', () => {
    h.store.set('visited-ad:a1', snap('a1'));
    expect(getVisitedAd('a1')).toMatchObject({ id: 'a1' });
  });

  it('rejects snapshots whose id does not match and cleans up', () => {
    h.store.set('visited-ad:a1', snap('a2'));
    h.store.set(INDEX_KEY, ['a1']);
    expect(getVisitedAd('a1')).toBeNull();
    expect(h.cleared).toContain('visited-ad:a1');
    expect(h.store.get(INDEX_KEY)).toEqual([]);
  });

  it('rejects snapshots older than 24h', () => {
    const stale = Date.now() - 25 * 60 * 60 * 1000;
    h.store.set('visited-ad:a1', snap('a1', stale));
    expect(getVisitedAd('a1')).toBeNull();
  });

  it('accepts a small future clock skew but rejects far-future timestamps', () => {
    h.store.set('visited-ad:ok', snap('ok', Date.now() + 30_000));
    expect(getVisitedAd('ok')).not.toBeNull();
    h.store.set('visited-ad:far', snap('far', Date.now() + 120_000));
    expect(getVisitedAd('far')).toBeNull();
  });

  it('returns null for DELETED ads even with a fresh snapshot', () => {
    h.store.set('visited-ad:a1', snap('a1', Date.now(), 'DELETED'));
    expect(getVisitedAd('a1')).toBeNull();
  });
});

describe('clearVisitedAds', () => {
  it('clears every indexed snapshot and resets the index', () => {
    h.store.set(INDEX_KEY, ['a1', 'a2']);
    h.store.set('visited-ad:a1', snap('a1'));
    h.store.set('visited-ad:a2', snap('a2'));
    clearVisitedAds();
    expect(h.cleared).toEqual(expect.arrayContaining(['visited-ad:a1', 'visited-ad:a2']));
    expect(h.store.get(INDEX_KEY)).toEqual([]);
  });
});
