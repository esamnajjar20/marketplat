/** One loyalty point per this many currency units collected (net of refunds). */
export const LOYALTY_UNITS_PER_POINT = 10;

/** Currency value of one point when redeemed at checkout (5% back overall). */
export const LOYALTY_POINT_VALUE = 0.5;

/** Points earned from collected money: sales total minus refunds minus what is still owed. */
export const computeEarnedPoints = (totalSpent: number, totalDue: number) =>
  Math.max(Math.floor((totalSpent - totalDue) / LOYALTY_UNITS_PER_POINT), 0);

/** Spendable balance: earned points minus points already redeemed on sales. */
export const computeLoyaltyPoints = (totalSpent: number, totalDue: number, redeemed = 0) =>
  Math.max(computeEarnedPoints(totalSpent, totalDue) - redeemed, 0);

export const loyaltyPointsValue = (points: number) =>
  Math.round(points * LOYALTY_POINT_VALUE * 100) / 100;
