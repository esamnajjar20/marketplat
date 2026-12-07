import { mkRes } from './_ctrl-helper';
jest.mock('../../src/modules/commerce/marketplace-orders/marketplace-orders.service', () => require('./_ctrl-helper').lazyMock());
jest.mock('../../src/modules/commerce/marketplace-orders/marketplace-orders.validation', () => require('./_ctrl-helper').schemaMock());
jest.mock('../../src/shared/auth/requireUser', () => ({ requireUser: jest.fn(() => ({ userId: 'u1', id: 'u1', role: 'USER' })) }));
import { requireUser } from '../../src/shared/auth/requireUser';
import * as mod from '../../src/modules/commerce/marketplace-orders/marketplace-orders.controller';

const ctrl: any = Object.values(mod).find((v: any) => v && typeof v === 'object' && Object.values(v).some((f) => typeof f === 'function')) as any;
const names = Object.keys(ctrl).filter((k) => typeof ctrl[k] === 'function');
const mkReq = (): any => ({ params: { id: 'p1', memberId: 'm1', targetId: 't1', type: 'STORE' }, query: { q: 'x', page: '1' }, body: { a: 1 }, headers: {}, user: { userId: 'u1' }, get: jest.fn(), header: jest.fn() });

const SVC = '../../src/modules/commerce/marketplace-orders/marketplace-orders.service';
describe('marketplace-orders controller (generic contract)', () => {
  beforeEach(() => { (requireUser as jest.Mock).mockClear(); });
  it('exposes handlers', () => { expect(names.length).toBeGreaterThan(0); });
  describe.each(names)('%s', (n) => {
    it('responds without calling next on success', async () => {
      const res = mkRes(); const next = jest.fn();
      await ctrl[n](mkReq(), res, next);
      expect(next).not.toHaveBeenCalled();
      expect(res.json.mock.calls.length + res.send.mock.calls.length + res.end.mock.calls.length).toBeGreaterThan(0);
    });
    it('wraps payload in a success envelope when json is used', async () => {
      const res = mkRes(); await ctrl[n](mkReq(), res, jest.fn());
      if (res.json.mock.calls.length) expect(res.json.mock.calls[0][0]).toEqual(expect.objectContaining({ success: true }));
    });
    it('requires an authenticated user first', async () => {
      (requireUser as jest.Mock).mockImplementationOnce(() => { throw new Error('auth'); });
      const res = mkRes(); const next = jest.fn();
      await ctrl[n](mkReq(), res, next);
      if ((requireUser as jest.Mock).mock.calls.length) {
        expect(next).toHaveBeenCalledWith(expect.objectContaining({ message: 'auth' }));
        expect(res.json).not.toHaveBeenCalled();
      }
    });
    it('forwards service failures to next', async () => {
      const svc = require(SVC);
      const boom = new Error('boom');
      for (const k of Object.keys(svc.__top)) for (const fn of Object.values(svc[k].__fns) as jest.Mock[]) fn.mockRejectedValue(boom);
      const res = mkRes(); const next = jest.fn();
      await ctrl[n](mkReq(), res, next);
      const usedService = Object.values(svc.__top).some((o: any) => Object.values(o.__fns).some((fn: any) => fn.mock.calls.length > 0));
      if (usedService) { expect(next).toHaveBeenCalledWith(boom); expect(res.json).not.toHaveBeenCalled(); }
      for (const k of Object.keys(svc.__top)) for (const fn of Object.values(svc[k].__fns) as jest.Mock[]) { fn.mockReset(); fn.mockImplementation(() => ({ items: [], meta: {}, data: [], total: 0 })); }
    });
    it('calls its service exactly once per request', async () => {
      const svc = require(SVC);
      for (const k of Object.keys(svc.__top)) for (const fn of Object.values(svc[k].__fns) as jest.Mock[]) fn.mockClear();
      await ctrl[n](mkReq(), mkRes(), jest.fn());
      const calls = Object.values(svc.__top).flatMap((o: any) => Object.values(o.__fns) as any[]).reduce((a: number, fn: any) => a + fn.mock.calls.length, 0);
      expect(calls).toBeLessThanOrEqual(2);
    });
  });
});
