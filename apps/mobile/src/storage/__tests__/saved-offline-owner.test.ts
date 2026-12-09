import { beforeEach, describe, expect, it, vi } from 'vitest';

const mock = vi.hoisted(async () => {
  const { createSqliteMock } = await import('./helpers/sqlite-mock');
  return createSqliteMock();
});

vi.mock('expo-sqlite', async () => await mock);
vi.mock('@/storage/encrypted-database', async () => ({
  openEncryptedDatabaseAsync: async () => (await mock).openDatabaseAsync('saved-offline-owner.db'),
}));
vi.mock('@/storage/public-image-cache', () => ({
  cachePublicImages: async () => [],
  filterAvailablePublicImageUris: async () => [],
  prunePublicImageCache: async () => undefined,
}));

async function load() {
  vi.resetModules();
  return await import('@/storage/saved-offline');
}

beforeEach(async () => {
  (await mock)._reset();
});

describe('saved offline resources are per account', () => {
  it('keeps each account list separate on the same device', async () => {
    const s = await load();
    await s.saveOfflineResource('u1', { id: 'a1', kind: 'ad', title: 'One', payload: {} });
    await s.saveOfflineResource('u2', { id: 'a2', kind: 'ad', title: 'Two', payload: {} });
    expect((await s.listSavedOfflineResources('u1')).map((r) => r.id)).toEqual(['a1']);
    expect((await s.listSavedOfflineResources('u2')).map((r) => r.id)).toEqual(['a2']);
    expect(await s.isSavedOfflineResource('u2', 'ad', 'a1')).toBe(false);
  });

  it('allows the same item for two accounts and removes only the caller row', async () => {
    const s = await load();
    await s.saveOfflineResource('u1', { id: 'x', kind: 'product', title: 'P', payload: {} });
    await s.saveOfflineResource('u2', { id: 'x', kind: 'product', title: 'P', payload: {} });
    await s.removeSavedOfflineResource('u1', 'product', 'x');
    expect(await s.isSavedOfflineResource('u1', 'product', 'x')).toBe(false);
    expect(await s.isSavedOfflineResource('u2', 'product', 'x')).toBe(true);
  });

  it('migrates the old shared table and gives its rows to the first account only', async () => {
    const db = await (await mock).openDatabaseAsync('saved-offline-owner.db');
    await db.execAsync(`CREATE TABLE saved_offline_resources (
      id TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('ad','product','store')), title TEXT NOT NULL,
      payload_json TEXT NOT NULL, saved_at INTEGER NOT NULL, PRIMARY KEY (kind, id));
      INSERT INTO saved_offline_resources VALUES ('old1','ad','Old','{}',1);`);
    const s = await load();
    expect((await s.listSavedOfflineResources('u1')).map((r) => r.id)).toEqual(['old1']);
    expect(await s.listSavedOfflineResources('u2')).toEqual([]);
  });

  it('guests do not claim legacy rows', async () => {
    const db = await (await mock).openDatabaseAsync('saved-offline-owner.db');
    await db.execAsync(`CREATE TABLE saved_offline_resources (
      id TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('ad','product','store')), title TEXT NOT NULL,
      payload_json TEXT NOT NULL, saved_at INTEGER NOT NULL, PRIMARY KEY (kind, id));
      INSERT INTO saved_offline_resources VALUES ('old1','ad','Old','{}',1);`);
    const s = await load();
    expect(await s.listSavedOfflineResources(s.savedOfflineOwner(null))).toEqual([]);
    expect((await s.listSavedOfflineResources('u1')).map((r) => r.id)).toEqual(['old1']);
  });
});
