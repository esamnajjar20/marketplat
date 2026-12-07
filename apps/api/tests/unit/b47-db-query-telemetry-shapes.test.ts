import { databaseRequestContextMiddleware as mw, recordPrismaQuery as rq, createDatabaseRequestMetricsFinalizer as fin, prismaQueriesPerHttpRequest } from '../../src/shared/observability/dbQueryTelemetry';

class Foo {}

// Runs fn inside a request context and returns the count of repeated-shape groups seen.
const inCtx = (fn: (finalize: (l: any) => void) => void) =>
  new Promise<void>(resolve => mw({ method: 'get' } as any, {} as any, () => { fn(fin()); resolve(); }));

const observe = jest.spyOn(prismaQueriesPerHttpRequest, 'observe');
beforeEach(() => observe.mockClear());

describe('query shape grouping', () => {
  it('treats Date and class-instance args as opaque shapes without throwing', async () => {
    await inCtx(f => {
      for (let i = 0; i < 3; i++) rq('User', 'findMany', { where: { createdAt: new Date() } }, 1);
      for (let i = 0; i < 2; i++) rq('User', 'findMany', { where: { x: new Foo() } }, 1);
      rq('User', 'findMany', { where: { x: Object.create(null) } }, 1);
      f({ method: 'get', route: '/r', statusCode: 200 });
    });
    expect((observe.mock.calls[0] as any[])[1]).toBe(6);
  });
  it('caps array/key/depth/node handling safely', async () => {
    const deep: any = { a: { b: { c: { d: { e: { f: 1 } } } } } };
    const wide: any = {}; for (let i = 0; i < 60; i++) wide[`k${i}`] = i;
    const nodes: any = {}; for (let i = 0; i < 40; i++) nodes[`n${i}`] = { a: { b: 1 }, c: [1] };
    await inCtx(f => {
      rq('M', 'findFirst', deep, 1); rq('M', 'findFirst', wide, 1); rq('M', 'findFirst', nodes, 1);
      rq('M', 'findFirst', { arr: [] }, 1); rq('M', 'findFirst', { arr: [{ x: 1 }] }, 1); rq('M', 'findFirst', { v: null }, 1);
      f({ method: 'get', route: '/r', statusCode: 200 });
    });
    expect((observe.mock.calls[0] as any[])[1]).toBe(6);
  });
  it('identical shapes with different values group together (repeat detection)', async () => {
    await inCtx(f => {
      for (let i = 0; i < 5; i++) rq('P', 'findUnique', { where: { id: `id-${i}` } }, 1);
      f({ method: 'get', route: '/r', statusCode: 200 });
    });
    expect((observe.mock.calls[0] as any[])[1]).toBe(5);
  });
});
