import { describe, expect, it } from 'vitest';
import { formatMoney } from '../formatters';
import { adPriceLabel, CONTACT_PRICE_LABEL } from '../ad-price';

describe('adPriceLabel', () => {
  it('shows the contact label for missing prices', () => {
    expect(adPriceLabel(null)).toBe(CONTACT_PRICE_LABEL);
    expect(adPriceLabel(undefined)).toBe(CONTACT_PRICE_LABEL);
    expect(adPriceLabel('')).toBe(CONTACT_PRICE_LABEL);
  });

  it('shows the contact label for zero and negative prices instead of "0"', () => {
    expect(adPriceLabel(0)).toBe(CONTACT_PRICE_LABEL);
    expect(adPriceLabel('0')).toBe(CONTACT_PRICE_LABEL);
    expect(adPriceLabel(-25)).toBe(CONTACT_PRICE_LABEL);
  });

  it('shows the contact label for non-numeric prices', () => {
    expect(adPriceLabel('abc')).toBe(CONTACT_PRICE_LABEL);
    expect(adPriceLabel(NaN)).toBe(CONTACT_PRICE_LABEL);
  });

  it('formats positive numeric prices, including numeric strings', () => {
    expect(adPriceLabel(150)).toBe(formatMoney(150));
    expect(adPriceLabel('150')).toBe(formatMoney(150));
  });
});
