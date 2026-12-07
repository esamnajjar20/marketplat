const svc: Record<string, jest.Mock> = {};
const names = [
  'getCostSettings', 'updateCostSettings', 'listCostProducts', 'updateProductCost', 'create', 'list',
  'getById', 'update', 'remove', 'updatePayment', 'voidPayment', 'addPayment', 'addReturn', 'removeReturn',
  'scheduleInstallments', 'summary', 'chart', 'compare', 'top', 'dashboard', 'report', 'debtSummary',
  'debtOverview', 'debts', 'reportExportCount', 'reportExportRows',
];
names.forEach(n => (svc[n] = jest.fn()));
const auditList = jest.fn();
const automationRun = jest.fn();
const insightsGet = jest.fn();
const requestJson = jest.fn();
const streamCsv = jest.fn();
const csvHeader = jest.fn();
const csvRows = jest.fn();

jest.mock('../../src/modules/commerce/sales/sales.service', () => ({ salesService: svc }));
jest.mock('../../src/modules/commerce/sales/sales-audit.service', () => ({ salesAuditService: { list: (...a: unknown[]) => auditList(...a) } }));
jest.mock('../../src/modules/commerce/sales/sales-automation.service', () => ({ salesAutomationService: { run: (...a: unknown[]) => automationRun(...a) } }));
jest.mock('../../src/modules/commerce/sales/sales-insights.service', () => ({ salesInsightsService: { get: (...a: unknown[]) => insightsGet(...a) } }));
jest.mock('../../src/shared/go-worker/requestJsonWithFallback', () => ({ requestJsonWithGoFallback: (...a: unknown[]) => requestJson(...a) }));
jest.mock('../../src/shared/go-worker/streamCsvWithFallback', () => ({ streamCsvWithGoFallback: (...a: unknown[]) => streamCsv(...a) }));
jest.mock('../../src/modules/commerce/sales/sales-report-csv', () => ({
  buildSalesReportCsvHeader: (...a: unknown[]) => csvHeader(...a),
  buildSalesReportCsvRows: (...a: unknown[]) => csvRows(...a),
}));
jest.mock('../../src/shared/http/pagination', () => ({
  paginationQuerySchema: { parse: (q: any) => ({ page: q.page ? Number(q.page) : undefined, limit: q.limit ? Number(q.limit) : undefined }) },
}));
const passthrough = { parse: (x: unknown) => x };
const failing = jest.fn();
jest.mock('../../src/modules/commerce/sales/sales.validation', () => {
  const mk = (name: string) => ({ parse: (x: unknown) => (globalThis as any).__schemaFail?.[name] ? (() => { throw new Error(`bad ${name}`); })() : x });
  return {
    createSaleSchema: mk('createSaleSchema'), updateSaleSchema: mk('updateSaleSchema'), saleIdSchema: mk('saleIdSchema'),
    removeSaleSchema: mk('removeSaleSchema'), updatePaymentSchema: mk('updatePaymentSchema'), voidPaymentSchema: mk('voidPaymentSchema'),
    auditLogQuerySchema: mk('auditLogQuerySchema'), removeReturnSchema: mk('removeReturnSchema'),
    scheduleInstallmentsSchema: mk('scheduleInstallmentsSchema'), listSalesSchema: mk('listSalesSchema'),
    addPaymentSchema: mk('addPaymentSchema'), returnSaleSchema: mk('returnSaleSchema'), statsPeriodSchema: mk('statsPeriodSchema'),
    compareSchema: mk('compareSchema'), topSchema: mk('topSchema'), updateCostSettingsSchema: mk('updateCostSettingsSchema'),
    updateProductCostSchema: mk('updateProductCostSchema'), costProductsQuerySchema: mk('costProductsQuerySchema'),
    reportQuerySchema: mk('reportQuerySchema'), SALES_REPORT_JSON_MAX_LIMIT: 1000,
  };
});
void passthrough; void failing;

import { salesController } from '../../src/modules/commerce/sales/sales.controller';

const U = { userId: 'u1', role: 'USER' };
const mkRes = () => {
  const res: any = {};
  res.json = jest.fn().mockReturnValue(res);
  res.status = jest.fn().mockReturnValue(res);
  return res;
};
const run = async (handler: string, req: any = {}, authed = true) => {
  const res = mkRes();
  const next = jest.fn();
  await (salesController as any)[handler]({ user: authed ? U : undefined, headers: {}, params: {}, query: {}, body: {}, ...req }, res, next);
  return { res, next };
};
const body = (res: any) => res.json.mock.calls[0][0];

