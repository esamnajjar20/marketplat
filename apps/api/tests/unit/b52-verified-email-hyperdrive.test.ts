export {};
const mkRes = () => { const r: any = {}; r.status = jest.fn(() => r); r.json = jest.fn(() => r); return r; };

describe('requireVerifiedEmail', () => {
  const load = (gating: boolean) => {
    jest.resetModules();
    const cache = { getOrFetch: jest.fn(), invalidate: jest.fn() };
    jest.doMock('../../src/config/env', () => ({ env: { email: { verificationGating: gating } } }));
    jest.doMock('../../src/shared/cache/userCache', () => ({ userCache: cache }));
    jest.doMock('../../src/shared/auth/requireUser', () => ({ requireUser: jest.fn(() => ({ userId: 'u1' })) }));
    const mod = require('../../src/middlewares/requireVerifiedEmail.middleware');
    return { mw: mod.requireVerifiedEmail as (a: any, b: any, c: any) => Promise<void>, cache, ru: require('../../src/shared/auth/requireUser').requireUser as jest.Mock };
  };
  it('is a no-op while gating is disabled', async () => {
    const { mw, cache } = load(false); const next = jest.fn();
    await mw({}, {}, next);
    expect(next).toHaveBeenCalledWith(); expect(cache.getOrFetch).not.toHaveBeenCalled();
  });
  it('lets verified users through', async () => {
    const { mw, cache } = load(true); const next = jest.fn();
    cache.getOrFetch.mockResolvedValue({ emailVerified: true });
    await mw({}, {}, next);
    expect(next).toHaveBeenCalledWith();
  });
  it('blocks unverified users with EMAIL_NOT_VERIFIED (403)', async () => {
    const { mw, cache } = load(true); const next = jest.fn();
    cache.getOrFetch.mockResolvedValue({ emailVerified: false });
    await mw({}, {}, next);
    const err = next.mock.calls[0][0];
    expect(err.statusCode).toBe(403); expect(err.code).toBe('EMAIL_NOT_VERIFIED');
  });
  it('refetches once when the cached shape predates emailVerified', async () => {
    const { mw, cache } = load(true); const next = jest.fn();
    cache.getOrFetch.mockResolvedValueOnce({}).mockResolvedValueOnce({ emailVerified: true });
    await mw({}, {}, next);
    expect(cache.invalidate).toHaveBeenCalledWith('u1');
    expect(cache.getOrFetch).toHaveBeenCalledTimes(2);
    expect(next).toHaveBeenCalledWith();
  });
  it('still blocks when the refetched record is unverified', async () => {
    const { mw, cache } = load(true); const next = jest.fn();
    cache.getOrFetch.mockResolvedValueOnce({}).mockResolvedValueOnce({ emailVerified: false });
    await mw({}, {}, next);
    expect(next.mock.calls[0][0].code).toBe('EMAIL_NOT_VERIFIED');
  });
  it('fails open when the cache returns nothing', async () => {
    const { mw, cache } = load(true); const next = jest.fn();
    cache.getOrFetch.mockResolvedValue(null);
    await mw({}, {}, next);
    expect(next).toHaveBeenCalledWith();
  });
  it('forwards unexpected errors', async () => {
    const { mw, cache } = load(true); const next = jest.fn(); const e = new Error('redis');
    cache.getOrFetch.mockRejectedValue(e);
    await mw({}, {}, next);
    expect(next).toHaveBeenCalledWith(e);
  });
  it('forwards auth errors from requireUser', async () => {
    const { mw, ru } = load(true); const next = jest.fn(); const e = new Error('401');
    ru.mockImplementation(() => { throw e; });
    await mw({}, {}, next);
    expect(next).toHaveBeenCalledWith(e);
  });
});

