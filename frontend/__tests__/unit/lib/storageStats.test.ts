/**
 * __tests__/unit/lib/storageStats.test.ts
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const listCatalogDownloads = vi.hoisted(() => vi.fn());
vi.mock('@/lib/downloadStorage', () => ({ listCatalogDownloads }));

const listAdDrafts = vi.hoisted(() => vi.fn());
vi.mock('@/lib/offlineAdDrafts', () => ({ listAdDrafts }));

const getStorageEstimate = vi.hoisted(() => vi.fn());
vi.mock('@/lib/offlineStoragePressure', () => ({ getStorageEstimate }));

import {
  collectStorageStats,
  clearCacheByName,
  clearAllMarketCaches,
  clearBrowsableCaches,
  formatStorageBytes,
} from '@/lib/storageStats';

type FakeCache = { keys: () => Promise<unknown[]>; match: (req: unknown) => Promise<unknown> };

const fakeCaches = (store: Record<string, Array<{ size: number } | null>>) => {
  const deleted: string[] = [];
  const open = vi.fn(async (name: string): Promise<FakeCache> => {
    const entries = store[name] ?? [];
    return {
      keys: async () => entries.map((_, i) => `req-${i}`),
      match: async (req) => {
        const idx = Number(String(req).split('-')[1]);
        const entry = entries[idx];
        if (entry == null) return null;
        return { clone: () => ({ blob: async () => ({ size: entry.size }) }) };
      },
    };
  });
  const api = {
    open,
    keys: vi.fn(async () => Object.keys(store)),
    delete: vi.fn(async (name: string) => {
      deleted.push(name);
      return true;
    }),
    deleted,
  };
  vi.stubGlobal('caches', api);
  return api;
};

describe('collectStorageStats', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listCatalogDownloads.mockReturnValue([]);
    listAdDrafts.mockResolvedValue([]);
    getStorageEstimate.mockResolvedValue({ quotaBytes: 1000, usageBytes: 400, pressure: 'ok' });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('reports unsupported without the caches API', async () => {
    vi.stubGlobal('caches', undefined);
    const stats = await collectStorageStats('u1');
    expect(stats.supported).toBe(false);
    expect(stats.caches).toEqual([]);
    expect(stats.pressure).toBe('unknown');
  });

  it('measures only market-* caches, labels them and sorts by bytes desc', async () => {
    fakeCaches({
      'market-images-v3': [{ size: 500 }, { size: 500 }],
      'market-static-v3': [{ size: 100 }],
      'other-cache': [{ size: 9999 }],
    });
    const stats = await collectStorageStats('u1');
    expect(stats.supported).toBe(true);
    expect(stats.caches.map((c) => c.name)).toEqual(['market-images-v3', 'market-static-v3']);
    expect(stats.caches[0]).toMatchObject({ label: 'الصور', entries: 2, bytes: 1000, clearable: true });
    expect(stats.caches[1]!.label).toBe('صفحات وأصول التطبيق');
    expect(stats.totalBytes).toBe(1100);
    expect(stats.totalEntries).toBe(3);
    expect(stats.quotaBytes).toBe(1000);
    expect(stats.pressure).toBe('ok');
  });

  it('uses the exact saved-ads label and the raw name for unknown buckets', async () => {
    fakeCaches({ 'market-saved-ads': [], 'market-mystery-v9': [] });
    const stats = await collectStorageStats();
    const labels = Object.fromEntries(stats.caches.map((c) => [c.name, c.label]));
    expect(labels['market-saved-ads']).toBe('إعلانات محفوظة دون اتصال');
    expect(labels['market-mystery-v9']).toBe('market-mystery-v9');
  });

  it('folds catalog downloads and the current user’s drafts into the totals', async () => {
    fakeCaches({ 'market-api-v1': [{ size: 10 }] });
    listCatalogDownloads.mockReturnValue([{ sizeBytes: 200 }, { sizeBytes: 50 }]);
    listAdDrafts.mockResolvedValue([
      { status: 'pending_sync' },
      { status: 'failed' },
      { status: 'synced' },
    ]);
    const stats = await collectStorageStats('user-9');
    expect(listAdDrafts).toHaveBeenCalledWith('user-9');
    expect(stats.extras).toEqual({
      catalogDownloads: 2, catalogBytes: 250, offlineDrafts: 3, pendingDrafts: 2,
    });
    expect(stats.totalBytes).toBe(260);
    expect(stats.totalEntries).toBe(1 + 2 + 3);
  });

  it('survives catalog and draft failures with zeroed extras', async () => {
    fakeCaches({});
    listCatalogDownloads.mockImplementation(() => {
      throw new Error('idb down');
    });
    listAdDrafts.mockRejectedValue(new Error('idb down'));
    const stats = await collectStorageStats();
    expect(stats.extras).toEqual({
      catalogDownloads: 0, catalogBytes: 0, offlineDrafts: 0, pendingDrafts: 0,
    });
  });

  it('tolerates entries that fail to measure and null matches', async () => {
    fakeCaches({ 'market-static-v1': [null, { size: 30 }] });
    const stats = await collectStorageStats();
    const stat = stats.caches.find((c) => c.name === 'market-static-v1');
    // entries that return null from match() contribute no bytes
    expect(stat!.bytes).toBe(30);
    expect(stat!.entries).toBe(2);
  });

  it('returns zeros for a cache that cannot be opened', async () => {
    const api = fakeCaches({ 'market-static-v1': [{ size: 10 }] });
    api.open.mockRejectedValue(new Error('cache gone'));
    const stats = await collectStorageStats();
    expect(stats.caches[0]).toMatchObject({ entries: 0, bytes: 0 });
  });
});

describe('cache clearing', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('deletes a single cache by name', async () => {
    const api = fakeCaches({ 'market-static-v1': [] });
    await clearCacheByName('market-static-v1');
    expect(api.deleted).toEqual(['market-static-v1']);
  });

  it('clears only market-* caches', async () => {
    const api = fakeCaches({ 'market-a': [], 'market-b': [], 'workbox-precache': [] });
    await clearAllMarketCaches();
    expect(api.deleted.sort()).toEqual(['market-a', 'market-b']);
  });

  it('keeps market-saved-ads when clearing browsable caches', async () => {
    const api = fakeCaches({ 'market-a': [], 'market-saved-ads': [] });
    await clearBrowsableCaches();
    expect(api.deleted).toEqual(['market-a']);
  });

  it('is a no-op without the caches API', async () => {
    vi.stubGlobal('caches', undefined);
    await expect(clearAllMarketCaches()).resolves.toBeUndefined();
    await expect(clearBrowsableCaches()).resolves.toBeUndefined();
    await expect(clearCacheByName('x')).resolves.toBeUndefined();
  });
});

describe('formatStorageBytes', () => {
  it('formats zero and invalid input as 0 bytes', () => {
    expect(formatStorageBytes(0)).toBe('0 بايت');
    expect(formatStorageBytes(-5)).toBe('0 بايت');
    expect(formatStorageBytes(NaN)).toBe('0 بايت');
  });

  it('scales through the Arabic unit ladder', () => {
    expect(formatStorageBytes(512)).toBe('512 بايت');
    expect(formatStorageBytes(2048)).toBe('2 ك.ب');
    expect(formatStorageBytes(5 * 1024 * 1024)).toBe('5.0 م.ب');
    expect(formatStorageBytes(3 * 1024 ** 3)).toBe('3.0 ج.ب');
  });
});
