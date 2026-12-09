import { describe, expect, it } from 'vitest';
import { formatRequestOffers } from '../requests.format';

describe('formatRequestOffers', () => {
  it('uses Arabic plural forms', () => {
    expect(formatRequestOffers(0)).toBe('لا عروض');
    expect(formatRequestOffers(1)).toBe('عرض واحد');
    expect(formatRequestOffers(2)).toBe('عرضان');
    expect(formatRequestOffers(7)).toBe('7 عروض');
    expect(formatRequestOffers(12)).toBe('12 عرضًا');
  });
});
