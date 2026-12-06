/**
 * __tests__/unit/lib/offlineAutoRead.storage.test.ts
 * Regression for AUTOREAD-KEY-PREFIX-01 against the REAL localStore
 * (unlike offlineAutoRead.test.ts, which mocks it prefix-free): the index
 * must live at 'marketplat:auto-read-ads' — the key authCleanup's logout
 * path documents — and logout clearing must actually remove it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Ad } from '@/types/ad.types';

vi.mock('@/lib/cloudinary', () => ({
  getThumbnailUrl: (url: string, w: number, h: number) => `thumb:${url}:${w}x${h}`,
}));

class FakeCache {
  store = new Map<string, Response>();
  async put(url: string, res: Response) { this.store.set(String(url), res); }
  async delete(url: string) { return this.store.delete(String(url)); }
}
let fakeCache: FakeCache;
const cachesDelete = vi.fn();
const fetchMock = vi.fn();

const REAL_INDEX_KEY = 'marketplat:auto-read-ads';

const okJson = () =>
  new Response(JSON.stringify({ data: {} }), { status: 200, headers: { 'content-type': 'application/json' } });

type Mod = typeof import('@/lib/offlineAutoRead');
const fresh = async (): Promise<Mod> => {
  vi.resetModules();
  return import('@/lib/offlineAutoRead');
};

beforeEach(() => {
  localStorage.clear();
  fakeCache = new FakeCache();
  cachesDelete.mockReset().mockResolvedValue(true);
  vi.stubGlobal('caches', { open: vi.fn(async () => fakeCache), delete: cachesDelete });
  fetchMock.mockReset().mockResolvedValue(okJson());
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('auto-read index real storage key', () => {
  it('stores the visited-ad index under marketplat:auto-read-ads (single prefix)', async () => {
    const mod = await fresh();
    await mod.autoSaveVisitedAd({ id: 'a1', title: 'إعلان', images: [] } as unknown as Ad, 'u1');
    const raw = localStorage.getItem(REAL_INDEX_KEY);
    expect(raw).not.toBeNull();
    const entries = JSON.parse(raw!) as Array<{ id: string }>;
    expect(entries.map((e) => e.id)).toContain('a1');
    // And never under the old double-prefixed key.
    expect(localStorage.getItem('marketplat:marketplat:auto-read-ads')).toBeNull();
  });

  it('clearAutoReadCache removes the real index key — logout actually wipes it', async () => {
    const mod = await fresh();
    await mod.autoSaveVisitedAd({ id: 'a2', title: 'إعلان', images: [] } as unknown as Ad, 'u1');
    expect(localStorage.getItem(REAL_INDEX_KEY)).not.toBeNull();
    await mod.clearAutoReadCache();
    expect(localStorage.getItem(REAL_INDEX_KEY)).toBeNull();
    expect(mod.listAutoReadAds()).toEqual([]);
    expect(cachesDelete).toHaveBeenCalledWith('market-auto-read-ads');
  });
});
