/** Coverage batch 17: admin.controller (schemas pass-through, collaborators mocked). */
jest.mock('../../src/modules/platform/admin/admin.validation', () => require('./_ctrl-helper').schemaMock());
jest.mock('../../src/modules/engagement/notifications/notifications.validation', () => require('./_ctrl-helper').schemaMock());
jest.mock('../../src/config/prisma', () => ({ prisma: { platformSetting: { findUnique: jest.fn(), upsert: jest.fn() } } }));
jest.mock('../../src/shared/audit/auditLog', () => ({ auditLog: jest.fn() }));
jest.mock('../../src/modules/platform/admin/admin.service', () => ({ adminService: new Proxy({}, { get: (t: any, k: string) => (t[k] ??= jest.fn()) }) }));
jest.mock('../../src/shared/go-worker/streamCsvWithFallback', () => ({ streamCsvWithGoFallback: jest.fn() }));
jest.mock('../../src/modules/engagement/notifications', () => ({ notificationsService: { broadcastPromotion: jest.fn() } }));
jest.mock('../../src/shared/jobs/bulkRunner', () => ({ runBulk: jest.fn() }));
jest.mock('../../src/shared/auth/requireUser', () => ({ requireUser: jest.fn() }));
jest.mock('../../src/shared/http/getClientIp', () => ({ getClientIp: jest.fn(() => '9.9.9.9') }));
jest.mock('../../src/shared/observability/monitoringState', () => ({
  acknowledgeMonitoringAlert: jest.fn(), getMonitoringAlerts: jest.fn(() => ['al']), getMonitoringEvents: jest.fn(() => ['ev']), getMonitoringHistory: jest.fn(() => ['h']),
}));

import { adminController as ac } from '../../src/modules/platform/admin/admin.controller';
import { adminService } from '../../src/modules/platform/admin/admin.service';
import { prisma } from '../../src/config/prisma';
import { auditLog } from '../../src/shared/audit/auditLog';
import { streamCsvWithGoFallback } from '../../src/shared/go-worker/streamCsvWithFallback';
import { notificationsService } from '../../src/modules/engagement/notifications';
import { runBulk } from '../../src/shared/jobs/bulkRunner';
import { requireUser } from '../../src/shared/auth/requireUser';
import * as mon from '../../src/shared/observability/monitoringState';
import { mkRes } from './_ctrl-helper';

const mkReq = (o: any = {}) => ({ body: {}, params: { id: 'x1' }, query: {}, headers: { 'user-agent': 'UA' }, ...o }) as any;
const s = (k: string) => (adminService as any)[k] as jest.Mock;
const ps = prisma.platformSetting as any;

beforeEach(() => {
  jest.clearAllMocks();
  (requireUser as jest.Mock).mockReset().mockReturnValue({ userId: 'adm', role: 'ADMIN' });
  for (const k of Object.keys(adminService as any)) s(k).mockReset();
  ps.findUnique.mockReset(); ps.upsert.mockReset();
});

