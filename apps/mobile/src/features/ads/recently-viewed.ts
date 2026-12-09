import type { AdDetail } from './ads.api';
import { readPublicCache, writePublicCache } from '@/storage/public-cache';

/**
 * سجل «شوهد مؤخرًا»: آخر إعلانات فتحها المستخدم، يغذّي قسم «واصل التصفح» في الرئيسية.
 * يُخزَّن في الكاش العام (SQLite على الأجهزة) مع نسخة في الذاكرة كاحتياط للجلسة الحالية
 * عندما لا يتوفر التخزين الدائم (مثل بيئة الويب).
 */
export type RecentlyViewedAd = {
  id: string;
  title: string;
  price: AdDetail['price'];
  image: string | null;
  city: string;
  viewedAt: number;
};

const CACHE_KEY = 'recently-viewed:v1';
const MAX_ENTRIES = 12;

let memoryEntries: RecentlyViewedAd[] | null = null;

function isRecentlyViewedEntry(value: unknown): value is RecentlyViewedAd {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<RecentlyViewedAd>;
  return typeof candidate.id === 'string' && typeof candidate.title === 'string' && typeof candidate.viewedAt === 'number';
}

/** يسجّل فتح إعلان ويقدّمه لأعلى القائمة (بدون تكرار)، ويحتفظ بآخر MAX_ENTRIES عنصرًا. */
export async function recordRecentlyViewedAd(ad: AdDetail): Promise<void> {
  if (!ad || typeof ad.id !== 'string' || !ad.id) return;
  const entry: RecentlyViewedAd = {
    id: ad.id,
    title: typeof ad.title === 'string' ? ad.title : '',
    price: ad.price ?? null,
    image: Array.isArray(ad.images) ? ad.images.find((uri) => typeof uri === 'string' && uri.length > 0) ?? null : null,
    city: typeof ad.city === 'string' ? ad.city : '',
    viewedAt: Date.now(),
  };
  // بعد بدء بارد تكون memoryEntries فارغة؛ نحمّل السجل المحفوظ أولًا حتى لا نستبدله بإعلان واحد.
  const base = memoryEntries ?? await readRecentlyViewedAds();
  const next = [entry, ...base.filter((item) => item.id !== ad.id)].slice(0, MAX_ENTRIES);
  memoryEntries = next;
  try {
    await writePublicCache(CACHE_KEY, next);
  } catch {
    // التخزين الدائم اختياري؛ تبقى النسخة في الذاكرة للجلسة الحالية.
  }
}

/** يقرأ السجل: الكاش الدائم أولًا، ثم نسخة الذاكرة عند تعذّر التخزين (ويب/جلسة واحدة). */
export async function readRecentlyViewedAds(): Promise<RecentlyViewedAd[]> {
  try {
    const cached = await readPublicCache<unknown>(CACHE_KEY);
    if (Array.isArray(cached)) {
      const valid = cached.filter(isRecentlyViewedEntry).slice(0, MAX_ENTRIES);
      memoryEntries = valid;
      return valid;
    }
  } catch {
    // SQLite غير متاح هنا؛ نكمل بنسخة الذاكرة.
  }
  return memoryEntries ?? [];
}
