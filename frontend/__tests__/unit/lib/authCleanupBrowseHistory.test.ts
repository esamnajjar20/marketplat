import { beforeEach, describe, expect, it } from 'vitest';
import { clearBrowseHistoryLocalStores } from '@/lib/authCleanupStores';
import { getOfflineBrowseSnapshot, saveOfflineBrowseSnapshot } from '@/lib/offlineBrowseSnapshots';

/** Logout must drop search-result snapshots (they contain the user's `q`) on a shared device. */
describe('clearBrowseHistoryLocalStores', () => {
  beforeEach(() => localStorage.clear());

  it('removes ad and product browse snapshots', () => {
    saveOfflineBrowseSnapshot('ads', { mode: 'search', q: 'private query' }, [{ id: 'a1' }]);
    saveOfflineBrowseSnapshot('products', { search: 'private query' }, [{ id: 'p1' }]);
    expect(getOfflineBrowseSnapshot('ads', { mode: 'search', q: 'private query' })).not.toBeNull();

    clearBrowseHistoryLocalStores();

    expect(getOfflineBrowseSnapshot('ads', { mode: 'search', q: 'private query' })).toBeNull();
    expect(getOfflineBrowseSnapshot('products', { search: 'private query' })).toBeNull();
  });

  it('never throws when nothing is stored', () => {
    expect(() => clearBrowseHistoryLocalStores()).not.toThrow();
  });
});