describe('hyperdriveProbeController', () => {
  const load = () => {
    jest.resetModules();
    const prisma = { platformSetting: { findUnique: jest.fn(), upsert: jest.fn() } };
    const audit = jest.fn();
    const settings = {
      HYPERDRIVE_PROBE_LIMITS: { max: 1 }, HYPERDRIVE_PROBE_SETTING_KEY: 'k',
      normalizeHyperdriveProbeSettings: jest.fn((v: any) => ({ enabled: false, maxSamples: 5, cooldownSeconds: 60, ...(v ?? {}) })),
      parseHyperdriveProbeSettingsPatch: jest.fn(),
    };
    jest.doMock('../../src/config/prisma', () => ({ prisma }));
    jest.doMock('../../src/shared/audit/auditLog', () => ({ auditLog: audit }));
    jest.doMock('../../src/shared/auth/requireUser', () => ({ requireUser: jest.fn(() => ({ userId: 'admin1' })) }));
    jest.doMock('../../src/shared/http/getClientIp', () => ({ getClientIp: jest.fn(() => '9.9.9.9') }));
    jest.doMock('../../src/modules/platform/admin/hyperdriveProbeSettings', () => settings);
    return { C: require('../../src/modules/platform/admin/hyperdriveProbe.controller').hyperdriveProbeController, prisma, audit, settings, ru: require('../../src/shared/auth/requireUser').requireUser as jest.Mock };
  };
  it('getSetting returns defaults and null updatedAt when no row exists', async () => {
    const { C, prisma } = load(); const res = mkRes();
    prisma.platformSetting.findUnique.mockResolvedValue(null);
    await C.getSetting({}, res, jest.fn());
    const body = res.json.mock.calls[0][0];
    expect(body.data).toMatchObject({ enabled: false, maxSamples: 5, limits: { max: 1 }, updatedAt: null });
  });
  it('getSetting returns stored values and ISO updatedAt', async () => {
    const { C, prisma } = load(); const res = mkRes();
    prisma.platformSetting.findUnique.mockResolvedValue({ value: { enabled: true }, updatedAt: new Date('2026-01-01T00:00:00Z') });
    await C.getSetting({}, res, jest.fn());
    expect(res.json.mock.calls[0][0].data).toMatchObject({ enabled: true, updatedAt: '2026-01-01T00:00:00.000Z' });
  });
  it('getSetting forwards DB errors', async () => {
    const { C, prisma } = load(); const next = jest.fn(); const e = new Error('db');
    prisma.platformSetting.findUnique.mockRejectedValue(e);
    await C.getSetting({}, mkRes(), next);
    expect(next).toHaveBeenCalledWith(e);
  });
  it('setSetting rejects an invalid patch with 400 and writes nothing', async () => {
    const { C, prisma, settings, audit } = load(); const res = mkRes();
    settings.parseHyperdriveProbeSettingsPatch.mockReturnValue({ ok: false, message: 'bad value' });
    await C.setSetting({ body: {}, headers: {} }, res, jest.fn());
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ success: false, message: 'bad value' });
    expect(prisma.platformSetting.upsert).not.toHaveBeenCalled(); expect(audit).not.toHaveBeenCalled();
  });
  it('setSetting merges the patch, upserts with the admin id and audits before/after', async () => {
    const { C, prisma, settings, audit } = load(); const res = mkRes();
    settings.parseHyperdriveProbeSettingsPatch.mockReturnValue({ ok: true, value: { enabled: true, maxSamples: 9 } });
    prisma.platformSetting.findUnique.mockResolvedValue({ value: { cooldownSeconds: 30 } });
    prisma.platformSetting.upsert.mockResolvedValue({ updatedAt: new Date('2026-02-02T00:00:00Z') });
    await C.setSetting({ body: { enabled: true }, headers: { 'user-agent': 'UA' } }, res, jest.fn());
    const merged = { enabled: true, maxSamples: 9, cooldownSeconds: 30 };
    expect(prisma.platformSetting.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: { key: 'k', value: merged, updatedBy: 'admin1' }, update: { value: merged, updatedBy: 'admin1' },
    }));
    expect(audit).toHaveBeenCalledWith({
      event: 'ADMIN_HYPERDRIVE_PROBE_SETTINGS_CHANGED', userId: 'admin1', ip: '9.9.9.9', userAgent: 'UA',
      details: { beforeEnabled: false, beforeMaxSamples: 5, beforeCooldownSeconds: 30, afterEnabled: true, afterMaxSamples: 9, afterCooldownSeconds: 30 },
    });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json.mock.calls[0][0].data).toMatchObject({ ...merged, updatedAt: '2026-02-02T00:00:00.000Z' });
  });
  it('setSetting uses "unknown" when there is no user agent, and forwards errors', async () => {
    const { C, prisma, settings, audit } = load(); const next = jest.fn();
    settings.parseHyperdriveProbeSettingsPatch.mockReturnValue({ ok: true, value: {} });
    prisma.platformSetting.findUnique.mockResolvedValue(null);
    prisma.platformSetting.upsert.mockResolvedValue({ updatedAt: new Date() });
    await C.setSetting({ body: {}, headers: {} }, mkRes(), next);
    expect(audit.mock.calls[0][0].userAgent).toBe('unknown');
    const e = new Error('db'); prisma.platformSetting.upsert.mockRejectedValue(e);
    await C.setSetting({ body: {}, headers: {} }, mkRes(), next);
    expect(next).toHaveBeenCalledWith(e);
  });
  it('setSetting forwards auth errors', async () => {
    const { C, ru } = load(); const next = jest.fn(); const e = new Error('401');
    ru.mockImplementation(() => { throw e; });
    await C.setSetting({ body: {}, headers: {} }, mkRes(), next);
    expect(next).toHaveBeenCalledWith(e);
  });
});