type Row = [string, string, any, any[], number, string];
const rows: Row[] = [
  ['getStats', 'getStats', {}, [], 200, 'Stats fetched'],
  ['setProductStatus', 'setProductStatus', { body: { status: 'HIDDEN', reason: 'r' } }, ['x1', 'HIDDEN', 'adm', 'r'], 200, 'Product status updated'],
  ['setServiceListingStatus', 'setServiceListingStatus', { body: { status: 'PAUSED', reason: 'r' } }, ['x1', 'PAUSED', 'adm', 'r'], 200, 'Service listing status updated'],
  ['resolveServiceRequestDispute', 'resolveServiceRequestDispute', { params: { id: 'd1' }, body: { resolution: 'REFUND', note: 'n' } }, ['d1', 'adm', 'REFUND', 'n'], 200, 'Service request dispute resolved'],
  ['runDataIntegrityScan', 'runDataIntegrityScan', {}, [], 200, 'Data integrity scan completed'],
  ['getSystemHealth', 'getSystemHealth', {}, [], 200, 'System health'],
  ['getOpsQueue', 'getOpsQueue', {}, [], 200, 'Ops queue fetched'],
  ['deleteAd', 'forceDeleteAd', { body: { reason: 'spam' } }, ['x1', 'adm', 'spam'], 200, 'Ad deleted by admin'],
  ['changeRole', 'changeRole', { body: { role: 'ADMIN' } }, ['x1', 'ADMIN', 'adm', 'ADMIN', '9.9.9.9', 'UA'], 200, 'User role updated'],
];
describe('admin simple handlers', () => {
  it.each(rows)('%s -> %s', async (h, fn, req, args, status, msg) => {
    s(fn).mockResolvedValue({ ok: 1 });
    const res = mkRes(); const next = jest.fn();
    await (ac as any)[h](mkReq(req), res, next);
    expect(s(fn)).toHaveBeenCalledWith(...args);
    expect(res.status).toHaveBeenCalledWith(status);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true, message: msg }));
    expect(next).not.toHaveBeenCalled();
  });
  it.each(rows)('%s forwards service errors', async (h, fn, req) => {
    const err = new Error('e'); s(fn).mockRejectedValue(err);
    const res = mkRes(); const next = jest.fn();
    await (ac as any)[h](mkReq(req), res, next);
    expect(next).toHaveBeenCalledWith(err);
    expect(res.json).not.toHaveBeenCalled();
  });
  it('deleteAd tolerates an undefined body', async () => {
    await ac.deleteAd(mkReq({ body: undefined }), mkRes(), jest.fn());
    expect(s('forceDeleteAd')).toHaveBeenCalledWith('x1', 'adm', undefined);
  });
  it('changeRole defaults user agent to "unknown"', async () => {
    await ac.changeRole(mkReq({ headers: {}, body: { role: 'USER' } }), mkRes(), jest.fn());
    expect(s('changeRole').mock.calls[0][5]).toBe('unknown');
  });
});

describe('admin auth failures', () => {
  it.each(['setDeveloperToolsSetting', 'setProductStatus', 'setServiceListingStatus', 'resolveServiceRequestDispute', 'adminCancelOpenRequest', 'setAdFeatured', 'setAdPinned', 'deleteAd', 'bulkSetAdFeatured', 'bulkSetAdPinned', 'bulkDeleteAds', 'toggleUserActive', 'bulkToggleUserActive', 'changeRole'])('%s forwards requireUser failure', async h => {
    const err = new Error('a'); (requireUser as jest.Mock).mockImplementation(() => { throw err; });
    const next = jest.fn(); const res = mkRes();
    await (ac as any)[h](mkReq(), res, next);
    expect(next).toHaveBeenCalledWith(err);
    expect(res.status).not.toHaveBeenCalled();
  });
});

describe('admin paginated lists', () => {
  it.each([
    ['getAdminProducts', 'getAdminProducts', 'Products fetched'],
    ['getAdminServiceListings', 'getAdminServiceListings', 'Service listings fetched'],
    ['getServiceRequestDisputes', 'getServiceRequestDisputes', 'Service request disputes fetched'],
    ['getAdminOpenRequests', 'getAdminOpenRequests', 'Open requests fetched'],
    ['getAllAds', 'getAllAds', 'Ads fetched'],
    ['getAllUsers', 'getAllUsers', 'Users fetched'],
  ])('%s paginates', async (h, fn, msg) => {
    s(fn).mockResolvedValue({ items: [1], meta: { total: 1 } });
    const res = mkRes();
    await (ac as any)[h](mkReq({ query: { page: 2 } }), res, jest.fn());
    expect(s(fn)).toHaveBeenCalledWith({ page: 2 });
    const b = res.json.mock.calls[0][0];
    expect(b.message).toBe(msg); expect(JSON.stringify(b)).toContain('"total":1');
    const err = new Error('x'); s(fn).mockRejectedValue(err);
    const next = jest.fn(); await (ac as any)[h](mkReq(), mkRes(), next);
    expect(next).toHaveBeenCalledWith(err);
  });
});

