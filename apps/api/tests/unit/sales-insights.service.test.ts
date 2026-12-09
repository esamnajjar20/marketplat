/**
 * sales-insights.service unit coverage (coverage batch 4).
 */
import { salesInsightsService } from '../../src/modules/commerce/sales/sales-insights.service';
import { prisma } from '../../src/config/prisma';

jest.mock('../../src/config/prisma', () => ({
  prisma: {
    saleRecord: { aggregate: jest.fn() },
    saleItem: { findMany: jest.fn() },
    customer: { aggregate: jest.fn() },
    product: { count: jest.fn() },
  },
}));

const saleRecord = prisma.saleRecord as unknown as { aggregate: jest.Mock };
const saleItem = prisma.saleItem as unknown as { findMany: jest.Mock };
const customerAgg = prisma.customer.aggregate as jest.Mock;
const productCount = prisma.product.count as jest.Mock;

const agg = (total: number, refunded = 0, count = 0, extra: Record<string, unknown> = {}) => ({
  _sum: { totalPrice: total, refundedAmount: refunded, paidAmount: null, dueAmount: null, ...extra },
  _count: { id: count },
});

/** The service fires 4 saleRecord.aggregate calls: current30, previous30, recent7, prior7... plus overdue last. */
const setupAggregates = ({
  current = agg(3000, 0, 10),
  previous = agg(2000, 0, 8),
  recent7 = agg(1000, 0, 3),
  prior7 = agg(500, 0, 2),
  overdue = { _sum: { dueAmount: 0 }, _count: { id: 0 } },
} = {}) => {
  saleRecord.aggregate
    .mockResolvedValueOnce(current)
    .mockResolvedValueOnce(previous)
    .mockResolvedValueOnce(recent7)
    .mockResolvedValueOnce(prior7)
    .mockResolvedValueOnce(overdue);
};

describe('salesInsightsService.get', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    saleItem.findMany.mockResolvedValue([]);
    customerAgg.mockResolvedValue({ _count: { id: 0 }, _avg: { totalSpent: null } });
    productCount.mockResolvedValue(0);
  });

  it('computes KPIs, growth insight and top-product aggregation', async () => {
    setupAggregates();
    saleItem.findMany.mockResolvedValue([
      { productId: 'p1', title: 'هاتف', quantity: 3, returnedQuantity: 1, lineTotal: 600, costPrice: 150 },
      { productId: 'p1', title: 'هاتف', quantity: 1, returnedQuantity: 0, lineTotal: 300, costPrice: 150 },
      { productId: null, title: 'خدمة يدوية', quantity: 2, returnedQuantity: 0, lineTotal: 100, costPrice: null },
    ]);
    customerAgg.mockResolvedValue({ _count: { id: 5 }, _avg: { totalSpent: 250 } });
    productCount.mockResolvedValue(3);

    const result = await salesInsightsService.get('u1');
    expect(result.kpis.revenue).toBe(3000);
    expect(result.kpis.previousRevenue).toBe(2000);
    expect(result.kpis.revenueChange).toBe(50);
    expect(result.kpis.orders).toBe(10);
    expect(result.kpis.averageTicket).toBe(300);
    expect(result.kpis.lowStockProducts).toBe(3);

    // same productId rows merged; returned units excluded from revenue, cost and quantity
    const top = result.topProducts[0];
    expect(top.title).toBe('هاتف');
    expect(top.revenue).toBe(700); // 600 * (3-1)/3 + 300
    expect(top.cost).toBe(450); // 150 * (3-1) + 150 * 1
    expect(top.quantity).toBe(3);
    expect(top.profit).toBe(250);
    expect(result.topProducts[1].title).toBe('خدمة يدوية');
    expect(result.topProducts[1].cost).toBe(0);

    const ids = result.insights.map(i => i.id);
    expect(ids).toContain('revenue-growth'); // +50% ≥ 20
    expect(ids).not.toContain('weekly-drop'); // 1000 vs 500 is +100%, growth not a drop
    expect(ids).toContain('top-product');
    expect(ids).toContain('low-stock');
    expect(ids).toContain('customers');
    expect(ids).not.toContain('overdue');
  });

  it('flags a critical revenue drop and an overdue-debts warning', async () => {
    setupAggregates({
      current: agg(1000, 200, 5), // 800 net
      previous: agg(2000, 0, 8),
      recent7: agg(100, 0, 1),
      prior7: agg(500, 0, 2), // -80% weekly
      overdue: { _sum: { dueAmount: 750 }, _count: { id: 2 } },
    });
    productCount.mockResolvedValue(12);

    const result = await salesInsightsService.get('u1');
    expect(result.kpis.revenue).toBe(800);
    expect(result.kpis.revenueChange).toBe(-60);
    const byId = Object.fromEntries(result.insights.map(i => [i.id, i]));
    expect(byId['revenue-drop'].severity).toBe('critical');
    expect(byId['weekly-drop'].severity).toBe('warning');
    expect(byId['low-stock'].severity).toBe('critical'); // ≥ 10 low-stock products
    expect(byId['overdue'].metric).toBe(750);
    expect(result.kpis.overdueAmount).toBe(750);
  });

  it('handles an empty history: zero change, flat forecast, no growth/drop insights', async () => {
    setupAggregates({
      current: agg(0, 0, 0),
      previous: agg(0, 0, 0),
      recent7: agg(0, 0, 0),
      prior7: agg(0, 0, 0),
    });
    const result = await salesInsightsService.get('u1');
    expect(result.kpis.revenueChange).toBe(0);
    expect(result.kpis.averageTicket).toBe(0);
    expect(result.forecast.next30DaysRevenue).toBe(0);
    expect(result.topProducts).toEqual([]);
    const ids = result.insights.map(i => i.id);
    expect(ids).not.toContain('revenue-drop');
    expect(ids).not.toContain('revenue-growth');
    expect(ids).not.toContain('weekly-drop');
    expect(ids).not.toContain('top-product');
  });

  it('treats a first-ever sale as +100% and clamps the forecast trend at ±50%', async () => {
    setupAggregates({
      current: agg(900, 0, 3),
      previous: agg(0, 0, 0), // nothing in the previous window
      recent7: agg(900, 0, 3),
      prior7: agg(10, 0, 1), // weekly +8900% → clamped to +50%
    });
    const result = await salesInsightsService.get('u1');
    expect(result.kpis.revenueChange).toBe(100);
    // daily run-rate 30 → 900 baseline; clamped trend multiplier 1.5 → 1350
    expect(result.forecast.next30DaysRevenue).toBe(1350);
  });
});
