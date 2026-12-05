import { computeLoyaltyPoints } from '../../src/modules/commerce/customers/loyalty';

describe('computeLoyaltyPoints', () => {
  it('gives one point per 10 collected, rounded down', () => {
    expect(computeLoyaltyPoints(100, 0)).toBe(10);
    expect(computeLoyaltyPoints(109.99, 0)).toBe(10);
  });
  it('ignores money still owed', () => {
    expect(computeLoyaltyPoints(100, 60)).toBe(4);
  });
  it('never goes negative', () => {
    expect(computeLoyaltyPoints(50, 80)).toBe(0);
    expect(computeLoyaltyPoints(0, 0)).toBe(0);
  });
});

import {
  LOYALTY_POINT_VALUE,
  loyaltyPointsValue,
} from '../../src/modules/commerce/customers/loyalty';

describe('redemption', () => {
  it('subtracts redeemed points from the balance', () => {
    expect(computeLoyaltyPoints(200, 0, 5)).toBe(15);
    expect(computeLoyaltyPoints(200, 0, 50)).toBe(0);
  });
  it('values points at the configured rate', () => {
    expect(loyaltyPointsValue(10)).toBe(10 * LOYALTY_POINT_VALUE);
  });
});