beforeEach(() => {
  jest.clearAllMocks();
  (globalThis as any).__schemaFail = {};
  Object.values(svc).forEach(m => m.mockResolvedValue({ ok: true }));
  auditList.mockResolvedValue({ audit: true });
  automationRun.mockResolvedValue({ ran: true });
});

type Case = [handler: string, message: string, req: any, service: string, args: unknown[], schema?: string];
const cases: Case[] = [
  ['costSettings', 'Sales cost settings fetched', {}, 'getCostSettings', ['u1']],
  ['updateCostSettings', 'Sales cost settings updated', { body: { a: 1 } }, 'updateCostSettings', ['u1', { a: 1 }], 'updateCostSettingsSchema'],
  ['updateProductCost', 'Product cost updated', { params: { productId: 'p1' }, body: { cost: 3 } }, 'updateProductCost', ['u1', 'p1', { cost: 3 }], 'updateProductCostSchema'],
  ['create', 'Sale created', { body: { x: 1 } }, 'create', ['u1', { x: 1 }, undefined], 'createSaleSchema'],
  ['list', 'Sales fetched', { query: { page: 2 } }, 'list', ['u1', { page: 2 }], 'listSalesSchema'],
  ['getById', 'Sale fetched', { params: { id: 's1' } }, 'getById', ['u1', 's1'], 'saleIdSchema'],
  ['update', 'Sale updated', { params: { id: 's1' }, body: { n: 1 } }, 'update', ['u1', 's1', { n: 1 }], 'updateSaleSchema'],
  ['updatePayment', 'Payment updated', { params: { id: 's1', paymentId: 'p1' }, body: { amount: 5 } }, 'updatePayment', ['u1', 's1', 'p1', { amount: 5 }], 'updatePaymentSchema'],
  ['voidPayment', 'Payment voided', { params: { id: 's1', paymentId: 'p1' }, body: { reason: 'r' } }, 'voidPayment', ['u1', 's1', 'p1', { reason: 'r' }], 'voidPaymentSchema'],
  ['addPayment', 'Payment added', { params: { id: 's1' }, body: { amount: 9 } }, 'addPayment', ['u1', 's1', { amount: 9 }], 'addPaymentSchema'],
  ['addReturn', 'Return recorded', { params: { id: 's1' }, body: { reason: 'OTHER' } }, 'addReturn', ['u1', 's1', { reason: 'OTHER' }], 'returnSaleSchema'],
  ['removeReturn', 'Return cancelled', { params: { id: 's1', returnId: 'r1' }, body: { reason: 'x' } }, 'removeReturn', ['u1', 's1', 'r1', { reason: 'x' }], 'removeReturnSchema'],
  ['scheduleInstallments', 'Installments scheduled', { params: { id: 's1' }, body: { n: 3 } }, 'scheduleInstallments', ['u1', 's1', { n: 3 }], 'scheduleInstallmentsSchema'],
  ['summary', 'Sales summary fetched', { query: { period: 'month' } }, 'summary', ['u1', 'month'], 'statsPeriodSchema'],
  ['compare', 'Sales comparison fetched', { query: { period: 'week' } }, 'compare', ['u1', 'week'], 'compareSchema'],
  ['dashboard', 'Sales dashboard fetched', {}, 'dashboard', ['u1']],
  ['debtSummary', 'Debt summary fetched', {}, 'debtSummary', ['u1']],
];

