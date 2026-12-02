jest.mock('../../src/config/prisma', () => ({ prisma: {} }));
jest.mock('../../src/modules/commerce/stores/store-members.service', () => ({
  requireStoreAccessForProducts: jest.fn(),
}));
jest.mock('../../src/modules/commerce/products/products.service', () => ({
  productsService: { updateProduct: jest.fn() },
}));

import {
  bulkPriceSchema,
  computeNewPrice,
  suggestedDiscountPercent,
} from '../../src/modules/commerce/products/products-insights';

describe('products-insights helpers', () => {
  it('suggests a larger discount the longer a product has been idle', () => {
    expect(suggestedDiscountPercent(30)).toBe(10);
    expect(suggestedDiscountPercent(60)).toBe(15);
    expect(suggestedDiscountPercent(120)).toBe(20);
  });

  it('computes percent and amount changes rounded to 2 decimals', () => {
    expect(computeNewPrice(100, 'PERCENT', 10)).toBe(110);
    expect(computeNewPrice(100, 'PERCENT', -15)).toBe(85);
    expect(computeNewPrice(19.99, 'AMOUNT', 5)).toBe(24.99);
    expect(computeNewPrice(10, 'AMOUNT', -3.333)).toBe(6.67);
  });

  it('rejects a zero change and out-of-range percentages', () => {
    const base = { storeId: 's1', productIds: ['p1'], mode: 'PERCENT' as const };
    expect(bulkPriceSchema.safeParse({ body: { ...base, value: 0 } }).success).toBe(false);
    expect(bulkPriceSchema.safeParse({ body: { ...base, value: -95 } }).success).toBe(false);
    expect(bulkPriceSchema.safeParse({ body: { ...base, value: 10 } }).success).toBe(true);
  });
});
