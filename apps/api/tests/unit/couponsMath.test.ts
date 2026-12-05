import {
  allocateDiscount,
  assertCouponUsable,
  computeCouponDiscount,
  normalizeCouponCode,
  type CouponRules,
} from '../../src/modules/commerce/coupons/coupons-math';

const base: CouponRules = {
  isActive: true,
  discountType: 'PERCENTAGE',
  discountValue: 10,
  minPurchase: null,
  startsAt: null,
  endsAt: null,
  maxUses: null,
  usageCount: 0,
};
const codeOf = (fn: () => void) => {
  try {
    fn();
  } catch (e) {
    return (e as { code?: string }).code;
  }
  return undefined;
};

describe('coupons-math', () => {
  it('normalizes codes to upper case', () => {
    expect(normalizeCouponCode('  eid-10 ')).toBe('EID-10');
  });

  it('computes percentage and fixed discounts, capped at the subtotal', () => {
    expect(computeCouponDiscount(base, 250)).toBe(25);
    expect(computeCouponDiscount({ discountType: 'FIXED_AMOUNT', discountValue: 30 }, 100)).toBe(
      30
    );
    expect(computeCouponDiscount({ discountType: 'FIXED_AMOUNT', discountValue: 300 }, 100)).toBe(
      100
    );
  });

  it('allocates the discount so line shares sum exactly to it', () => {
    const lines = [33.33, 33.33, 33.34];
    const shares = allocateDiscount(lines, 10);
    expect(Math.round(shares.reduce((s, n) => s + n, 0) * 100) / 100).toBe(10);
    shares.forEach((d, i) => expect(d).toBeLessThanOrEqual(lines[i]));
  });

  it('allocates nothing for an empty or zero cart', () => {
    expect(allocateDiscount([0, 0], 5)).toEqual([0, 0]);
    expect(allocateDiscount([10, 20], 0)).toEqual([0, 0]);
  });

  it('rejects unusable coupons with specific codes', () => {
    const now = new Date('2026-12-02T10:00:00Z');
    expect(codeOf(() => assertCouponUsable({ ...base, isActive: false }, 100, now))).toBe(
      'COUPON_INACTIVE'
    );
    expect(
      codeOf(() => assertCouponUsable({ ...base, startsAt: new Date('2026-12-03') }, 100, now))
    ).toBe('COUPON_NOT_STARTED');
    expect(
      codeOf(() => assertCouponUsable({ ...base, endsAt: new Date('2026-12-01') }, 100, now))
    ).toBe('COUPON_EXPIRED');
    expect(codeOf(() => assertCouponUsable({ ...base, maxUses: 5, usageCount: 5 }, 100, now))).toBe(
      'COUPON_EXHAUSTED'
    );
    expect(codeOf(() => assertCouponUsable({ ...base, minPurchase: 200 }, 100, now))).toBe(
      'COUPON_MIN_PURCHASE'
    );
    expect(codeOf(() => assertCouponUsable(base, 100, now))).toBeUndefined();
  });
});
