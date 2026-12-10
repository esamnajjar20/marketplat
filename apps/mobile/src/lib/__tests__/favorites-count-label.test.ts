import { describe, expect, it } from 'vitest';
import { favoritesCountLabel } from '../favorites-count-label';

describe('favoritesCountLabel', () => {
  it('uses the masculine adjective for ads, products and stores at any count', () => {
    // Regression: the old code appended ة whenever total !== 1.
    expect(favoritesCountLabel(5, 'ads')).toBe('5 إعلان محفوظ');
    expect(favoritesCountLabel(1, 'products')).toBe('1 منتج محفوظ');
    expect(favoritesCountLabel(7, 'stores')).toBe('7 متجر محفوظ');
  });

  it('uses the feminine adjective for services at any count', () => {
    // Regression: the old code dropped ة when total === 1.
    expect(favoritesCountLabel(1, 'services')).toBe('1 خدمة محفوظة');
    expect(favoritesCountLabel(4, 'services')).toBe('4 خدمة محفوظة');
  });

  it('clamps invalid totals to zero', () => {
    expect(favoritesCountLabel(Number.NaN, 'ads')).toBe('0 إعلان محفوظ');
    expect(favoritesCountLabel(-2, 'services')).toBe('0 خدمة محفوظة');
  });
});
