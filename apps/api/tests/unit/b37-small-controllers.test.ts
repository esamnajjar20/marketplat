import { userSimulatorController as US } from '../../src/modules/platform/user-simulator/user-simulator.controller';
import { userSimulatorService } from '../../src/modules/platform/user-simulator/user-simulator.service';
import { mediaController as M } from '../../src/modules/platform/media/media.controller';
import { createDirectImageUploadIntents } from '../../src/shared/media/directImageUpload';
import { storeTypeFieldsController as ST } from '../../src/modules/commerce/store-types/store-type-fields.controller';
import { storeTypeFieldsService } from '../../src/modules/commerce/store-types/store-type-fields.service';
import { getCachedHomeFeedWithStatus, HOME_FEED_KEY_PREFIX } from '../../src/modules/discovery/home/home-feed.cache';
import { resolveOptionalUserId } from '../../src/modules/discovery/recommendations/recommendations.service';
import { swrGetWithStatus } from '../../src/shared/cache/swrCache';
import { homeFeedService } from '../../src/modules/discovery/home/home-feed.service';
import { mkRes } from './_ctrl-helper';

jest.mock('../../src/modules/platform/user-simulator/user-simulator.service', () => ({
  userSimulatorService: new Proxy({}, { get: (t: any, k: any) => (t[k] ??= jest.fn()) }),
}));
jest.mock('../../src/shared/media/directImageUpload', () => ({ createDirectImageUploadIntents: jest.fn() }));
jest.mock('../../src/shared/media/directImageValidation', () => ({
  directImageIntentSchema: { parse: jest.fn((x: any) => { if (!x?.purpose) throw new Error('invalid'); return x; }) },
}));
jest.mock('../../src/modules/commerce/store-types/store-type-fields.validation', () => require('./_ctrl-helper').schemaMock());
jest.mock('../../src/modules/commerce/store-types/store-type-fields.service', () => ({
  storeTypeFieldsService: { getPublic: jest.fn(), getAdmin: jest.fn(), create: jest.fn(), update: jest.fn() },
}));
jest.mock('../../src/modules/discovery/recommendations/recommendations.service', () => ({ resolveOptionalUserId: jest.fn() }));
jest.mock('../../src/modules/discovery/recommendations/recommendations.cache', () => ({ RECS_GEN_KEY: 'recs-gen' }));
jest.mock('../../src/shared/cache/swrCache', () => ({ swrGetWithStatus: jest.fn() }));
jest.mock('../../src/modules/discovery/home/home-feed.service', () => ({ homeFeedService: { getHomeFeed: jest.fn() } }));
jest.mock('../../src/modules/discovery/home/home.cache.keys', () => ({ HOME_GEN_KEY: 'home-gen' }));

const SIM: any = userSimulatorService;
const mk = (o: any = {}) => ({ user: { userId: 'u1' }, body: {}, query: {}, params: { id: 'i1', name: 'n.png' }, ...o }) as any;

beforeEach(() => { jest.clearAllMocks(); Object.values(SIM).forEach((f: any) => f.mockReset()); });