describe('developer tools setting', () => {
  it.each([[{ value: true, updatedAt: new Date('2026-01-01T00:00:00Z') }, true, '2026-01-01T00:00:00.000Z'], [{ value: false, updatedAt: new Date('2026-01-01T00:00:00Z') }, false, '2026-01-01T00:00:00.000Z'], [{ value: 'true', updatedAt: new Date('2026-01-02T00:00:00Z') }, false, '2026-01-02T00:00:00.000Z'], [null, false, null]])('get %# -> enabled=%s', async (row, enabled, updated) => {
    ps.findUnique.mockResolvedValue(row);
    const res = mkRes(); await ac.getDeveloperToolsSetting(mkReq(), res, jest.fn());
    const d = res.json.mock.calls[0][0].data;
    expect(d.enabled).toBe(enabled); expect(d.updatedAt).toBe(updated);
    expect(typeof d.backendDevelopmentMode).toBe('boolean');
  });
  it('get reports backendDevelopmentMode in development', async () => {
    const old = process.env.NODE_ENV; process.env.NODE_ENV = 'development';
    try {
      ps.findUnique.mockResolvedValue(null);
      const res = mkRes(); await ac.getDeveloperToolsSetting(mkReq(), res, jest.fn());
      expect(res.json.mock.calls[0][0].data.backendDevelopmentMode).toBe(true);
    } finally { process.env.NODE_ENV = old; }
  });
  it('get forwards db errors', async () => {
    const err = new Error('db'); ps.findUnique.mockRejectedValue(err);
    const next = jest.fn(); await ac.getDeveloperToolsSetting(mkReq(), mkRes(), next);
    expect(next).toHaveBeenCalledWith(err);
  });
  it.each([[undefined], [null], [{}], [{ enabled: 'yes' }], [{ enabled: 1 }], [{ enabled: true, extra: 1 }]])('set rejects invalid body %j with 400', async body => {
    const res = mkRes(); await ac.setDeveloperToolsSetting(mkReq({ body }), res, jest.fn());
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ success: false, message: 'enabled must be a boolean' });
    expect(ps.upsert).not.toHaveBeenCalled(); expect(auditLog).not.toHaveBeenCalled();
  });
  it.each([[true], [false]])('set(%s) upserts, audits and returns the new state', async enabled => {
    ps.upsert.mockResolvedValue({ value: enabled, updatedAt: new Date('2026-03-04T05:06:07Z') });
    const res = mkRes(); await ac.setDeveloperToolsSetting(mkReq({ body: { enabled } }), res, jest.fn());
    expect(ps.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { key: 'developerTools.enabled' },
      create: { key: 'developerTools.enabled', value: enabled, updatedBy: 'adm' },
      update: { value: enabled, updatedBy: 'adm' },
    }));
    expect(auditLog).toHaveBeenCalledWith({ event: 'ADMIN_DEVELOPER_TOOLS_CHANGED', userId: 'adm', ip: '9.9.9.9', userAgent: 'UA', details: { enabled } });
    const d = res.json.mock.calls[0][0].data;
    expect(d.enabled).toBe(enabled); expect(d.updatedAt).toBe('2026-03-04T05:06:07.000Z');
  });
  it('set audit uses "unknown" without a user agent', async () => {
    ps.upsert.mockResolvedValue({ value: true, updatedAt: new Date() });
    await ac.setDeveloperToolsSetting(mkReq({ headers: {}, body: { enabled: true } }), mkRes(), jest.fn());
    expect((auditLog as jest.Mock).mock.calls[0][0].userAgent).toBe('unknown');
  });
  it('set forwards db and audit errors', async () => {
    const err = new Error('db'); ps.upsert.mockRejectedValue(err);
    const next = jest.fn(); await ac.setDeveloperToolsSetting(mkReq({ body: { enabled: true } }), mkRes(), next);
    expect(next).toHaveBeenCalledWith(err);
    ps.upsert.mockResolvedValue({ value: true, updatedAt: new Date() });
    const e2 = new Error('audit'); (auditLog as jest.Mock).mockRejectedValueOnce(e2);
    const n2 = jest.fn(); const res = mkRes();
    await ac.setDeveloperToolsSetting(mkReq({ body: { enabled: true } }), res, n2);
    expect(n2).toHaveBeenCalledWith(e2); expect(res.json).not.toHaveBeenCalled();
  });
});

