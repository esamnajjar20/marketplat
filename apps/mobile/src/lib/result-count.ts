import { formatNumber } from './formatters';
/** عدّاد النتائج بصيغة عربية صحيحة: 0/1/2/3-10/11+. */
export function resultCountLabel(n: number): string {
  const count = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  if (count === 1) return 'نتيجة واحدة';
  if (count === 2) return 'نتيجتان';
  if (count >= 3 && count <= 10) return `${count} نتائج`;
  return `${count} نتيجة`;
}

/** عدّاد مقدمي الخدمة المعروضين بصيغة عربية صحيحة. */
export function providerCountLabel(n: number): string {
  const count = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  if (count === 1) return 'مقدم خدمة واحد معروض';
  if (count === 2) return 'مقدما خدمة معروضان';
  if (count >= 3 && count <= 10) return `${count} مقدمي خدمة معروضين`;
  return `${count} مقدم خدمة معروض`;
}

/** عدّاد المشاهدات بصيغة عربية صحيحة: 0/1/2/3-10/11+. */
export function viewsCountLabel(n: number): string {
  const count = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  if (count === 1) return 'مشاهدة واحدة';
  if (count === 2) return 'مشاهدتان';
  if (count >= 3 && count <= 10) return `${formatNumber(count)} مشاهدات`;
  return `${formatNumber(count)} مشاهدة`;
}
