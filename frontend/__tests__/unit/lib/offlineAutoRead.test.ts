/**
 * __tests__/unit/lib/offlineAutoRead.test.ts
 * Auto-read cache of visited ads: index TTL + per-user scoping, Cache Storage
 * writes with X-SW-Cached-At, per-user eviction, write serialization and
 * logout clearing. Caches API and thumbnail URL builder are faked.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Ad } from '@/types/ad.types';

vi.mock('@/lib/cloudinary', () => ({
  getThumbnailUrl: (url: string, w: number, h: number) => `thumb:${url}:${w}x${h}`,
}));
// localStore adds a 'marketplat:' prefix of its own; mock it prefix-free so
// these tests target this module's logic against plain localStorage keys.
vi.mock('@/lib/localStore', () => ({
  localGet: <T,>(key: string, fallback: T): T => {
    try {
      const raw = localStorage.getItem(key);
      return raw == null ? fallback : (JSON.parse(raw) as T);
    } catch {
      return fallback;
    }
  },
  localSet: (key: string, value: unknown): boolean => {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  },
  localRemove: (key: string): void => {
    localStorage.removeItem(key);
  },
}));

class FakeCache {
  store = new Map<string, Response>();
  deleted: string[] = [];
  async put(url: string, res: Response) { this.store.set(String(url), res); }
  async delete(url: string) { this.deleted.push(String(url)); return this.store.delete(String(url)); }
  async match(url: string) { return this.store.get(String(url)); }
}
let fakeCache: FakeCache;
const cachesDelete = vi.fn();

const fetchMock = vi.fn();
const INDEX_KEY = 'auto-read-ads';
const LEGACY_INDEX_KEY = 'marketplat:marketplat:auto-read-ads';

const okJson = () =>
  new Response(JSON.stringify({ data: { id: 'ad' } }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

const adOf = (id: string, withImage = true): Ad =>
  ({ id, title: `إعلان ${id}`, images: withImage ? [`img-${id}`] : [] }) as unknown as Ad;

type Mod = typeof import('@/lib/offlineAutoRead');
const fresh = async (): Promise<Mod> => {
  vi.resetModules();
  return import('@/lib/offlineAutoRead');
};

const seedIndex = (entries: unknown[]) =>
  localStorage.setItem(INDEX_KEY, JSON.stringify(entries));
const readIndex = () => JSON.parse(localStorage.getItem(INDEX_KEY) ?? '[]') as Array<Record<string, unknown>>;
const futureIso = () => new Date(Date.now() + 60_000).toISOString();
const pastIso = () => new Date(Date.now() - 60_000).toISOString();

beforeEach(() => {
  localStorage.clear();
  fakeCache = new FakeCache();
  cachesDelete.mockReset().mockResolvedValue(true);
  vi.stubGlobal('caches', {
    open: vi.fn(async () => fakeCache),
    delete: cachesDelete,
  });
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('listAutoReadAds', () => {
  it('returns an empty list when the index is missing or corrupt', async () => {
    const mod = await fresh();
    expect(mod.listAutoReadAds()).toEqual([]);
    localStorage.setItem(INDEX_KEY, 'not-json');
    expect(mod.listAutoReadAds()).toEqual([]);
  });

  it('drops expired entries and keeps live ones', async () => {
    const mod = await fresh();
    seedIndex([
      { id: 'old', title: 't', savedAt: pastIso(), expiresAt: pastIso(), thumbnail: null },
      { id: 'new', title: 't', savedAt: futureIso(), expiresAt: futureIso(), thumbnail: null },
    ]);
    expect(mod.listAutoReadAds().map((e) => e.id)).toEqual(['new']);
  });

  it('scopes by userId: null user sees only guest entries, signed-in user only theirs', async () => {
    const mod = await fresh();
    seedIndex([
      { id: 'a', userId: 'u1', title: 't', savedAt: futureIso(), expiresAt: futureIso(), thumbnail: null },
      { id: 'b', userId: null, title: 't', savedAt: futureIso(), expiresAt: futureIso(), thumbnail: null },
      { id: 'c', title: 't', savedAt: futureIso(), expiresAt: futureIso(), thumbnail: null },
    ]);
    expect(mod.listAutoReadAds('u1').map((e) => e.id)).toEqual(['a']);
    expect(mod.listAutoReadAds(null).map((e) => e.id)).toEqual(['b', 'c']);
    expect(mod.listAutoReadAds('u2')).toEqual([]);
    expect(mod.listAutoReadAds().map((e) => e.id)).toEqual(['a', 'b', 'c']);
  });
});

describe('legacy key migration', () => {
  it('migrates the double-prefixed index into the current slot and deletes the legacy key', async () => {
    const mod = await fresh();
    localStorage.setItem(LEGACY_INDEX_KEY, JSON.stringify([
      { id: 'old-1', userId: 'u1', title: 'قديم', savedAt: futureIso(), expiresAt: futureIso(), thumbnail: null },
      { id: 'old-2', userId: null, title: 'قديم ٢', savedAt: futureIso(), expiresAt: futureIso(), thumbnail: null },
    ]));
    expect(mod.listAutoReadAds().map((e) => e.id)).toEqual(['old-1', 'old-2']);
    expect(localStorage.getItem(LEGACY_INDEX_KEY)).toBeNull();
    expect(readIndex().map((e) => e.id)).toEqual(['old-1', 'old-2']);
  });

  it('keeps current entries on a same-ad/same-user collision and drops malformed legacy rows', async () => {
    const mod = await fresh();
    seedIndex([{ id: 'a', userId: 'u1', title: 'الجديد', savedAt: futureIso(), expiresAt: futureIso(), thumbnail: null }]);
    localStorage.setItem(LEGACY_INDEX_KEY, JSON.stringify([
      { id: 'a', userId: 'u1', title: 'القديم', savedAt: futureIso(), expiresAt: futureIso(), thumbnail: null },
      { noId: true },
    ]));
    const list = mod.listAutoReadAds('u1');
    expect(list).toHaveLength(1);
    expect(list[0].title).toBe('الجديد');
    expect(localStorage.getItem(LEGACY_INDEX_KEY)).toBeNull();
  });

  it('ignores a corrupt legacy payload', async () => {
    const mod = await fresh();
    localStorage.setItem(LEGACY_INDEX_KEY, 'not-json');
    expect(mod.listAutoReadAds()).toEqual([]);
  });
});

describe('autoSaveVisitedAd', () => {
  it('caches the API response and thumbnail with X-SW-Cached-At and unshifts the index entry', async () => {
    const mod = await fresh();
    fetchMock.mockResolvedValue(okJson());
    await mod.autoSaveVisitedAd(adOf('a1'), 'u1');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const apiUrl = String(fetchMock.mock.calls[0][0]);
    expect(apiUrl).toMatch(/\/ads\/a1$/);
    expect(String(fetchMock.mock.calls[1][0])).toBe('thumb:img-a1:128x128');
    const cachedApi = fakeCache.store.get(apiUrl);
    expect(cachedApi?.headers.get('X-SW-Cached-At')).toMatch(/^\d+$/);
    const cachedThumb = fakeCache.store.get('thumb:img-a1:128x128');
    expect(cachedThumb?.headers.get('X-SW-Cached-At')).toMatch(/^\d+$/);
    const index = readIndex();
    expect(index).toHaveLength(1);
    expect(index[0]).toMatchObject({ id: 'a1', userId: 'u1', title: 'إعلان a1', thumbnail: 'thumb:img-a1:128x128' });
  });

  it('records the visit even when the network is down, without a thumbnail when the ad has no image', async () => {
    const mod = await fresh();
    fetchMock.mockRejectedValue(new TypeError('offline'));
    await mod.autoSaveVisitedAd(adOf('a2', false), null);
    expect(fakeCache.store.size).toBe(0);
    const index = readIndex();
    expect(index).toHaveLength(1);
    expect(index[0]).toMatchObject({ id: 'a2', userId: null, thumbnail: null as unknown as string });
  });

  it('replaces only the same user\'s entry for the same ad', async () => {
    const mod = await fresh();
    fetchMock.mockResolvedValue(okJson());
    await mod.autoSaveVisitedAd(adOf('a3'), 'u1');
    await mod.autoSaveVisitedAd(adOf('a3'), 'u2');
    await mod.autoSaveVisitedAd(adOf('a3'), 'u1');
    const index = readIndex();
    expect(index).toHaveLength(2);
    expect(index[0]).toMatchObject({ id: 'a3', userId: 'u1' });
    expect(index[1]).toMatchObject({ id: 'a3', userId: 'u2' });
  });

  it('caps at 15 entries per user and evicts that user\'s oldest with its cache entries', async () => {
    const mod = await fresh();
    fetchMock.mockResolvedValue(okJson());
    const seeded = Array.from({ length: 15 }, (_, i) => ({
      id: `s${i}`, userId: 'u1', title: 't', savedAt: futureIso(),
      expiresAt: futureIso(), thumbnail: `thumb:img-s${i}:128x128`,
    }));
    seeded.push({ id: 'other', userId: 'u2', title: 't', savedAt: futureIso(), expiresAt: futureIso(), thumbnail: null as unknown as string });
    seedIndex(seeded);
    await mod.autoSaveVisitedAd(adOf('fresh'), 'u1');
    const index = readIndex();
    const mine = index.filter((e) => e.userId === 'u1');
    expect(mine).toHaveLength(15);
    expect(mine[0].id).toBe('fresh');
    // 'fresh' is unshifted to the front, so the oldest (s14) is evicted.
    expect(mine.some((e) => e.id === 's14')).toBe(false);
    expect(mine.some((e) => e.id === 's0')).toBe(true);
    expect(index.some((e) => e.id === 'other')).toBe(true);
    expect(fakeCache.deleted.some((u) => u.endsWith('/ads/s14'))).toBe(true);
    expect(fakeCache.deleted).toContain('thumb:img-s14:128x128');
  });

  it('prunes expired index entries and deletes their cached responses', async () => {
    const mod = await fresh();
    fetchMock.mockResolvedValue(okJson());
    seedIndex([
      { id: 'dead', userId: 'u1', title: 't', savedAt: pastIso(), expiresAt: pastIso(), thumbnail: 'thumb:img-dead:128x128' },
    ]);
    await mod.autoSaveVisitedAd(adOf('live'), 'u1');
    const index = readIndex();
    expect(index.map((e) => e.id)).toEqual(['live']);
    expect(fakeCache.deleted.some((u) => u.endsWith('/ads/dead'))).toBe(true);
    expect(fakeCache.deleted).toContain('thumb:img-dead:128x128');
  });

  it('serializes concurrent saves so no visit is lost from the index', async () => {
    const mod = await fresh();
    // Slow first API response; every other fetch resolves immediately.
    fetchMock.mockImplementationOnce(
      () => new Promise<Response>((resolve) => setTimeout(() => resolve(okJson()), 20)),
    );
    fetchMock.mockResolvedValue(okJson());
    const p1 = mod.autoSaveVisitedAd(adOf('x1'), 'u1');
    const p2 = mod.autoSaveVisitedAd(adOf('x2'), 'u1');
    const p3 = mod.autoSaveVisitedAd(adOf('x3'), 'u1');
    await Promise.all([p1, p2, p3]);
    const ids = readIndex().map((e) => e.id);
    expect(ids).toEqual(expect.arrayContaining(['x1', 'x2', 'x3']));
    expect(ids).toHaveLength(3);
  });

  it('resolves silently when Cache Storage is unavailable', async () => {
    vi.stubGlobal('caches', undefined);
    const mod = await fresh();
    await expect(mod.autoSaveVisitedAd(adOf('a9'), 'u1')).resolves.toBeUndefined();
    expect(readIndex()).toEqual([]);
  });

  it('resolves silently for an ad without an id', async () => {
    const mod = await fresh();
    await expect(mod.autoSaveVisitedAd({ id: '' } as unknown as Ad, 'u1')).resolves.toBeUndefined();
  });
});

describe('clearAutoReadCache', () => {
  it('removes the index key and deletes the whole cache bucket', async () => {
    const mod = await fresh();
    seedIndex([{ id: 'a', title: 't', savedAt: futureIso(), expiresAt: futureIso(), thumbnail: null }]);
    await mod.clearAutoReadCache();
    expect(localStorage.getItem(INDEX_KEY)).toBeNull();
    expect(cachesDelete).toHaveBeenCalledWith('market-auto-read-ads');
  });

  it('also removes an unmigrated legacy double-prefixed slot (logout wipes everything)', async () => {
    const mod = await fresh();
    localStorage.setItem(LEGACY_INDEX_KEY, JSON.stringify([
      { id: 'legacy', title: 't', savedAt: futureIso(), expiresAt: futureIso(), thumbnail: null },
    ]));
    await mod.clearAutoReadCache();
    expect(localStorage.getItem(LEGACY_INDEX_KEY)).toBeNull();
  });

  it('does not throw when storage or caches are unavailable', async () => {
    const mod = await fresh();
    vi.stubGlobal('caches', undefined);
    await expect(mod.clearAutoReadCache()).resolves.toBeUndefined();
  });
});