describe('adminCancelOpenRequest / trends', () => {
  it.each([[{ reason: 'dup' }, 'dup'], [{ reason: 5 }, undefined], [{}, undefined], [undefined, undefined]])('cancel body %j -> reason %p', async (body, reason) => {
    s('adminCancelOpenRequest').mockResolvedValue({});
    const res = mkRes(); await ac.adminCancelOpenRequest(mkReq({ body }), res, jest.fn());
    expect(s('adminCancelOpenRequest')).toHaveBeenCalledWith('x1', 'adm', reason);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ message: 'Request cancelled' }));
  });
  it('cancel forwards errors', async () => {
    const err = new Error('c'); s('adminCancelOpenRequest').mockRejectedValue(err);
    const next = jest.fn(); await ac.adminCancelOpenRequest(mkReq(), mkRes(), next);
    expect(next).toHaveBeenCalledWith(err);
  });
  it.each([['7', 7], ['1', 1], ['365', 365], ['0', 30], ['366', 30], ['-4', 30], ['2.5', 30], ['abc', 30], [undefined, 30]])('trends days=%p -> %p', async (d, expected) => {
    s('getPlatformTrends').mockResolvedValue({});
    const res = mkRes(); await ac.getPlatformTrends(mkReq({ query: d === undefined ? {} : { days: d } }), res, jest.fn());
    expect(s('getPlatformTrends')).toHaveBeenCalledWith(expected);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ message: 'Platform trends' }));
  });
  it('trends forwards errors', async () => {
    const err = new Error('t'); s('getPlatformTrends').mockRejectedValue(err);
    const next = jest.fn(); await ac.getPlatformTrends(mkReq(), mkRes(), next);
    expect(next).toHaveBeenCalledWith(err);
  });
});

describe('monitoring handlers', () => {
  it.each([[undefined, 100], ['5', 5], ['500', 200], ['200', 200], ['0', 100], ['-1', 100], ['x', 100], ['1.5', 100]])('events limit %p -> %p', async (l, expected) => {
    const res = mkRes(); await ac.getMonitoringEvents(mkReq({ query: l === undefined ? {} : { limit: l } }), res);
    expect(mon.getMonitoringEvents).toHaveBeenCalledWith(expected);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ data: { processLocal: true, events: ['ev'] } }));
  });
  it('alerts', async () => {
    const res = mkRes(); await ac.getMonitoringAlerts(mkReq(), res);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ data: { processLocal: true, alerts: ['al'] } }));
  });
  it('acknowledge known alert -> 200', async () => {
    (mon.acknowledgeMonitoringAlert as jest.Mock).mockReturnValue(true);
    const res = mkRes(); await ac.acknowledgeMonitoringAlert(mkReq({ params: { id: 'r1' } }), res);
    expect(mon.acknowledgeMonitoringAlert).toHaveBeenCalledWith('r1');
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ data: { id: 'r1', status: 'acknowledged' } }));
  });
  it('acknowledge unknown alert -> 404', async () => {
    (mon.acknowledgeMonitoringAlert as jest.Mock).mockReturnValue(false);
    const res = mkRes(); await ac.acknowledgeMonitoringAlert(mkReq({ params: { id: 'nope' } }), res);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith({ success: false, message: 'Alert rule not found' });
  });
  it('acknowledge with a non-string id passes an empty id', async () => {
    (mon.acknowledgeMonitoringAlert as jest.Mock).mockReturnValue(false);
    await ac.acknowledgeMonitoringAlert(mkReq({ params: { id: ['a'] } }), mkRes());
    expect(mon.acknowledgeMonitoringAlert).toHaveBeenCalledWith('');
  });
  it.each([[undefined, 60], ['10', 10], ['5000', 1440], ['1440', 1440], ['0', 60], ['-3', 60], ['q', 60]])('history limit %p -> %p', async (l, expected) => {
    const res = mkRes(); await ac.getMonitoringHistory(mkReq({ query: l === undefined ? {} : { limit: l } }), res);
    expect(mon.getMonitoringHistory).toHaveBeenCalledWith(expected);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ data: ['h'] }));
  });
});

