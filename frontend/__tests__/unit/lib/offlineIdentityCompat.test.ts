import { describe, expect, it } from 'vitest';
import {
  getOfflineQueryDataBytes,
  isValidOfflineQueryCacheEntry,
  mergePersistedQueries,
  selectPersistableQueries,
} from '@/lib/offlineQueryCache';
import { getOfflineBrowseSnapshot, saveOfflineBrowseSnapshot } from '@/lib/offlineBrowseSnapshots';

/**
 * F6: offline layers share stableSerialize. Entries persisted BEFORE the change used an id where
 * `undefined` filter values were serialized as null; those must stay readable (no silent data loss).
 */
describe('offline identity unification (F6)', () => {
  const now = 1_800_000_000_000;
  const queryKey = ['ads', 'infinite', 'browse', { city: 'gaza', pageSize: 24, q: undefined }];
  const data = [{ id: 'public-ad' }];
  const legacyId = '["ads","infinite","browse",{"city":"gaza","pageSize":24,"q":null}]';
  const canonicalId = '["ads","infinite","browse",{"city":"gaza","pageSize":24}]';
  const legacyEntry = () => ({
    id: legacyId,
    queryKey,
    data,
    dataUpdatedAt: now,
    savedAt: now,
    bytes: getOfflineQueryDataBytes(data) as number,
  });

  it('writes new entries under the canonical id (undefined filters dropped)', () => {
    const rows = selectPersistableQueries([{ queryKey, state: { data, dataUpdatedAt: now } }], now);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.id).toBe(canonicalId);
  });

  it('still accepts an entry persisted with the legacy id', () => {
    expect(isValidOfflineQueryCacheEntry(legacyEntry(), now)).toBe(true);
  });

  it('rejects an entry whose id matches neither identity', () => {
    expect(isValidOfflineQueryCacheEntry({ ...legacyEntry(), id: '["ads","other"]' }, now)).toBe(false);
  });

  it('replaces a legacy-id record with the in-memory canonical one instead of duplicating it', () => {
    const selected = selectPersistableQueries([{ queryKey, state: { data, dataUpdatedAt: now + 1000 } }], now + 1000);
    const merged = mergePersistedQueries([legacyEntry()], selected, now + 1000);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.id).toBe(canonicalId);
  });

  it('keeps a legacy-id record that is not in memory', () => {
    const merged = mergePersistedQueries([legacyEntry()], [], now);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.id).toBe(legacyId);
  });

  it('browse snapshots treat params with and without undefined values as the same query', () => {
    window.localStorage.clear();
    saveOfflineBrowseSnapshot('ads', { city: 'gaza', q: undefined, page: 1 }, [{ id: 'a' }]);
    expect(getOfflineBrowseSnapshot('ads', { page: 1, city: 'gaza' })?.items).toEqual([{ id: 'a' }]);
  });
});
