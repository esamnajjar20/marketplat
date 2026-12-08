/** عدّاد النتائج بصيغة عربية صحيحة: 0/1/2/3-10/11+. */
export function resultCountLabel(n: number): string {
  const count = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  if (count === 1) return 'نتيجة واحدة';
  if (count === 2) return 'نتيجتان';
  if (count >= 3 && count <= 10) return `${count} نتائج`;
  return `${count} نتيجة`;
}