describe('csv exports', () => {
  it.each([['exportUsersCsv', 'admin-users-csv', '/internal/exports/users.csv', 'users.csv', 'exportUsersCsv'], ['exportReportsCsv', 'admin-reports-csv', '/internal/exports/reports.csv', 'reports.csv', 'exportReportsCsv']])('%s streams with a Go fallback', async (h, jobName, path, filename, fn) => {
    s(fn).mockResolvedValue('csv');
    const res = mkRes();
    await (ac as any)[h](mkReq(), res, jest.fn());
    const arg = (streamCsvWithGoFallback as jest.Mock).mock.calls[0][0];
    expect(arg).toMatchObject({ jobName, path, filename, response: res });
    await expect(arg.runExpressFallback()).resolves.toBe('csv');
  });
  it.each(['exportUsersCsv', 'exportReportsCsv'])('%s forwards errors', async h => {
    const err = new Error('s'); (streamCsvWithGoFallback as jest.Mock).mockRejectedValueOnce(err);
    const next = jest.fn(); await (ac as any)[h](mkReq(), mkRes(), next);
    expect(next).toHaveBeenCalledWith(err);
  });
});

describe('ad flags', () => {
  it.each([[true, 'Ad featured'], [false, 'Ad unfeatured']])('setAdFeatured(%s)', async (v, msg) => {
    s('setAdFeatured').mockResolvedValue({});
    const res = mkRes(); await ac.setAdFeatured(mkReq({ body: { isFeatured: v } }), res, jest.fn());
    expect(s('setAdFeatured')).toHaveBeenCalledWith('x1', v, 'adm');
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ message: msg }));
  });
  it.each([[true, 'Ad pinned'], [false, 'Ad unpinned']])('setAdPinned(%s)', async (v, msg) => {
    s('setAdPinned').mockResolvedValue({});
    const res = mkRes(); await ac.setAdPinned(mkReq({ body: { isPinned: v } }), res, jest.fn());
    expect(s('setAdPinned')).toHaveBeenCalledWith('x1', v, 'adm');
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ message: msg }));
  });
  it.each(['setAdFeatured', 'setAdPinned'])('%s forwards errors', async h => {
    const err = new Error('e'); s(h).mockRejectedValue(err);
    const next = jest.fn(); await (ac as any)[h](mkReq({ body: {} }), mkRes(), next);
    expect(next).toHaveBeenCalledWith(err);
  });
});

describe('bulk handlers via runBulk', () => {
  const runAll = () => (runBulk as jest.Mock).mockImplementation(async (ids: string[], fn: any) => {
    const updated: any[] = []; for (const i of ids) updated.push(await fn(i)); return { updated, failed: [{ id: 'z', reason: 'r' }] };
  });
  it('bulkSetAdFeatured', async () => {
    runAll(); s('setAdFeatured').mockResolvedValue('F');
    const res = mkRes(); await ac.bulkSetAdFeatured(mkReq({ body: { adIds: ['a', 'b'], isFeatured: true } }), res, jest.fn());
    expect(s('setAdFeatured')).toHaveBeenCalledWith('a', true, 'adm'); expect(s('setAdFeatured')).toHaveBeenCalledWith('b', true, 'adm');
    const str = JSON.stringify(res.json.mock.calls[0][0]);
    expect(str).toContain('Bulk ad featured update processed'); expect(str).toContain('"updatedCount":2'); expect(str).toContain('"failed":[{"id":"z","reason":"r"}]');
  });
  it('bulkSetAdPinned', async () => {
    runAll(); s('setAdPinned').mockResolvedValue('P');
    const res = mkRes(); await ac.bulkSetAdPinned(mkReq({ body: { adIds: ['a'], isPinned: false } }), res, jest.fn());
    expect(s('setAdPinned')).toHaveBeenCalledWith('a', false, 'adm');
    expect(JSON.stringify(res.json.mock.calls[0][0])).toContain('Bulk ad pinned update processed');
  });
  it('bulkDeleteAds returns the deleted ids and passes the reason', async () => {
    runAll(); s('forceDeleteAd').mockResolvedValue(undefined);
    const res = mkRes(); await ac.bulkDeleteAds(mkReq({ body: { adIds: ['a', 'b'], reason: 'spam' } }), res, jest.fn());
    expect(s('forceDeleteAd')).toHaveBeenCalledWith('a', 'adm', 'spam');
    const b = res.json.mock.calls[0][0];
    expect(b.message).toBe('Bulk ad deletion processed'); expect(b.data).toEqual(['a', 'b']);
  });
  it.each(['bulkSetAdFeatured', 'bulkSetAdPinned', 'bulkDeleteAds'])('%s forwards runBulk errors', async h => {
    const err = new Error('rb'); (runBulk as jest.Mock).mockRejectedValue(err);
    const next = jest.fn(); await (ac as any)[h](mkReq({ body: { adIds: [] } }), mkRes(), next);
    expect(next).toHaveBeenCalledWith(err);
  });
});

