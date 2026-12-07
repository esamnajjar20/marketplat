import { reportsController as C } from '../../src/modules/trust/reports/reports.controller';
import { reportsService as S } from '../../src/modules/trust/reports/reports.service';
import * as V from '../../src/modules/trust/reports/reports.validation';
import { requireUser } from '../../src/shared/auth/requireUser';

jest.mock('../../src/modules/trust/reports/reports.service', () => ({
  reportsService: new Proxy({}, { get: (t: any, k: any) => (t[k] ??= jest.fn()) }),
}));
jest.mock('../../src/modules/trust/reports/reports.validation', () => {
  const s = new Proxy({}, { get: (t: any, k: any) => (t[k] ??= { parse: jest.fn() }) });
  return s;
});
jest.mock('../../src/shared/auth/requireUser', () => ({ requireUser: jest.fn() }));

const sv: any = S; const vs: any = V;
const mkRes = () => { const r: any = {}; r.status = jest.fn(() => r); r.json = jest.fn(() => r); return r; };
beforeEach(() => {
  jest.clearAllMocks();
  (requireUser as jest.Mock).mockReturnValue({ userId: 'u1' });
});

const run = async (h: keyof typeof C) => {
  const res = mkRes(); const next = jest.fn();
  await (C[h] as any)({ params: { p: 1 }, body: { b: 1 }, query: { q: 1 } }, res, next);
  return { res, next };
};

describe('reportsController', () => {
  it('createReport: 201 with ad id and body', async () => {
    vs.createReportSchema.parse.mockReturnValue({ params: { adId: 'a1' }, body: { reason: 'x' } });
    sv.createReport.mockResolvedValue({ id: 'r' });
    const { res } = await run('createReport');
    expect(sv.createReport).toHaveBeenCalledWith('u1', 'a1', { reason: 'x' });
    expect(res.status).toHaveBeenCalledWith(201);
    expect(res.json.mock.calls[0][0]).toMatchObject({ success: true, message: 'Report submitted', data: { id: 'r' } });
  });
  it('createTargetReport: 201 with target type and id', async () => {
    vs.createTargetReportSchema.parse.mockReturnValue({ params: { targetType: 'USER', targetId: 't1' }, body: { reason: 'y' } });
    sv.createTargetReport.mockResolvedValue({ id: 'r2' });
    const { res } = await run('createTargetReport');
    expect(sv.createTargetReport).toHaveBeenCalledWith('u1', 'USER', 't1', { reason: 'y' });
    expect(res.status).toHaveBeenCalledWith(201);
  });
  it('getMyReports: scoped to the caller, returns pagination meta', async () => {
    vs.getMyReportsSchema.parse.mockReturnValue({ query: { page: 1 } });
    sv.getMyReports.mockResolvedValue({ items: [1], meta: { total: 1 } });
    const { res } = await run('getMyReports');
    expect(sv.getMyReports).toHaveBeenCalledWith('u1', { page: 1 });
    expect(res.status).toHaveBeenCalledWith(200);
    const body = res.json.mock.calls[0][0];
    expect(body.data).toEqual([1]); expect(JSON.stringify(body)).toContain('"total":1');
  });
  it('getReports: admin list with pagination', async () => {
    vs.getReportsSchema.parse.mockReturnValue({ query: { status: 'OPEN' } });
    sv.getReports.mockResolvedValue({ items: [2], meta: { total: 9 } });
    const { res } = await run('getReports');
    expect(sv.getReports).toHaveBeenCalledWith({ status: 'OPEN' });
    expect(res.json.mock.calls[0][0].message).toBe('Reports fetched');
    expect(requireUser).not.toHaveBeenCalled();
  });
  it('getReportById', async () => {
    vs.reportIdSchema.parse.mockReturnValue({ params: { id: 'r9' } });
    sv.getReportById.mockResolvedValue({ id: 'r9' });
    const { res } = await run('getReportById');
    expect(sv.getReportById).toHaveBeenCalledWith('r9');
    expect(res.json.mock.calls[0][0].data).toEqual({ id: 'r9' });
  });
  it('updateReportStatus', async () => {
    vs.updateReportStatusSchema.parse.mockReturnValue({ params: { id: 'r9' }, body: { status: 'RESOLVED' } });
    sv.updateReportStatus.mockResolvedValue({ id: 'r9' });
    const { res } = await run('updateReportStatus');
    expect(sv.updateReportStatus).toHaveBeenCalledWith('r9', { status: 'RESOLVED' });
    expect(res.json.mock.calls[0][0].message).toBe('Report status updated');
  });
  it('bulkUpdateReportStatus: 200 with partial failures in meta', async () => {
    vs.bulkUpdateReportStatusSchema.parse.mockReturnValue({ body: { ids: ['a', 'b'] } });
    sv.bulkUpdateReportStatus.mockResolvedValue({ updated: [{ id: 'a' }], failed: [{ id: 'b', reason: 'x' }] });
    const { res, next } = await run('bulkUpdateReportStatus');
    expect(res.status).toHaveBeenCalledWith(200);
    const s = JSON.stringify(res.json.mock.calls[0][0]);
    expect(s).toContain('"updatedCount":1'); expect(s).toContain('"failed":[{"id":"b"');
    expect(next).not.toHaveBeenCalled();
  });

  it.each([
    ['createReport', 'createReportSchema'], ['createTargetReport', 'createTargetReportSchema'],
    ['getMyReports', 'getMyReportsSchema'], ['getReports', 'getReportsSchema'],
    ['getReportById', 'reportIdSchema'], ['updateReportStatus', 'updateReportStatusSchema'],
    ['bulkUpdateReportStatus', 'bulkUpdateReportStatusSchema'],
  ])('%s forwards validation errors without calling the service', async (h, schema) => {
    const e = new Error('invalid'); vs[schema].parse.mockImplementation(() => { throw e; });
    const { res, next } = await run(h as any);
    expect(next).toHaveBeenCalledWith(e);
    expect(res.status).not.toHaveBeenCalled();
  });
  it.each(['createReport', 'createTargetReport', 'getMyReports'])('%s requires an authenticated user', async h => {
    const e = new Error('401'); (requireUser as jest.Mock).mockImplementation(() => { throw e; });
    const { next, res } = await run(h as any);
    expect(next).toHaveBeenCalledWith(e); expect(res.status).not.toHaveBeenCalled();
  });
  it('forwards service errors', async () => {
    vs.getReportById.parse = undefined;
    vs.reportIdSchema.parse.mockReturnValue({ params: { id: 'x' } });
    const e = new Error('db'); sv.getReportById.mockRejectedValue(e);
    const { next } = await run('getReportById');
    expect(next).toHaveBeenCalledWith(e);
  });
});
