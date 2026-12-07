import { describe, expect, it } from 'vitest';
import { AR_AD, AR_PROVIDER, AR_STORE, arabicCount } from '@/lib/arabicPlural';
import { otherCategoryLast } from '@/lib/categoryItems';

describe('arabicCount', () => {
  it('uses singular, dual, plural and many forms', () => {
    expect(arabicCount(1, AR_AD)).toBe('إعلان واحد');
    expect(arabicCount(2, AR_STORE)).toBe('متجران');
    expect(arabicCount(5, AR_STORE)).toBe('5 متاجر');
    expect(arabicCount(11, AR_AD)).toBe('11 إعلانًا');
    expect(arabicCount(2, AR_PROVIDER)).toBe('مقدّما خدمة');
  });
});

describe('otherCategoryLast', () => {
  it('moves the catch-all category to the end without reordering the rest', () => {
    const list = [{ nameAr: 'كتب' }, { nameAr: 'أخرى' }, { nameAr: 'هواتف' }];
    expect(otherCategoryLast(list).map((c) => c.nameAr)).toEqual(['كتب', 'هواتف', 'أخرى']);
  });
});
