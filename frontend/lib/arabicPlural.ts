/**
 * Arabic count phrases ("متجر واحد", "متجران", "5 متاجر", "12 متجرًا" style).
 * 1 and 2 use the singular/dual forms; 3-10 use the plural; 11+ keep the
 * singular noun after the number, which is the grammatical form.
 */
export interface ArabicNoun {
  one: string;
  two: string;
  few: string;
  many: string;
}

export function arabicCount(n: number, noun: ArabicNoun): string {
  if (n === 1) return noun.one;
  if (n === 2) return noun.two;
  if (n >= 3 && n <= 10) return `${n} ${noun.few}`;
  return `${n} ${noun.many}`;
}

export const AR_STORE: ArabicNoun = { one: 'متجر واحد', two: 'متجران', few: 'متاجر', many: 'متجرًا' };
export const AR_AD: ArabicNoun = { one: 'إعلان واحد', two: 'إعلانان', few: 'إعلانات', many: 'إعلانًا' };
export const AR_PRODUCT: ArabicNoun = { one: 'منتج واحد', two: 'منتجان', few: 'منتجات', many: 'منتجًا' };
export const AR_SERVICE: ArabicNoun = { one: 'خدمة واحدة', two: 'خدمتان', few: 'خدمات', many: 'خدمة' };
export const AR_PROVIDER: ArabicNoun = { one: 'مقدّم خدمة واحد', two: 'مقدّما خدمة', few: 'مقدّمي خدمة', many: 'مقدّم خدمة' };
export const AR_RESULT: ArabicNoun = { one: 'نتيجة واحدة', two: 'نتيجتان', few: 'نتائج', many: 'نتيجة' };
export const AR_SAVED_ITEM: ArabicNoun = { one: 'عنصر محفوظ واحد', two: 'عنصران محفوظان', few: 'عناصر محفوظة', many: 'عنصرًا محفوظًا' };
