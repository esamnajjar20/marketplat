jest.mock('../../src/modules/trust/reports/reports.validation', () => require('./_ctrl-helper').schemaMock());
jest.mock('../../src/modules/discovery/recommendations/recommendations.validation', () => require('./_ctrl-helper').schemaMock());
jest.mock('../../src/modules/trust/reports/reports.service', () => ({ reportsService: new Proxy({}, { get: (t: any, k: string) => (t[k] ??= jest.fn()) }) }));
jest.mock('../../src/modules/discovery/recommendations/recommendations.service', () => ({
  resolveOptionalUserId: jest.fn(),
  recommendationsService: new Proxy({}, { get: (t: any, k: string) => (t[k] ??= jest.fn((...a: any[]) => ({ via: k, a }))) }),
}));
jest.mock('../../src/modules/discovery/recommendations/recommendations.cache', () => ({ getCachedRecommendations: jest.fn() }));
jest.mock('../../src/shared/go-worker/recommendationsShadow', () => ({ isRecommendationsShadowEnabled: jest.fn(), runRecommendationsShadow: jest.fn() }));
jest.mock('../../src/shared/auth/requireUser', () => ({ requireUser: jest.fn() }));

import { reportsController as rc } from '../../src/modules/trust/reports/reports.controller';
import { reportsService as rs } from '../../src/modules/trust/reports/reports.service';
import { recommendationsController as cc } from '../../src/modules/discovery/recommendations/recommendations.controller';
import { recommendationsService as cs, resolveOptionalUserId } from '../../src/modules/discovery/recommendations/recommendations.service';
import { getCachedRecommendations } from '../../src/modules/discovery/recommendations/recommendations.cache';
import { isRecommendationsShadowEnabled, runRecommendationsShadow } from '../../src/shared/go-worker/recommendationsShadow';
import { requireUser } from '../../src/shared/auth/requireUser';
import { mkRes } from './_ctrl-helper';

const mkReq = (o: any = {}) => ({ body: {}, params: { id: 'x1' }, query: {}, headers: {}, ...o }) as any;
const r = (k: string) => (rs as any)[k] as jest.Mock;
beforeEach(() => {
  jest.clearAllMocks();
  (requireUser as jest.Mock).mockReset().mockReturnValue({ userId: 'u1' });
  for (const k of Object.keys(rs as any)) r(k).mockReset();
});