describe('userSimulatorController', () => {
  it.each([
    ['status', 'getStatus', 200, 'Simulator status loaded'],
    ['getConfig', 'getConfig', 200, 'Simulator config loaded'],
    ['getScenarios', 'getScenarios', 200, 'Simulator scenarios loaded'],
  ])('%s', async (h, fn, status, msg) => {
    SIM[fn].mockResolvedValue({ ok: 1 });
    const res = mkRes(); await (US as any)[h](mk(), res, jest.fn());
    expect(res.status).toHaveBeenCalledWith(status);
    expect(res.json.mock.calls[0][0]).toMatchObject({ message: msg, data: { ok: 1 } });
  });
  it.each([
    ['updateConfig', 'updateConfig', 200], ['createScenario', 'createScenario', 201], ['startRun', 'startRun', 202],
  ])('%s passes the body object with status %i', async (h, fn, status) => {
    SIM[fn].mockResolvedValue({});
    const res = mkRes(); await (US as any)[h](mk({ body: { a: 1 } }), res, jest.fn());
    expect(SIM[fn]).toHaveBeenCalledWith({ a: 1 });
    expect(res.status).toHaveBeenCalledWith(status);
  });
  it.each([[undefined], [null], ['str'], [[1, 2]]])('non-object body %j becomes {}', async body => {
    SIM.updateConfig.mockResolvedValue({});
    await US.updateConfig(mk({ body }), mkRes(), jest.fn());
    expect(SIM.updateConfig).toHaveBeenCalledWith({});
  });
  it('updateScenario / deleteScenario / getRun / stopRun / getReport use the id', async () => {
    for (const fn of ['updateScenario', 'deleteScenario', 'getRun', 'stopRun', 'getReport']) SIM[fn].mockResolvedValue({});
    await US.updateScenario(mk({ body: { x: 1 } }), mkRes(), jest.fn());
    expect(SIM.updateScenario).toHaveBeenCalledWith('i1', { x: 1 });
    await US.deleteScenario(mk(), mkRes(), jest.fn());
    await US.getRun(mk(), mkRes(), jest.fn());
    await US.stopRun(mk(), mkRes(), jest.fn());
    await US.getReport(mk(), mkRes(), jest.fn());
    for (const fn of ['deleteScenario', 'getRun', 'stopRun', 'getReport']) expect(SIM[fn]).toHaveBeenCalledWith('i1');
  });
  it.each([
    [undefined, 30], ['5', 5], ['0', 1], ['-4', 1], ['500', 100], ['12.9', 12], ['abc', 30], ['', 1],
  ])('listRuns limit %p -> %p', async (limit, expected) => {
    SIM.listRuns.mockResolvedValue([]);
    await US.listRuns(mk({ query: limit === undefined ? {} : { limit } }), mkRes(), jest.fn());
    expect(SIM.listRuns).toHaveBeenCalledWith(expected);
  });
  it('artifact sets safe download headers and sends the data', async () => {
    SIM.getArtifact.mockResolvedValue({ contentType: 'image/png', data: Buffer.from('x') });
    const res = mkRes(); await US.artifact(mk(), res, jest.fn());
    expect(SIM.getArtifact).toHaveBeenCalledWith('i1', 'n.png');
    expect(res.setHeader).toHaveBeenCalledWith('Content-Type', 'image/png');
    expect(res.setHeader).toHaveBeenCalledWith('Content-Disposition', 'attachment; filename="n.png"');
    expect(res.send).toHaveBeenCalled();
  });
  it('every handler forwards service errors', async () => {
    const e = new Error('svc');
    Object.keys(US).forEach(k => { /* populate proxy */ void k; });
    for (const fn of ['getStatus', 'getConfig', 'updateConfig', 'getScenarios', 'createScenario', 'updateScenario', 'deleteScenario', 'listRuns', 'startRun', 'getRun', 'stopRun', 'getReport', 'getArtifact']) SIM[fn].mockRejectedValue(e);
    for (const h of Object.keys(US)) {
      const n = jest.fn(); const res = mkRes();
      await (US as any)[h](mk(), res, n);
      expect(n).toHaveBeenCalledWith(e);
      expect(res.json).not.toHaveBeenCalled();
    }
  });
});

describe('mediaController', () => {
  it('creates direct image intents for the user', async () => {
    (createDirectImageUploadIntents as jest.Mock).mockResolvedValue(['i']);
    const res = mkRes();
    await M.createDirectImageIntents(mk({ body: { purpose: 'ads', count: 2 } }), res, jest.fn());
    expect(createDirectImageUploadIntents).toHaveBeenCalledWith('u1', 'ads', 2);
    expect(res.status).toHaveBeenCalledWith(201);
    expect(res.json.mock.calls[0][0].data).toEqual({ intents: ['i'] });
  });
  it('rejects unauthenticated and invalid bodies, forwards service errors', async () => {
    const n1 = jest.fn(); await M.createDirectImageIntents(mk({ user: undefined }), mkRes(), n1);
    expect(n1).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 401 }));
    const n2 = jest.fn(); await M.createDirectImageIntents(mk({ body: {} }), mkRes(), n2);
    expect(n2).toHaveBeenCalledWith(expect.objectContaining({ message: 'invalid' }));
    const e = new Error('cloud');
    (createDirectImageUploadIntents as jest.Mock).mockRejectedValue(e);
    const n3 = jest.fn(); await M.createDirectImageIntents(mk({ body: { purpose: 'ads', count: 1 } }), mkRes(), n3);
    expect(n3).toHaveBeenCalledWith(e);
  });
  it.each([['verifyDirectImages', 'DIRECT_UPLOAD_VERIFY_REQUIRES_ATOMIC_BINDING'], ['uploadImages', 'LEGACY_MEDIA_UPLOAD_DISABLED']])('%s stays disabled with 400 %s', async (h, code) => {
    const n = jest.fn(); const res = mkRes();
    await (M as any)[h](mk(), res, n);
    expect(n).toHaveBeenCalledWith(expect.objectContaining({ code, statusCode: 400 }));
    expect(res.json).not.toHaveBeenCalled();
  });
});

