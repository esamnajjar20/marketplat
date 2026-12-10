import { describe, expect, it } from 'vitest';
import { providerServicePrice } from '../provider-screen-price';

const money = (n: number) => `${n} ₪`;

describe('provider service price', () => {
  it('distinguishes a starting price from a fixed quote', () => {
    expect(providerServicePrice('20', 'STARTING_FROM', money)).toBe('يبدأ من 20 ₪');
    expect(providerServicePrice(20, 'FIXED', money)).toBe('20 ₪');
  });
  it('does not show blank or negotiable amounts as fixed prices', () => {
    expect(providerServicePrice(' ', 'FIXED', money)).toBe('السعر عند التواصل');
    expect(providerServicePrice(20, 'NEGOTIABLE', money)).toBe('السعر عند التواصل');
  });
  it('preserves zero and rejects invalid prices', () => {
    expect(providerServicePrice(0, 'FIXED', money)).toBe('0 ₪');
    expect(providerServicePrice(-1, 'FIXED', money)).toBe('السعر غير متاح');
    expect(providerServicePrice('bad', 'FIXED', money)).toBe('السعر غير متاح');
  });
});