type Row = [string, string, any, any[], number, string];
const rows: Row[] = [
  ['createReport', 'createReport', { params: { adId: 'a1' }, body: { reason: 'x' } }, ['u1', 'a1', { reason: 'x' }], 201, 'Report submitted'],
  ['createTargetReport', 'createTargetReport', { params: { targetType: 'STORE', targetId: 't1' }, body: { reason: 'y' } }, ['u1', 'STORE', 't1', { reason: 'y' }], 201, 'Report submitted'],
  ['getReportById', 'getReportById', { params: { id: 'rep1' } }, ['rep1'], 200, 'Report fetched'],
  ['updateReportStatus', 'updateReportStatus', { params: { id: 'rep1' }, body: { status: 'RESOLVED' } }, ['rep1', { status: 'RESOLVED' }], 200, 'Report status updated'],
];
describe('reportsController', () => {
  it.each(rows)('%s -> %s', async (h, fn, req, args, status, msg) => {
    r(fn).mockResolvedValue({ ok: 1 });
    const res = mkRes(); const next = jest.fn();
    await (rc as any)[h](mkReq(req), res, next);
    expect(r(fn)).toHaveBeenCalledWith(...args);
    expect(res.status).toHaveBeenCalledWith(status);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true, message: msg }));
    expect(next).not.toHaveBeenCalled();
  });
  it.each(rows)('%s forwards service errors', async (h, fn, req) => {
    const err = new Error('e'); r(fn).mockRejectedValue(err);
    const res = mkRes(); const next = jest.fn();
    await (rc as any)[h](mkReq(req), res, next);
    expect(next).toHaveBeenCalledWith(err);
    expect(res.json).not.toHaveBeenCalled();
  });
  it.each(['createReport', 'createTargetReport', 'getMyReports'])('%s forwards auth failure', async h => {
    const err = new Error('a'); (requireUser as jest.Mock).mockImplementation(() => { throw err; });
    const next = jest.fn(); await (rc as any)[h](mkReq(), mkRes(), next);
    expect(next).toHaveBeenCalledWith(err);
    expect(r('createReport')).not.toHaveBeenCalled();
  });
  it.each([['getMyReports', true, 'Your reports fetched'], ['getReports', false, 'Reports fetched']])('%s paginates', async (h, user, msg) => {
    r(h).mockResolvedValue({ items: [1], meta: { total: 1 } });
    const res = mkRes();
    await (rc as any)[h](mkReq({ query: { page: 2 } }), res, jest.fn());
    expect(r(h)).toHaveBeenCalledWith(...(user ? ['u1'] : []), { page: 2 });
    const b = res.json.mock.calls[0][0];
    expect(b.message).toBe(msg); expect(JSON.stringify(b)).toContain('"total":1');
    const err = new Error('x'); r(h).mockRejectedValue(err);
    const next = jest.fn(); await (rc as any)[h](mkReq(), mkRes(), next);
    expect(next).toHaveBeenCalledWith(err);
  });
  it('bulkUpdateReportStatus reports counts and failures', async () => {
    r('bulkUpdateReportStatus').mockResolvedValue({ updated: [{ id: 'a' }, { id: 'b' }], failed: [{ id: 'c' }] });
    const res = mkRes();
    await rc.bulkUpdateReportStatus(mkReq({ body: { ids: ['a', 'b', 'c'] } }), res, jest.fn());
    expect(r('bulkUpdateReportStatus')).toHaveBeenCalledWith({ ids: ['a', 'b', 'c'] });
    const s = JSON.stringify(res.json.mock.calls[0][0]);
    expect(s).toContain('Bulk report status update processed');
    expect(s).toContain('"updatedCount":2'); expect(s).toContain('"failed":[{"id":"c"}]');
  });
  it('bulkUpdateReportStatus forwards errors', async () => {
    const err = new Error('b'); r('bulkUpdateReportStatus').mockRejectedValue(err);
    const next = jest.fn(); await rc.bulkUpdateReportStatus(mkReq(), mkRes(), next);
    expect(next).toHaveBeenCalledWith(err);
  });
});

