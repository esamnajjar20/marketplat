/**
 * صياغة عدّاد المفضلة مع تطابق التذكير/التأنيث بين الاسم والصفة.
 * «إعلان/منتج/متجر» مذكرة فتأخذ «محفوظ»، و«خدمة» مؤنثة فتأخذ «محفوظة».
 * (الصيغة السابقة ربطت التاء بعدد العناصر، فأنتجت «5 منتج محفوظة» و«1 خدمة محفوظ».)
 */
export type FavoritesCountTab = 'ads' | 'products' | 'stores' | 'services';

const UNITS: Record<FavoritesCountTab, { noun: string; feminine: boolean }> = {
  ads: { noun: 'إعلان', feminine: false },
  products: { noun: 'منتج', feminine: false },
  stores: { noun: 'متجر', feminine: false },
  services: { noun: 'خدمة', feminine: true },
};

export function favoritesCountLabel(total: number, tab: FavoritesCountTab): string {
  const { noun, feminine } = UNITS[tab];
  const safeTotal = Number.isFinite(total) && total > 0 ? Math.floor(total) : 0;
  return `${safeTotal} ${noun} ${feminine ? 'محفوظة' : 'محفوظ'}`;
}