describe.each(cases)('salesController.%s', (handler, message, req, service, args, schema) => {
  it('calls the service for the signed-in user and wraps the result', async () => {
    const { res, next } = await run(handler, req);
    expect(svc[service]).toHaveBeenCalledWith(...args);
    expect(body(res)).toMatchObject({ success: true, message });
    expect(next).not.toHaveBeenCalled();
  });
  it('forwards a service failure to next', async () => {
    const err = new Error('boom');
    svc[service].mockRejectedValue(err);
    const { res, next } = await run(handler, req);
    expect(next).toHaveBeenCalledWith(err);
    expect(res.json).not.toHaveBeenCalled();
  });
  it('rejects an unauthenticated request before touching the service', async () => {
    const { next } = await run(handler, req, false);
    expect(next).toHaveBeenCalledTimes(1);
    expect(next.mock.calls[0][0]).toMatchObject({ statusCode: 401 });
    expect(svc[service]).not.toHaveBeenCalled();
  });
  if (schema) {
    it('stops on a validation failure', async () => {
      (globalThis as any).__schemaFail = { [schema]: true };
      const { next } = await run(handler, req);
      expect(next.mock.calls[0][0].message).toBe(`bad ${schema}`);
      expect(svc[service]).not.toHaveBeenCalled();
    });
  }
});

describe('salesController.create offline op id', () => {
  it('forwards the lowercase header', async () => {
    await run('create', { body: { a: 1 }, headers: { 'x-offline-op-id': 'op-1' } });
    expect(svc.create).toHaveBeenCalledWith('u1', { a: 1 }, 'op-1');
  });
  it('falls back to the capitalised header', async () => {
    await run('create', { body: { a: 1 }, headers: { 'X-Offline-Op-Id': 'op-2' } });
    expect(svc.create).toHaveBeenCalledWith('u1', { a: 1 }, 'op-2');
  });
  it('responds 201', async () => {
    const { res } = await run('create', { body: {} });
    expect(res.status).toHaveBeenCalledWith(201);
  });
});

describe('salesController.costProducts', () => {
  it('returns items with pagination meta', async () => {
    svc.listCostProducts.mockResolvedValue({ items: [{ id: 1 }], pagination: { total: 1 } });
    const { res } = await run('costProducts', { query: { q: 'a' } });
    expect(svc.listCostProducts).toHaveBeenCalledWith('u1', { q: 'a' });
    expect(body(res)).toMatchObject({ data: [{ id: 1 }], meta: { pagination: { total: 1 } } });
  });
  it('forwards failures', async () => {
    svc.listCostProducts.mockRejectedValue(new Error('x'));
    const { next } = await run('costProducts');
    expect(next).toHaveBeenCalled();
  });
});

describe('salesController.receipt', () => {
  it('returns the invoice number with the sale', async () => {
    svc.getById.mockResolvedValue({ invoiceNumber: 'INV-1', total: 5 });
    const { res } = await run('receipt', { params: { id: 's1' } });
    expect(body(res).data).toEqual({ invoiceNumber: 'INV-1', sale: { invoiceNumber: 'INV-1', total: 5 } });
  });
  it('forwards a missing sale', async () => {
    svc.getById.mockRejectedValue(new Error('nf'));
    const { next } = await run('receipt', { params: { id: 'x' } });
    expect(next).toHaveBeenCalled();
  });
});

describe('salesController.remove', () => {
  it('passes the reason and answers without data', async () => {
    const { res } = await run('remove', { params: { id: 's1' }, body: { reason: 'dup' } });
    expect(svc.remove).toHaveBeenCalledWith('u1', 's1', 'dup');
    expect(body(res)).toMatchObject({ message: 'Sale deleted' });
  });
  it('forwards failures', async () => {
    svc.remove.mockRejectedValue(new Error('x'));
    expect((await run('remove', { params: { id: 's1' }, body: {} })).next).toHaveBeenCalled();
  });
});

describe('salesController.auditLog', () => {
  it('lists through the audit service', async () => {
    const { res } = await run('auditLog', { query: { page: 1 } });
    expect(auditList).toHaveBeenCalledWith('u1', { page: 1 });
    expect(body(res)).toMatchObject({ message: 'Sales audit log fetched', data: { audit: true } });
  });
  it('forwards failures', async () => {
    auditList.mockRejectedValue(new Error('x'));
    expect((await run('auditLog')).next).toHaveBeenCalled();
  });
});

