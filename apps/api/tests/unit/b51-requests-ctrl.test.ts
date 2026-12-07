import { requestsController as C } from '../../src/modules/classifieds/requests/requests.controller';
import { requestsService as S } from '../../src/modules/classifieds/requests/requests.service';
import * as V from '../../src/modules/classifieds/requests/requests.validation';
import { requireUser } from '../../src/shared/auth/requireUser';
import { resolveDirectImageUploads } from '../../src/shared/media/directImageUpload';

jest.mock('../../src/modules/classifieds/requests/requests.service', () => ({
  requestsService: new Proxy({}, { get: (t: any, k: any) => (t[k] ??= jest.fn()) }),
}));
jest.mock('../../src/modules/classifieds/requests/requests.validation', () =>
  new Proxy({}, { get: (t: any, k: any) => (t[k] ??= { parse: jest.fn() }) }));
jest.mock('../../src/shared/auth/requireUser', () => ({ requireUser: jest.fn() }));
jest.mock('../../src/shared/media/directImageUpload', () => ({ resolveDirectImageUploads: jest.fn() }));

const sv: any = S; const vs: any = V;
const mkRes = () => { const r: any = {}; r.status = jest.fn(() => r); r.json = jest.fn(() => r); return r; };
const call = async (h: keyof typeof C, req: any = {}) => {
  const res = mkRes(); const next = jest.fn();
  await (C[h] as any)({ params: {}, body: {}, query: {}, headers: {}, ...req }, res, next);
  return { res, next };
};
beforeEach(() => { jest.clearAllMocks(); (requireUser as jest.Mock).mockReturnValue({ userId: 'u1' }); });

describe('create', () => {
  it('creates without direct uploads and passes a null offline op id', async () => {
    vs.createRequestSchema.parse.mockReturnValue({ body: { title: 't' } });
    sv.create.mockResolvedValue({ id: 'r' });
    const { res } = await call('create');
    expect(resolveDirectImageUploads).not.toHaveBeenCalled();
    expect(sv.create).toHaveBeenCalledWith('u1', { title: 't' }, null, undefined, []);
    expect(res.status).toHaveBeenCalledWith(201);
  });
  it('resolves direct image uploads and forwards the offline op id header', async () => {
    vs.createRequestSchema.parse.mockReturnValue({ body: { directImagePublicIds: ['p1'] } });
    (resolveDirectImageUploads as jest.Mock).mockResolvedValue(['up']);
    sv.create.mockResolvedValue({});
    await call('create', { headers: { 'x-offline-op-id': 'op1' } });
    expect(resolveDirectImageUploads).toHaveBeenCalledWith('u1', 'requests', ['p1']);
    expect(sv.create).toHaveBeenCalledWith('u1', expect.anything(), 'op1', ['up'], ['p1']);
  });
  it('falls back to the capitalised offline op header', async () => {
    vs.createRequestSchema.parse.mockReturnValue({ body: {} });
    await call('create', { headers: { 'X-Offline-Op-Id': 'op2' } });
    expect(sv.create.mock.calls[0][2]).toBe('op2');
  });
});

describe('reads', () => {
  it.each([
    ['getOpenFeed', 'getOpenRequestsSchema', 'getOpenFeed', false],
    ['getMyRequests', 'getMyRequestsSchema', 'getMyRequests', true],
    ['getMyOffers', 'getMyOffersSchema', 'getMyOffers', true],
  ])('%s returns items with pagination', async (h, schema, svc, auth) => {
    vs[schema].parse.mockReturnValue({ query: { page: 2 } });
    sv[svc].mockResolvedValue({ items: [1, 2], meta: { total: 2 } });
    const { res } = await call(h as any);
    expect(sv[svc]).toHaveBeenCalledWith(...(auth ? ['u1', { page: 2 }] : [{ page: 2 }]));
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json.mock.calls[0][0].data).toEqual([1, 2]);
    expect(JSON.stringify(res.json.mock.calls[0][0])).toContain('"total":2');
    expect(requireUser).toHaveBeenCalledTimes(auth ? 1 : 0);
  });
  it('getById passes the viewer id when signed in and undefined for anonymous', async () => {
    vs.requestIdSchema.parse.mockReturnValue({ params: { id: 'r1' } });
    sv.getById.mockResolvedValue({ id: 'r1' });
    await call('getById', { user: { userId: 'v1' } });
    expect(sv.getById).toHaveBeenLastCalledWith('r1', 'v1');
    await call('getById');
    expect(sv.getById).toHaveBeenLastCalledWith('r1', undefined);
  });
});

