import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SearchFilters } from '../search-options';

const storage = vi.hoisted(() => {
  const store = new Map<string, unknown>();
  return {
    store,
    readPublicCache: vi.fn(async (key: string) => (store.has(key) ? store.get(key) : null)),
    writePublicCache: vi.fn(async (key: string, value: unknown) => { store.set(key, value); }),
    deletePublicCacheEntry: vi.fn(async (key: string) => { store.delete(key); }),
  };
});

vi.mock('@/storage/public-cache', () => ({
  readPublicCache: storage.readPublicCache,
  writePublicCache: storage.writePublicCache,
  deletePublicCacheEntry: storage.deletePublicCacheEntry,
}));

const baseFilters: SearchFilters = {
  query: 'سيارة',
  type: 'all',
  sort: 'relevance',
  city: '',
  categoryId: '',
  minPrice: '',
  maxPrice: '',
  condition: '',
};

async function loadModule() {
  return import('../recent-searches');
}

beforeEach(() => {
  vi.resetModules();
  storage.store.clear();
  storage.readPublicCache.mockClear();
  storage.writePublicCache.mockClear();
  storage.deletePublicCacheEntry.mockClear();
});

describe('recent-searches', () => {
  it('أول تسجيل في الجلسة لا يطغى على السجل المحفوظ (قراءة قبل الدمج)', async () => {
    const seeded = [
      { filters: { ...baseFilters, query: 'شقة' }, searchedAt: 1000 },
      { filters: { ...baseFilters, query: 'أثاث' }, searchedAt: 900 },
    ];
    storage.store.set('recent-searches:v1', seeded);

    // جلسة جديدة: الوحدة حديثة (memoryEntries = null) والتسجيل يسبق أي قراءة.
    const mod = await loadModule();
    await mod.recordRecentSearch(baseFilters);

    const rows = await mod.readRecentSearches();
    const queries = rows.map((row) => row.filters.query);
    expect(queries).toEqual(['سيارة', 'شقة', 'أثاث']);
  });

  it('يزيل التكرار لنفس مجموعة الفلاتر ويقدّم الأحدث', async () => {
    const mod = await loadModule();
    await mod.recordRecentSearch({ ...baseFilters, query: 'قديم' });
    await mod.recordRecentSearch(baseFilters);
    await mod.recordRecentSearch({ ...baseFilters, query: 'قديم' });

    const rows = await mod.readRecentSearches();
    expect(rows.map((row) => row.filters.query)).toEqual(['قديم', 'سيارة']);
  });

  it('يبقي الحد الأقصى 8 عناصر', async () => {
    const mod = await loadModule();
    for (let i = 0; i < 12; i += 1) {
      await mod.recordRecentSearch({ ...baseFilters, query: `بحث-${i}` });
    }
    const rows = await mod.readRecentSearches();
    expect(rows).toHaveLength(8);
    expect(rows[0]?.filters.query).toBe('بحث-11');
  });

  it('يتجاهل مدخلات غير صالحة ويتعامل مع سجل تالف', async () => {
    const mod = await loadModule();
    await mod.recordRecentSearch(null as unknown as SearchFilters);
    expect(await mod.readRecentSearches()).toEqual([]);

    storage.store.set('recent-searches:v1', [{ nope: true }, { filters: baseFilters, searchedAt: 5 }]);
    vi.resetModules();
    const fresh = await loadModule();
    const rows = await fresh.readRecentSearches();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.filters.query).toBe('سيارة');
  });

  it('مسح السجل يفرّغ الذاكرة والتخزين', async () => {
    const mod = await loadModule();
    await mod.recordRecentSearch(baseFilters);
    await mod.clearRecentSearches();
    expect(await mod.readRecentSearches()).toEqual([]);
    expect(storage.store.has('recent-searches:v1')).toBe(false);
  });
});