describe('salesController.chart', () => {
  it('uses the given window', async () => {
    const from = new Date('2026-01-01');
    const to = new Date('2026-02-01');
    await run('chart', { query: { from, to, period: 'day' } });
    expect(svc.chart).toHaveBeenCalledWith('u1', from, to, 'day');
  });
  it('defaults the window to the last 30 days ending now', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-06-30T12:00:00Z'));
    await run('chart', { query: { period: 'day' } });
    const [, from, to] = svc.chart.mock.calls[0];
    expect(to).toEqual(new Date('2026-06-30T12:00:00Z'));
    expect(from).toEqual(new Date('2026-05-31T12:00:00Z'));
    jest.useRealTimers();
  });
  it('defaults only the start when `to` is given', async () => {
    const to = new Date('2026-03-31T00:00:00Z');
    await run('chart', { query: { to, period: 'day' } });
    expect(svc.chart.mock.calls[0][1]).toEqual(new Date('2026-03-01T00:00:00Z'));
  });
});

describe('salesController.top', () => {
  it('splits the tuple into products and customers', async () => {
    svc.top.mockResolvedValue([[{ p: 1 }], [{ c: 1 }]]);
    const { res } = await run('top', { query: { limit: 5 } });
    expect(svc.top).toHaveBeenCalledWith('u1', 5);
    expect(body(res).data).toEqual({ products: [{ p: 1 }], customers: [{ c: 1 }] });
  });
  it('forwards a malformed service result as an error', async () => {
    svc.top.mockResolvedValue(null);
    expect((await run('top', { query: {} })).next).toHaveBeenCalled();
  });
});

describe('salesController.report', () => {
  it('keeps a limit under the cap', async () => {
    await run('report', { query: { limit: 50, page: 1 } });
    expect(svc.report).toHaveBeenCalledWith('u1', { limit: 50, page: 1 });
  });
  it('clamps an oversized limit to 1000 without rejecting', async () => {
    await run('report', { query: { limit: 5000 } });
    expect(svc.report.mock.calls[0][1].limit).toBe(1000);
  });
  it('keeps a limit equal to the cap', async () => {
    await run('report', { query: { limit: 1000 } });
    expect(svc.report.mock.calls[0][1].limit).toBe(1000);
  });
  it('forwards failures', async () => {
    svc.report.mockRejectedValue(new Error('x'));
    expect((await run('report', { query: { limit: 1 } })).next).toHaveBeenCalled();
  });
});

describe.each([['debtOverview', 'debtOverview', 'Sales debt overview fetched'], ['debts', 'debts', 'Sales debts fetched']])(
  'salesController.%s',
  (handler, service, message) => {
    it('defaults to page 1 and limit 20', async () => {
      const { res } = await run(handler);
      expect(svc[service]).toHaveBeenCalledWith('u1', 1, 20);
      expect(body(res).message).toBe(message);
    });
    it('uses the given page and limit', async () => {
      await run(handler, { query: { page: '3', limit: '7' } });
      expect(svc[service]).toHaveBeenCalledWith('u1', 3, 7);
    });
    it('forwards failures', async () => {
      svc[service].mockRejectedValue(new Error('x'));
      expect((await run(handler)).next).toHaveBeenCalled();
    });
    it('requires a user', async () => {
      const { next } = await run(handler, {}, false);
      expect(next.mock.calls[0][0]).toMatchObject({ statusCode: 401 });
    });
  }
);

describe('salesController.automationRun', () => {
  it('runs automation for the user', async () => {
    const { res } = await run('automationRun');
    expect(automationRun).toHaveBeenCalledWith('u1');
    expect(body(res)).toMatchObject({ message: 'Sales automation completed', data: { ran: true } });
  });
  it('forwards failures', async () => {
    automationRun.mockRejectedValue(new Error('x'));
    expect((await run('automationRun')).next).toHaveBeenCalled();
  });
  it('requires a user', async () => {
    expect((await run('automationRun', {}, false)).next.mock.calls[0][0]).toMatchObject({ statusCode: 401 });
  });
});