describe('mutations', () => {
  it('cancel', async () => {
    vs.requestIdSchema.parse.mockReturnValue({ params: { id: 'r1' } });
    sv.cancel.mockResolvedValue({ id: 'r1' });
    const { res } = await call('cancel');
    expect(sv.cancel).toHaveBeenCalledWith('u1', 'r1'); expect(res.status).toHaveBeenCalledWith(200);
  });
  it('submitOffer is 201 and forwards the offline op id (or null)', async () => {
    vs.submitOfferSchema.parse.mockReturnValue({ params: { id: 'r1' }, body: { price: 5 } });
    sv.submitOffer.mockResolvedValue({ id: 'o' });
    const a = await call('submitOffer', { headers: { 'x-offline-op-id': 'op' } });
    expect(sv.submitOffer).toHaveBeenLastCalledWith('u1', 'r1', { price: 5 }, 'op');
    expect(a.res.status).toHaveBeenCalledWith(201);
    await call('submitOffer');
    expect(sv.submitOffer).toHaveBeenLastCalledWith('u1', 'r1', { price: 5 }, null);
    await call('submitOffer', { headers: { 'X-Offline-Op-Id': 'cap' } });
    expect(sv.submitOffer.mock.calls[2][3]).toBe('cap');
  });
  it.each([['withdrawOffer', 'withdrawOffer', 'Offer withdrawn'], ['acceptOffer', 'acceptOffer', 'Offer accepted']])('%s', async (h, svc, msg) => {
    vs.offerParamsSchema.parse.mockReturnValue({ params: { id: 'r1', offerId: 'o1' } });
    sv[svc].mockResolvedValue({ ok: 1 });
    const { res } = await call(h as any);
    expect(sv[svc]).toHaveBeenCalledWith('u1', 'r1', 'o1');
    expect(res.json.mock.calls[0][0].message).toBe(msg);
  });
});

describe('error forwarding', () => {
  it.each([
    ['create', 'createRequestSchema'], ['getOpenFeed', 'getOpenRequestsSchema'], ['getMyRequests', 'getMyRequestsSchema'],
    ['getMyOffers', 'getMyOffersSchema'], ['getById', 'requestIdSchema'], ['cancel', 'requestIdSchema'],
    ['submitOffer', 'submitOfferSchema'], ['withdrawOffer', 'offerParamsSchema'], ['acceptOffer', 'offerParamsSchema'],
  ])('%s forwards validation errors', async (h, schema) => {
    const e = new Error('bad'); vs[schema].parse.mockImplementation(() => { throw e; });
    const { next, res } = await call(h as any);
    expect(next).toHaveBeenCalledWith(e); expect(res.status).not.toHaveBeenCalled();
  });
  it.each(['create', 'getMyRequests', 'getMyOffers', 'cancel', 'submitOffer', 'withdrawOffer', 'acceptOffer'])('%s requires auth', async h => {
    const e = new Error('401'); (requireUser as jest.Mock).mockImplementation(() => { throw e; });
    const { next } = await call(h as any);
    expect(next).toHaveBeenCalledWith(e);
  });
  it('forwards service errors', async () => {
    vs.requestIdSchema.parse.mockReturnValue({ params: { id: 'r' } });
    const e = new Error('svc'); sv.getById.mockRejectedValue(e);
    expect((await call('getById')).next).toHaveBeenCalledWith(e);
  });
});