describe('toggleUserActive', () => {
  it.each([[true, 'User activated'], [false, 'User deactivated']])('toggle(%s)', async (v, msg) => {
    s('toggleUserActive').mockResolvedValue({ id: 'u' });
    const res = mkRes(); await ac.toggleUserActive(mkReq({ body: { isActive: v } }), res, jest.fn());
    expect(s('toggleUserActive')).toHaveBeenCalledWith('x1', v, 'adm', 'ADMIN');
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ message: msg }));
  });
  it('toggle forwards errors', async () => {
    const err = new Error('t'); s('toggleUserActive').mockRejectedValue(err);
    const next = jest.fn(); await ac.toggleUserActive(mkReq({ body: {} }), mkRes(), next);
    expect(next).toHaveBeenCalledWith(err);
  });
  it('bulk collects successes and per-id failures (Error and non-Error)', async () => {
    s('toggleUserActive').mockImplementation(async (id: string) => {
      if (id === 'bad') throw new Error('forbidden');
      if (id === 'weird') throw 'str';
      return { id };
    });
    const res = mkRes();
    await ac.bulkToggleUserActive(mkReq({ body: { userIds: ['a', 'bad', 'weird', 'b'], isActive: false } }), res, jest.fn());
    const b = res.json.mock.calls[0][0];
    expect(b.message).toBe('Bulk user status update processed');
    expect(b.data).toEqual([{ id: 'a' }, { id: 'b' }]);
    const str = JSON.stringify(b);
    expect(str).toContain('"updatedCount":2');
    expect(str).toContain('{"id":"bad","reason":"forbidden"}');
    expect(str).toContain('{"id":"weird","reason":"Update failed"}');
    expect(s('toggleUserActive')).toHaveBeenCalledWith('a', false, 'adm', 'ADMIN');
  });
  it('bulk forwards validation errors', async () => {
    const { bulkToggleUserActiveSchema } = require('../../src/modules/platform/admin/admin.validation');
    const err = new Error('v'); bulkToggleUserActiveSchema.parse.mockImplementationOnce(() => { throw err; });
    const next = jest.fn(); await ac.bulkToggleUserActive(mkReq(), mkRes(), next);
    expect(next).toHaveBeenCalledWith(err);
  });
});

describe('broadcastNotification', () => {
  it('sends to explicit userIds', async () => {
    (notificationsService.broadcastPromotion as jest.Mock).mockResolvedValue(2);
    const res = mkRes();
    await ac.broadcastNotification(mkReq({ body: { userIds: ['a', 'b'], title: 'T', body: 'B' } }), res, jest.fn());
    expect(notificationsService.broadcastPromotion).toHaveBeenCalledWith(['a', 'b'], 'T', 'B');
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ message: 'Broadcast sent', data: { recipientCount: 2 } }));
  });
  it('allUsers uses the batch iterator, ignoring userIds', async () => {
    const it = { iter: true }; s('iterateActiveUserIdBatches').mockReturnValue(it);
    (notificationsService.broadcastPromotion as jest.Mock).mockResolvedValue(99);
    const res = mkRes();
    await ac.broadcastNotification(mkReq({ body: { allUsers: true, userIds: ['ignored'], title: 'T', body: 'B' } }), res, jest.fn());
    expect(notificationsService.broadcastPromotion).toHaveBeenCalledWith(it, 'T', 'B');
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ data: { recipientCount: 99 } }));
  });
  it('forwards errors', async () => {
    const err = new Error('b'); (notificationsService.broadcastPromotion as jest.Mock).mockRejectedValue(err);
    const next = jest.fn(); await ac.broadcastNotification(mkReq({ body: { userIds: [] } }), mkRes(), next);
    expect(next).toHaveBeenCalledWith(err);
  });
});
