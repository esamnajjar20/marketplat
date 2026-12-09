import type { AdListItem } from '@/features/ads/ads.api';

/**
 * صفوف قائمة الرئيسية الخارجية (FlatList).
 * وحدة نقية بلا React/React Native حتى تُختبر في بيئة node.
 *
 * ملاحظة أداء: صف 'adsCarousel' في HOME_LIST_ROWS علامة موضع فقط؛ عند البناء
 * يُستبدل بصفوف 'adsRow' (إعلانان في الصف). قبل ذلك كانت كل الإعلانات تُرسم داخل
 * شبكة View واحدة كخلية FlatList وحيدة فتكبر مع كل صفحة محمّلة وتفقد الـ
 * virtualization؛ أما صفوف adsRow فخلايا مستقلة تُدوَّر مع التمرير.
 */

export type HomeListRow =
  | { type: 'header' }
  | { type: 'recentlyViewed' }
  | { type: 'adsHeader' }
  | { type: 'adsCarousel' }
  | { type: 'adsRow'; pair: AdListItem[] }
  | { type: 'sections' }
  | { type: 'footer' };

export const HOME_GRID_COLUMNS = 2;

export const HOME_LIST_ROWS: HomeListRow[] = [
  { type: 'header' },
  { type: 'recentlyViewed' },
  { type: 'adsHeader' },
  { type: 'adsCarousel' },
  { type: 'footer' },
  { type: 'sections' },
];

/**
 * يبني صفوف القائمة: يحذف 'recentlyViewed' عندما لا سجل، ويستبدل علامة
 * 'adsCarousel' بصفوف شبكة من HOME_GRID_COLUMNS إعلانات بترتيبها.
 */
export function buildHomeListRows(ads: AdListItem[], hasRecentlyViewed: boolean): HomeListRow[] {
  const rows: HomeListRow[] = [];
  for (const row of HOME_LIST_ROWS) {
    if (row.type === 'recentlyViewed' && !hasRecentlyViewed) continue;
    if (row.type === 'adsCarousel') {
      for (let index = 0; index < ads.length; index += HOME_GRID_COLUMNS) {
        rows.push({ type: 'adsRow', pair: ads.slice(index, index + HOME_GRID_COLUMNS) });
      }
      continue;
    }
    rows.push(row);
  }
  return rows;
}

/** مفتاح ثابت وفريد لكل صف؛ صفوف الشبكة تُميَّز بأول إعلان فيها. */
export function homeRowKey(item: HomeListRow): string {
  return item.type === 'adsRow' ? `adsRow-${item.pair[0]?.id ?? 'empty'}` : item.type;
}
