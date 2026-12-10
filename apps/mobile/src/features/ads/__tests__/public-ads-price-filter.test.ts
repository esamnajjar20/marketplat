import { describe, expect, it } from 'vitest';
import { parsePublicAdsPrice } from '../public-ads-price-filter';

describe('public ads price filters', () => {
  it('keeps a blank limit unset and zero as a valid limit', () => {
    expect(parsePublicAdsPrice('  ')).toBeUndefined();
    expect(parsePublicAdsPrice('٠')).toBe(0);
  });

  it('accepts localized and grouped decimals', () => {
    expect(parsePublicAdsPrice('١٬٥٠٠٫٥')).toBe(1500.5);
    expect(parsePublicAdsPrice('0.5')).toBe(0.5);
  });

  it.each(['٬', '0x10', '1e3', '-1'])('rejects non-decimal input %s', (value) => {
    expect(parsePublicAdsPrice(value)).toBeNaN();
  });
});