describe('salesController.reportCsv', () => {
  const query = { from: new Date('2026-01-01T00:00:00Z'), to: new Date('2026-02-01T00:00:00Z'), storeId: 's1', status: 'PAID' };
  it('streams through the Go worker with the filtered body', async () => {
    streamCsv.mockResolvedValue(undefined);
    const { res, next } = await run('reportCsv', { query });
    const o = streamCsv.mock.calls[0][0];
    expect(o).toMatchObject({
      jobName: 'seller-sales-csv', path: '/internal/exports/sales.csv', filename: 'sales-report.csv', method: 'POST',
      timeoutMs: 9 * 60_000, response: res,
      body: { userId: 'u1', from: '2026-01-01T00:00:00.000Z', to: '2026-02-01T00:00:00.000Z', storeId: 's1', status: 'PAID' },
    });
    expect(next).not.toHaveBeenCalled();
  });
  it('sends undefined dates when none were given', async () => {
    streamCsv.mockResolvedValue(undefined);
    await run('reportCsv', { query: {} });
    expect(streamCsv.mock.calls[0][0].body).toEqual({ userId: 'u1', from: undefined, to: undefined, storeId: undefined, status: undefined });
  });
  it('forwards a streaming failure', async () => {
    streamCsv.mockRejectedValue(new Error('x'));
    expect((await run('reportCsv', { query: {} })).next).toHaveBeenCalled();
  });
  describe('Express fallback generator', () => {
    const collect = async (q: any = {}) => {
      streamCsv.mockImplementation(async (o: any) => {
        const out: string[] = [];
        for await (const chunk of await o.runExpressFallback()) out.push(chunk);
        (globalThis as any).__chunks = out;
      });
      await run('reportCsv', { query: q });
      return (globalThis as any).__chunks as string[];
    };
    beforeEach(() => {
      csvHeader.mockReturnValue('h1,h2');
    });
    it('emits only the BOM header when there are no rows', async () => {
      svc.reportExportCount.mockResolvedValue(0);
      expect(await collect()).toEqual(['\uFEFFh1,h2\n']);
      expect(svc.reportExportRows).not.toHaveBeenCalled();
    });
    it('pages through all rows in batches of 500', async () => {
      svc.reportExportCount.mockResolvedValue(1200);
      svc.reportExportRows.mockResolvedValue([{ id: 1 }]);
      csvRows.mockReturnValueOnce('a').mockReturnValueOnce('b').mockReturnValueOnce('c');
      const chunks = await collect({ status: 'PAID' });
      expect(chunks).toEqual(['\uFEFFh1,h2\n', 'a\n', 'b\n', 'c\n']);
      expect(svc.reportExportRows.mock.calls.map(c => [c[1].page, c[1].limit])).toEqual([[1, 500], [2, 500], [3, 500]]);
      expect(svc.reportExportRows.mock.calls[0][1].status).toBe('PAID');
    });
    it('stops when a page comes back empty', async () => {
      svc.reportExportCount.mockResolvedValue(5000);
      svc.reportExportRows.mockResolvedValueOnce([{ id: 1 }]).mockResolvedValueOnce([]);
      csvRows.mockReturnValue('x');
      const chunks = await collect();
      expect(chunks).toHaveLength(2);
      expect(svc.reportExportRows).toHaveBeenCalledTimes(2);
    });
    it('skips an empty csv body for a page', async () => {
      svc.reportExportCount.mockResolvedValue(500);
      svc.reportExportRows.mockResolvedValue([{ id: 1 }]);
      csvRows.mockReturnValue('');
      expect(await collect()).toEqual(['\uFEFFh1,h2\n']);
    });
    it('fetches exactly one page for exactly 500 rows', async () => {
      svc.reportExportCount.mockResolvedValue(500);
      svc.reportExportRows.mockResolvedValue([{ id: 1 }]);
      csvRows.mockReturnValue('r');
      await collect();
      expect(svc.reportExportRows).toHaveBeenCalledTimes(1);
    });
  });
});