describe('recommendationsController', () => {
  const cache = getCachedRecommendations as jest.Mock;
  // Runs the controller's real build/isComplete closures through a fake cache.
  const setup = (items: any, status = 'HIT') => cache.mockImplementation(async (_q: any, _u: any, build: any, isComplete: any) => {
    (cache as any).built = await build(_q);
    (cache as any).complete = isComplete;
    return { value: items, status };
  });
  const call = async (query: any, items: any = [], headers: any = {}, status = 'HIT') => {
    setup(items, status);
    const res = mkRes(); const next = jest.fn();
    await cc.getRecommendations(mkReq({ query, headers }), res, next);
    return { res, next };
  };
  beforeEach(() => {
    (resolveOptionalUserId as jest.Mock).mockReturnValue('viewer');
    (isRecommendationsShadowEnabled as jest.Mock).mockReturnValue(false);
    for (const k of ['getMixedRecommendations', 'getProductRecommendations', 'getServiceListingRecommendations', 'getStoreRecommendations', 'getServiceProviderRecommendations', 'getRecommendations'])
      ((cs as any)[k] as jest.Mock).mockClear();
  });

  it.each([
    ['mixed', 'getMixedRecommendations'], ['product', 'getProductRecommendations'], ['service', 'getServiceListingRecommendations'],
    ['store', 'getStoreRecommendations'], ['provider', 'getServiceProviderRecommendations'], ['ad', 'getRecommendations'], [undefined, 'getRecommendations'],
  ])('type %p builds through %s with auth header and user id', async (type, fn) => {
    const q = { type };
    await call(q, type === 'mixed' ? { a: [] } : [], { authorization: 'Bearer t' });
    expect(((cs as any)[fn] as jest.Mock)).toHaveBeenCalledWith(q, 'Bearer t', 'viewer');
    expect(resolveOptionalUserId).toHaveBeenCalledWith('Bearer t');
  });
  it('sets Vary, cache status header and 200', async () => {
    const { res } = await call({}, [{ id: '1' }], {}, 'MISS');
    expect(res.setHeader).toHaveBeenCalledWith('Vary', 'Authorization');
    expect(res.setHeader).toHaveBeenCalledWith('X-App-Cache', 'MISS');
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ message: 'Recommendations fetched', data: [{ id: '1' }] }));
  });
  it('isComplete: mixed requires every section non-null; other types always complete', async () => {
    await call({ type: 'mixed' }, { a: [], b: [] });
    const f = (cache as any).complete;
    expect(f({ a: [], b: [] })).toBe(true);
    expect(f({ a: [], b: null })).toBe(false);
    await call({ type: 'product' }, []);
    expect((cache as any).complete(null)).toBe(true);
  });
  it('forwards cache errors', async () => {
    const err = new Error('cache'); cache.mockRejectedValue(err);
    const res = mkRes(); const next = jest.fn();
    await cc.getRecommendations(mkReq(), res, next);
    expect(next).toHaveBeenCalledWith(err);
    expect(res.status).not.toHaveBeenCalled();
  });
  it('forwards validation errors', async () => {
    const { getRecommendationsSchema } = require('../../src/modules/discovery/recommendations/recommendations.validation');
    const err = new Error('v'); getRecommendationsSchema.parse.mockImplementationOnce(() => { throw err; });
    const next = jest.fn(); await cc.getRecommendations(mkReq(), mkRes(), next);
    expect(next).toHaveBeenCalledWith(err);
    expect(cache).not.toHaveBeenCalled();
  });

  describe('shadow comparison', () => {
    beforeEach(() => (isRecommendationsShadowEnabled as jest.Mock).mockReturnValue(true));
    it.each([['product', 'product'], ['service', 'service'], ['store', 'store'], ['provider', 'provider'], [undefined, '']])('type %p -> shadow type %p', async (type, expected) => {
      await call({ type, limit: 5, city: 'c', excludeAdId: 'a', excludeProductId: 'p', excludeServiceListingId: 's', excludeStoreId: 'st', serviceTypeId: 'sv', lat: 1, lng: 2 }, [{ id: 'i1' }, { id: 7 }, null, {}, { id: 'i2' }], {}, 'HIT');
      expect(runRecommendationsShadow).toHaveBeenCalledWith({
        request: { type: expected, limit: 5, city: 'c', excludeAdId: 'a', excludeProductId: 'p', excludeServiceListingId: 's', excludeStoreId: 'st', serviceTypeId: 'sv', lat: 1, lng: 2, userId: 'viewer' },
        servedIds: ['i1', 'i2'],
        cacheStatus: 'HIT',
      });
    });
    it('defaults limit to 8', async () => {
      await call({}, []);
      expect((runRecommendationsShadow as jest.Mock).mock.calls[0][0].request.limit).toBe(8);
    });
    it.each([['mixed'], ['ad']])('type %s is not shadowed', async type => {
      await call({ type }, type === 'mixed' ? { a: [] } : []);
      expect(runRecommendationsShadow).not.toHaveBeenCalled();
    });
    it('non-array items are not shadowed', async () => {
      await call({ type: 'product' }, { not: 'array' });
      expect(runRecommendationsShadow).not.toHaveBeenCalled();
    });
    it('disabled shadow never runs', async () => {
      (isRecommendationsShadowEnabled as jest.Mock).mockReturnValue(false);
      await call({ type: 'product' }, []);
      expect(runRecommendationsShadow).not.toHaveBeenCalled();
    });
  });
});
