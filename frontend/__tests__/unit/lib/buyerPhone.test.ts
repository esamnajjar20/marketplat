import { describe, expect, it } from 'vitest';
import { isValidBuyerPhone } from '@/lib/buyerPhone';

describe('isValidBuyerPhone', () => {
  it('accepts blank (optional)', () => {
    expect(isValidBuyerPhone('')).toBe(true);
    expect(isValidBuyerPhone('   ')).toBe(true);
  });
  it('accepts normal numbers', () => {
    expect(isValidBuyerPhone('0599123456')).toBe(true);
    expect(isValidBuyerPhone('+970 599-123-456')).toBe(true);
    expect(isValidBuyerPhone('(059) 9123456')).toBe(true);
  });
  it('rejects letters and out-of-range lengths', () => {
    expect(isValidBuyerPhone('abc')).toBe(false);
    expect(isValidBuyerPhone('0599abc456')).toBe(false);
    expect(isValidBuyerPhone('12345')).toBe(false);
    expect(isValidBuyerPhone('1234567890123456')).toBe(false);
  });
});
