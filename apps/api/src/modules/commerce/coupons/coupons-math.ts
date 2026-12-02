import { BadRequestError } from '../../../shared/errors/BadRequestError';

export const roundMoney = (n: number) => Math.round(n * 100) / 100;

export const normalizeCouponCode = (code: string) => code.trim().toUpperCase();

export interface CouponRules {
  isActive: boolean;
  discountType: 'PERCENTAGE' | 'FIXED_AMOUNT';
  discountValue: number;
  minPurchase: number | null;
  startsAt: Date | null;
  endsAt: Date | null;
  maxUses: number | null;
  usageCount: number;
}

/** Throws a coded BadRequestError when the coupon cannot be used for this subtotal now. */
export const assertCouponUsable = (coupon: CouponRules, subtotal: number, now = new Date()) => {
  if (!coupon.isActive) throw new BadRequestError('Coupon is not active.', 'COUPON_INACTIVE');
  if (coupon.startsAt && now < coupon.startsAt)
    throw new BadRequestError('Coupon is not valid yet.', 'COUPON_NOT_STARTED');
  if (coupon.endsAt && now > coupon.endsAt)
    throw new BadRequestError('Coupon has expired.', 'COUPON_EXPIRED');
  if (coupon.maxUses !== null && coupon.usageCount >= coupon.maxUses)
    throw new BadRequestError('Coupon usage limit reached.', 'COUPON_EXHAUSTED');
  if (coupon.minPurchase !== null && subtotal < coupon.minPurchase)
    throw new BadRequestError('Cart total is below the coupon minimum.', 'COUPON_MIN_PURCHASE');
};

/** Discount on a subtotal, never more than the subtotal itself. */
export const computeCouponDiscount = (
  coupon: Pick<CouponRules, 'discountType' | 'discountValue'>,
  subtotal: number
) => {
  const raw =
    coupon.discountType === 'PERCENTAGE'
      ? (subtotal * coupon.discountValue) / 100
      : coupon.discountValue;
  return roundMoney(Math.min(Math.max(raw, 0), subtotal));
};

/**
 * Spread a discount across line totals proportionally. Rounding drift goes to the
 * last non-zero line, so the allocations always sum to exactly `discount`.
 */
export const allocateDiscount = (lineTotals: number[], discount: number): number[] => {
  const total = roundMoney(lineTotals.reduce((s, n) => s + n, 0));
  if (total <= 0 || discount <= 0) return lineTotals.map(() => 0);
  const out = lineTotals.map(n => roundMoney((n / total) * discount));
  let lastIdx = -1;
  lineTotals.forEach((n, i) => {
    if (n > 0) lastIdx = i;
  });
  const drift = roundMoney(discount - out.reduce((s, n) => s + n, 0));
  out[lastIdx] = roundMoney(out[lastIdx] + drift);
  // A line can never go below zero (possible only through rounding on tiny lines).
  return out.map((d, i) => Math.min(d, lineTotals[i]));
};