describe('storeTypeFieldsController', () => {
  const S: any = storeTypeFieldsService;
  it.each([['getPublic', 'getPublic'], ['getAdmin', 'getAdmin']])('%s', async (h, fn) => {
    S[fn].mockResolvedValue([1]);
    const res = mkRes(); await (ST as any)[h](mk({ params: { storeTypeId: 'st' } }), res, jest.fn());
    expect(S[fn]).toHaveBeenCalledWith('st');
    expect(res.status).toHaveBeenCalledWith(200);
  });
  it('create / update', async () => {
    S.create.mockResolvedValue({ id: 'f' }); S.update.mockResolvedValue({ id: 'f' });
    const r1 = mkRes(); await ST.create(mk({ params: { storeTypeId: 'st' }, body: { k: 1 } }), r1, jest.fn());
    expect(S.create).toHaveBeenCalledWith('st', { k: 1 });
    expect(r1.status).toHaveBeenCalledWith(201);
    const r2 = mkRes(); await ST.update(mk({ params: { storeTypeId: 'st', fieldId: 'f' }, body: { k: 2 } }), r2, jest.fn());
    expect(S.update).toHaveBeenCalledWith('st', 'f', { k: 2 });
    expect(r2.json.mock.calls[0][0].message).toBe('Store type field updated');
  });
  it.each(['getPublic', 'getAdmin', 'create', 'update'])('%s forwards service errors', async h => {
    const e = new Error('svc');
    Object.values(S).forEach((f: any) => f.mockRejectedValue(e));
    const n = jest.fn(); await (ST as any)[h](mk({ params: { storeTypeId: 's', fieldId: 'f' } }), mkRes(), n);
    expect(n).toHaveBeenCalledWith(e);
  });
});

describe('getCachedHomeFeedWithStatus', () => {
  const run = (query: any, auth?: string, uid: string | null = null) => {
    (resolveOptionalUserId as jest.Mock).mockReturnValue(uid);
    (swrGetWithStatus as jest.Mock).mockResolvedValue({ value: 'v', status: 'hit' });
    return getCachedHomeFeedWithStatus(query, auth).then(() => (swrGetWithStatus as jest.Mock).mock.calls.at(-1)![0]);
  };
  it('keys by sha1(user|city) under the versioned prefix, guest vs user vs city differ', async () => {
    const g = await run({}, undefined);
    const g2 = await run({ city: 'Gaza' }, undefined);
    const u = await run({}, 'Bearer x', 'u1');
    expect(g.key.startsWith(HOME_FEED_KEY_PREFIX)).toBe(true);
    expect(new Set([g.key, g2.key, u.key]).size).toBe(3);
    expect(g.key).toBe((await run({}, undefined)).key);
    expect(g).toMatchObject({ name: 'home:feed', hardGenKey: 'home-gen', softGenKey: 'recs-gen' });
    expect(g.softTtlMs()).toBeGreaterThan(0);
  });
  it('build delegates to the home feed service with the resolved user', async () => {
    const o = await run({ city: 'X' }, 'Bearer t', 'u9');
    (homeFeedService.getHomeFeed as jest.Mock).mockResolvedValue('feed');
    await expect(o.build()).resolves.toBe('feed');
    expect(homeFeedService.getHomeFeed).toHaveBeenCalledWith({ city: 'X' }, 'Bearer t', 'u9');
  });
  it('returns the swr value and status', async () => {
    (resolveOptionalUserId as jest.Mock).mockReturnValue(null);
    (swrGetWithStatus as jest.Mock).mockResolvedValue({ value: 'v', status: 'stale' });
    await expect(getCachedHomeFeedWithStatus({} as any, undefined)).resolves.toEqual({ value: 'v', status: 'stale' });
  });
  describe('shouldCache never pins a degraded rail', () => {
    const full = () => ({ bootstrap: { categories: { ads: [], products: [], services: [] } }, featured: { carousel: { ads: [], products: [], stores: [] } } });
    it('caches a complete payload (empty arrays are fine)', async () => {
      const o = await run({}, undefined);
      expect(o.shouldCache(full())).toBe(true);
    });
    it.each([
      ['categories.ads', (v: any) => { v.bootstrap.categories.ads = null; }],
      ['categories.products', (v: any) => { v.bootstrap.categories.products = null; }],
      ['categories.services', (v: any) => { v.bootstrap.categories.services = null; }],
      ['carousel.ads', (v: any) => { v.featured.carousel.ads = null; }],
      ['carousel.products', (v: any) => { v.featured.carousel.products = null; }],
      ['carousel.stores', (v: any) => { v.featured.carousel.stores = null; }],
      ['bootstrap missing', (v: any) => { delete v.bootstrap; }],
      ['categories missing', (v: any) => { v.bootstrap.categories = undefined; }],
      ['featured missing', (v: any) => { delete v.featured; }],
      ['carousel missing', (v: any) => { v.featured.carousel = undefined; }],
    ])('refuses when %s is null/missing', async (_n, mutate) => {
      const o = await run({}, undefined);
      const v: any = full(); mutate(v);
      expect(o.shouldCache(v)).toBe(false);
    });
  });
});
