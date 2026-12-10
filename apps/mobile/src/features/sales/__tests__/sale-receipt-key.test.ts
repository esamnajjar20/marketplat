import { describe, expect, it } from 'vitest';
import { saleReceiptResourceKey } from '@/features/sales/sale-receipt-key';

describe('saleReceiptResourceKey', () => {
  it('changes when the account changes for the same sale id', () => {
    // Old inline key was `${id}|${accessToken ? 1 : 0}`: identical (`sale-1|1`)
    // for both accounts, so a mounted receipt screen kept showing the previous
    // account's receipt after an account switch.
    expect(saleReceiptResourceKey('sale-1', 'user-a')).not.toBe(saleReceiptResourceKey('sale-1', 'user-b'));
  });

  it('changes when a user signs in on a screen that was signed out', () => {
    expect(saleReceiptResourceKey('sale-1', undefined)).not.toBe(saleReceiptResourceKey('sale-1', 'user-a'));
  });

  it('is stable for the same sale and account', () => {
    expect(saleReceiptResourceKey('sale-1', 'user-a')).toBe(saleReceiptResourceKey('sale-1', 'user-a'));
  });

  it('distinguishes sale ids within the same account', () => {
    expect(saleReceiptResourceKey('sale-1', 'user-a')).not.toBe(saleReceiptResourceKey('sale-2', 'user-a'));
  });

  it('handles missing params without throwing', () => {
    expect(saleReceiptResourceKey(undefined, undefined)).toBe('|');
  });
});
