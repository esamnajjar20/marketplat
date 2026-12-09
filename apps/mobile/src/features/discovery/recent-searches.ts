import type { SearchFilters } from '@/features/discovery/search-options';
import { readPublicCache, writePublicCache, deletePublicCacheEntry } from '@/storage/public-cache';

/**
 * سجل «عمليات البحث الأخيرة»: يغذّي حالة البحث الفارغة حتى يعيد المستخدم بحثًا سابقًا بنقرة
 * (نمط OLX / Facebook Marketplace). يُخزَّن في الكاش العام مع نسخة ذاكرة للجلسة عند تعذّر التخزين.
 */
export type RecentSearch = { filters: SearchFilters; searchedAt: number };

const CACHE_KEY = 'recent-searches:v1';
const MAX_ENTRIES = 8;

let memoryEntries: RecentSearch[] | null = null;

function isValidFilters(value: unknown): value is SearchFilters {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<SearchFilters>;
  return (
    typeof candidate.query === 'string' &&
    typeof candidate.type === 'string' &&
    typeof candidate.sort === 'string' &&
    typeof candidate.city === 'string' &&
    typeof candidate.categoryId === 'string' &&
    typeof candidate.minPrice === 'string' &&
    typeof candidate.maxPrice === 'string' &&
    typeof candidate.condition === 'string'
  );
}

function isRecentSearch(value: unknown): value is RecentSearch {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<RecentSearch>;
  return typeof candidate.searchedAt === 'number' && isValidFilters(candidate.filters);
}

/** يسجّل بحثًا ناجح الإرسال: الأحدث أولًا، بدون تكرار لنفس مجموعة الفلاتر، بحد أقصى MAX_ENTRIES. */
export async function recordRecentSearch(filters: SearchFilters): Promise<void> {
  if (!filters || typeof filters !== 'object') return;
  // نسخة الذاكرة تبدأ فارغة كل جلسة: بدون هذه القراءة يُبنى الدمج على قائمة
  // فارغة، فيكتب أول بحث في الجلسة عنصرًا واحدًا فوق السجل المحفوظ كله.
  // يحدث فعليًا عند فتح الشاشة بمعايير جاهزة (?q=…) إذ يُسجَّل البحث التلقائي
  // قبل أن تكتمل قراءة useFocusEffect غير المتزامنة.
  if (memoryEntries === null) await readRecentSearches();
  const key = JSON.stringify(filters);
  const base = memoryEntries ?? [];
  const next: RecentSearch[] = [
    { filters, searchedAt: Date.now() },
    ...base.filter((item) => JSON.stringify(item.filters) !== key),
  ].slice(0, MAX_ENTRIES);
  memoryEntries = next;
  try {
    await writePublicCache(CACHE_KEY, next);
  } catch {
    // التخزين الدائم اختياري؛ تبقى النسخة في الذاكرة للجلسة الحالية.
  }
}

export async function readRecentSearches(): Promise<RecentSearch[]> {
  try {
    const cached = await readPublicCache<unknown>(CACHE_KEY);
    if (Array.isArray(cached)) {
      const valid = cached.filter(isRecentSearch).slice(0, MAX_ENTRIES);
      memoryEntries = valid;
      return valid;
    }
  } catch {
    // SQLite غير متاح هنا؛ نكمل بنسخة الذاكرة.
  }
  return memoryEntries ?? [];
}

export async function clearRecentSearches(): Promise<void> {
  memoryEntries = [];
  try {
    await deletePublicCacheEntry(CACHE_KEY);
  } catch {
    // لا شيء لحذفه إن تعذّر التخزين.
  }
}