describe('salesController.smartInsights', () => {
  const valid = () => ({
    generatedAt: '2026-06-01T00:00:00.000Z', periodDays: 30,
    kpis: { revenue: 1, previousRevenue: 1, revenueChange: 0, orders: 1, averageTicket: 1, overdueAmount: 0, lowStockProducts: 0 },
    forecast: { next30DaysRevenue: 1, method: '30-day run-rate adjusted by 7-day trend' },
    topProducts: [{ title: 'p', revenue: 1, cost: 1, quantity: 1, profit: 0, margin: 0 }],
    insights: [{ id: 'i', severity: 'info', category: 'c', title: 't', body: 'b', metric: 1, unit: 'u' }],
  });
  const validator = async () => {
    requestJson.mockResolvedValue(valid());
    await run('smartInsights');
    return requestJson.mock.calls[0][0].validateResult as (v: unknown) => boolean;
  };
  it('requests the Go worker and returns its insights', async () => {
    requestJson.mockResolvedValue(valid());
    const { res } = await run('smartInsights');
    const o = requestJson.mock.calls[0][0];
    expect(o).toMatchObject({ jobName: 'sales-smart-insights', path: '/internal/reports/sales-insights', body: { userId: 'u1' }, timeoutMs: 2500 });
    expect(body(res)).toMatchObject({ message: 'Sales smart insights fetched', data: valid() });
  });
  it('falls back to the Express service', async () => {
    requestJson.mockImplementation(async (o: any) => o.runExpressFallback());
    insightsGet.mockResolvedValue({ fb: true });
    const { res } = await run('smartInsights');
    expect(insightsGet).toHaveBeenCalledWith('u1');
    expect(body(res).data).toEqual({ fb: true });
  });
  it('forwards failures', async () => {
    requestJson.mockRejectedValue(new Error('x'));
    expect((await run('smartInsights')).next).toHaveBeenCalled();
  });
  it('requires a user', async () => {
    expect((await run('smartInsights', {}, false)).next.mock.calls[0][0]).toMatchObject({ statusCode: 401 });
  });
  describe('result validator', () => {
    it('accepts a complete result', async () => {
      expect((await validator())(valid())).toBe(true);
    });
    it.each([
      ['null', null], ['string', 'x'], ['number', 1],
    ])('rejects %s', async (_n, v) => {
      expect((await validator())(v)).toBe(false);
    });
    const mutate = (fn: (v: any) => void) => { const v = valid(); fn(v); return v; };
    it.each([
      ['missing generatedAt', (v: any) => delete v.generatedAt],
      ['bad generatedAt', (v: any) => (v.generatedAt = 'nope')],
      ['numeric generatedAt', (v: any) => (v.generatedAt = 5)],
      ['wrong periodDays', (v: any) => (v.periodDays = 7)],
      ['no kpis', (v: any) => delete v.kpis],
      ['string revenue', (v: any) => (v.kpis.revenue = '1')],
      ['NaN previousRevenue', (v: any) => (v.kpis.previousRevenue = NaN)],
      ['Infinity revenueChange', (v: any) => (v.kpis.revenueChange = Infinity)],
      ['missing orders', (v: any) => delete v.kpis.orders],
      ['missing averageTicket', (v: any) => delete v.kpis.averageTicket],
      ['missing overdueAmount', (v: any) => delete v.kpis.overdueAmount],
      ['missing lowStockProducts', (v: any) => delete v.kpis.lowStockProducts],
      ['no forecast', (v: any) => delete v.forecast],
      ['string forecast value', (v: any) => (v.forecast.next30DaysRevenue = '1')],
      ['wrong forecast method', (v: any) => (v.forecast.method = 'other')],
      ['topProducts not array', (v: any) => (v.topProducts = {})],
      ['topProducts null entry', (v: any) => (v.topProducts = [null])],
      ['topProducts missing title', (v: any) => delete v.topProducts[0].title],
      ['topProducts string cost', (v: any) => (v.topProducts[0].cost = 'x')],
      ['topProducts missing quantity', (v: any) => delete v.topProducts[0].quantity],
      ['topProducts missing profit', (v: any) => delete v.topProducts[0].profit],
      ['topProducts missing margin', (v: any) => delete v.topProducts[0].margin],
      ['topProducts missing revenue', (v: any) => delete v.topProducts[0].revenue],
      ['insights not array', (v: any) => (v.insights = 'x')],
      ['insights null entry', (v: any) => (v.insights = [null])],
      ['insight missing id', (v: any) => delete v.insights[0].id],
      ['insight missing severity', (v: any) => delete v.insights[0].severity],
      ['insight missing category', (v: any) => delete v.insights[0].category],
      ['insight missing title', (v: any) => delete v.insights[0].title],
      ['insight missing body', (v: any) => delete v.insights[0].body],
      ['insight string metric', (v: any) => (v.insights[0].metric = '1')],
      ['insight missing unit', (v: any) => delete v.insights[0].unit],
    ])('rejects a result with %s', async (_n, fn) => {
      expect((await validator())(mutate(fn))).toBe(false);
    });
    it('accepts empty topProducts and insights', async () => {
      expect((await validator())(mutate(v => { v.topProducts = []; v.insights = []; }))).toBe(true);
    });
  });
});
