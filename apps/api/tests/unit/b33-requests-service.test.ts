import { requestsService } from '../../src/modules/classifieds/requests/requests.service';
import { requestsRepository, requestOffersRepository } from '../../src/modules/classifieds/requests/requests.repository';
import { serviceCategoriesRepository } from '../../src/modules/services/service-categories/service-categories.repository';
import { productCategoriesRepository } from '../../src/modules/commerce/product-categories/product-categories.repository';
import { categoriesRepository } from '../../src/modules/classifieds/categories/categories.repository';
import { serviceProvidersRepository } from '../../src/modules/services/service-providers/service-providers.repository';
import { sellersRepository } from '../../src/modules/identity/sellers/sellers.repository';
import { conversationsService } from '../../src/modules/engagement/conversations/conversations.service';
import { notificationEvents } from '../../src/modules/engagement/notifications';
import { serviceTypesRepository } from '../../src/modules/services/service-types/service-types.repository';
import { getServiceTypeCapabilities } from '../../src/modules/services/service-types/service-types.service';
import { consumeDirectImageUploadIntents } from '../../src/shared/media/directImageUpload';
import { prisma } from '../../src/config/prisma';

const px = () => new Proxy({}, { get: (t: any, k: any) => (t[k] ??= jest.fn()) });
jest.mock('../../src/modules/classifieds/requests/requests.repository', () => ({
  requestsRepository: new Proxy({}, { get: (t: any, k: any) => (t[k] ??= jest.fn()) }),
  requestOffersRepository: new Proxy({}, { get: (t: any, k: any) => (t[k] ??= jest.fn()) }),
}));
jest.mock('../../src/modules/services/service-categories/service-categories.repository', () => ({ serviceCategoriesRepository: new Proxy({}, { get: (t: any, k: any) => (t[k] ??= jest.fn()) }) }));
jest.mock('../../src/modules/commerce/product-categories/product-categories.repository', () => ({ productCategoriesRepository: new Proxy({}, { get: (t: any, k: any) => (t[k] ??= jest.fn()) }) }));
jest.mock('../../src/modules/classifieds/categories/categories.repository', () => ({ categoriesRepository: new Proxy({}, { get: (t: any, k: any) => (t[k] ??= jest.fn()) }) }));
jest.mock('../../src/modules/services/service-providers/service-providers.repository', () => ({ serviceProvidersRepository: new Proxy({}, { get: (t: any, k: any) => (t[k] ??= jest.fn()) }) }));
jest.mock('../../src/modules/identity/sellers/sellers.repository', () => ({ sellersRepository: new Proxy({}, { get: (t: any, k: any) => (t[k] ??= jest.fn()) }) }));
jest.mock('../../src/modules/services/service-types/service-types.repository', () => ({ serviceTypesRepository: new Proxy({}, { get: (t: any, k: any) => (t[k] ??= jest.fn()) }) }));
jest.mock('../../src/modules/services/service-types/service-types.service', () => ({ getServiceTypeCapabilities: jest.fn() }));
jest.mock('../../src/modules/engagement/conversations/conversations.service', () => ({ conversationsService: { startFromUser: jest.fn() } }));
jest.mock('../../src/modules/engagement/notifications', () => ({ notificationEvents: { onNewRequestOffer: jest.fn(), onRequestOfferAccepted: jest.fn() } }));
jest.mock('../../src/shared/media/directImageUpload', () => ({ consumeDirectImageUploadIntents: jest.fn() }));
jest.mock('../../src/shared/observability/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.mock('../../src/config/prisma', () => {
  const m = () => new Proxy({}, { get: (t: any, k: any) => (t[k] ??= jest.fn()) });
  return { prisma: { request: m(), requestOffer: m(), user: m(), serviceProviderServiceType: m(), $transaction: jest.fn() } };
});
void px;

const P: any = prisma;
const R: any = requestsRepository;
const O: any = requestOffersRepository;
const code = async (p: Promise<any>) => p.then(() => 'ok', (e: any) => e.code ?? e.message);
const tick = () => new Promise(r => setImmediate(r));

beforeEach(() => {
  jest.resetAllMocks();
  P.$transaction.mockImplementation(async (fn: any) => fn({ request: { findUniqueOrThrow: jest.fn().mockResolvedValue({ id: 'r1', status: 'ACCEPTED' }) } }));
  (notificationEvents.onNewRequestOffer as jest.Mock).mockResolvedValue(undefined);
  (notificationEvents.onRequestOfferAccepted as jest.Mock).mockResolvedValue(undefined);
});

describe('create', () => {
  const base: any = { type: 'PRODUCT', categoryId: 'c1', title: 't', description: 'd', city: 'X' };
  const okCat = () => { (productCategoriesRepository as any).findById.mockResolvedValue({ isActive: true }); R.countOpenByCustomer.mockResolvedValue(0); R.create.mockImplementation(async (_c: any, d: any) => ({ id: 'new', ...d })); };

  it('offline replay returns the existing row; foreign operation id conflicts', async () => {
    P.request.findUnique.mockResolvedValue({ id: 'e', customerId: 'u1' });
    await expect(requestsService.create('u1', base, 'op')).resolves.toMatchObject({ id: 'e' });
    P.request.findUnique.mockResolvedValue({ id: 'e', customerId: 'u2' });
    expect(await code(requestsService.create('u1', base, 'op'))).toBe('OFFLINE_OP_ID_CONFLICT');
  });
  it.each([
    ['SERVICE', serviceCategoriesRepository, null],
    ['SERVICE', serviceCategoriesRepository, { isActive: false }],
    ['PRODUCT', productCategoriesRepository, null],
    ['PRODUCT', productCategoriesRepository, { isActive: false }],
    ['RENTAL', categoriesRepository, null],
  ])('invalid category for %s', async (type, repo: any, val) => {
    repo.findById.mockResolvedValue(val);
    expect(await code(requestsService.create('u1', { ...base, type }))).toBe('INVALID_CATEGORY');
  });
  it('RENTAL with a valid category passes the category gate', async () => {
    (categoriesRepository as any).findById.mockResolvedValue({ id: 'c' });
    R.countOpenByCustomer.mockResolvedValue(0);
    R.create.mockResolvedValue({ id: 'n' });
    await expect(requestsService.create('u1', { ...base, type: 'RENTAL' })).resolves.toEqual({ id: 'n' });
  });
  describe('SERVICE type rules', () => {
    const s: any = { ...base, type: 'SERVICE' };
    const cat = (v: any) => (serviceCategoriesRepository as any).findById.mockResolvedValue(v);
    it('category without service type', async () => {
      cat({ isActive: true });
      expect(await code(requestsService.create('u1', s))).toBe('SERVICE_TYPE_REQUIRED');
    });
    it('service type mismatch', async () => {
      cat({ isActive: true, serviceTypeId: 'st1' });
      expect(await code(requestsService.create('u1', { ...s, serviceTypeId: 'st2' }))).toBe('SERVICE_TYPE_CATEGORY_MISMATCH');
    });
    it.each([null, { isActive: false }])('inactive/missing service type %p', async v => {
      cat({ isActive: true, serviceTypeId: 'st1' });
      (serviceTypesRepository as any).findById.mockResolvedValue(v);
      expect(await code(requestsService.create('u1', s))).toBe('SERVICE_TYPE_INVALID');
    });
    it('quote not supported', async () => {
      cat({ isActive: true, serviceTypeId: 'st1' });
      (serviceTypesRepository as any).findById.mockResolvedValue({ isActive: true, capabilities: {} });
      (getServiceTypeCapabilities as jest.Mock).mockReturnValue({ requestQuote: false });
      expect(await code(requestsService.create('u1', s))).toBe('SERVICE_REQUESTS_NOT_SUPPORTED');
    });
    it('success carries the category service type', async () => {
      cat({ isActive: true, serviceTypeId: 'st1' });
      (serviceTypesRepository as any).findById.mockResolvedValue({ isActive: true, capabilities: {} });
      (getServiceTypeCapabilities as jest.Mock).mockReturnValue({ requestQuote: true });
      R.countOpenByCustomer.mockResolvedValue(0);
      R.create.mockImplementation(async (_c: any, d: any) => d);
      const res: any = await requestsService.create('u1', { ...s, serviceTypeId: 'st1' });
      expect(res.serviceTypeId).toBe('st1');
    });
  });
  it('serviceTypeId on a non-service request is refused', async () => {
    okCat();
    expect(await code(requestsService.create('u1', { ...base, serviceTypeId: 'x' }))).toBe('SERVICE_TYPE_NOT_ALLOWED');
  });
  it('caps open requests at 5', async () => {
    okCat();
    R.countOpenByCustomer.mockResolvedValue(5);
    expect(await code(requestsService.create('u1', base))).toBe('MAX_OPEN_REQUESTS');
  });
  it('direct upload metadata must match', async () => {
    okCat();
    expect(await code(requestsService.create('u1', base, null, [{ url: 'a' } as any], []))).toBe('DIRECT_UPLOAD_INVALID');
    expect(await code(requestsService.create('u1', base, null, [], ['p']))).toBe('DIRECT_UPLOAD_INVALID');
  });
  it('mixing attachedImages and direct uploads is refused', async () => {
    okCat();
    expect(await code(requestsService.create('u1', { ...base, attachedImages: ['x'] }, null, [{ url: 'a' } as any], ['p']))).toBe('MIXED_IMAGE_UPLOAD_MODES');
  });
  it('direct uploads consume intents inside the transaction and use upload urls', async () => {
    okCat();
    const res: any = await requestsService.create('u1', base, null, [{ url: 'U1' } as any], ['p1']);
    expect(consumeDirectImageUploadIntents).toHaveBeenCalledWith(expect.anything(), 'u1', 'requests', ['p1']);
    expect(res.attachedImages).toEqual(['U1']);
  });
  it('expiry defaults to 14 days and honours expiresInDays', async () => {
    okCat();
    const a: any = await requestsService.create('u1', base);
    const b: any = await requestsService.create('u1', { ...base, expiresInDays: 3 });
    const days = (d: Date) => Math.round((d.getTime() - Date.now()) / 864e5);
    expect(days(a.expiresAt)).toBe(14);
    expect(days(b.expiresAt)).toBe(3);
  });
  it('P2002 race resolves to the winner for the same customer, else rethrows', async () => {
    okCat();
    const err = Object.assign(new Error('dup'), { code: 'P2002' });
    P.$transaction.mockRejectedValue(err);
    P.request.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 'w', customerId: 'u1' });
    await expect(requestsService.create('u1', base, 'op')).resolves.toMatchObject({ id: 'w' });
    P.request.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 'w', customerId: 'other' });
    await expect(requestsService.create('u1', base, 'op')).rejects.toBe(err);
    P.request.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
    await expect(requestsService.create('u1', base, 'op')).rejects.toBe(err);
    P.$transaction.mockRejectedValue(new Error('other'));
    await expect(requestsService.create('u1', base)).rejects.toThrow('other');
  });
});

describe('lists', () => {
  it('open feed and my requests paginate with defaults', async () => {
    R.findOpenFeed.mockResolvedValue({ requests: [1], total: 41 });
    R.findManyByCustomerId.mockResolvedValue({ requests: [2], total: 1 });
    O.findManyByOfferer.mockResolvedValue({ offers: [3], total: 25 });
    const a: any = await requestsService.getOpenFeed({} as any);
    const b: any = await requestsService.getMyRequests('u', { page: 2, limit: 5 } as any);
    const c: any = await requestsService.getMyOffers('u', {});
    expect(a.items).toEqual([1]); expect(a.meta).toBeDefined();
    expect(b.items).toEqual([2]); expect(c.items).toEqual([3]);
    expect(R.findManyByCustomerId).toHaveBeenCalledWith('u', { page: 2, limit: 5 });
  });
});

describe('getById visibility', () => {
  const offers = [{ id: 'o1', offererUserId: 'a' }, { id: 'o2', offererUserId: 'b' }];
  const row: any = { id: 'r', customerId: 'own', offers, acceptedOffer: null };
  const active = { isActive: true, sellerProfile: null };
  it('404', async () => {
    R.findById.mockResolvedValue(null);
    expect(await code(requestsService.getById('r'))).toBe('REQUEST_NOT_FOUND');
  });
  it.each([null, { isActive: false }, { isActive: true, sellerProfile: { suspended: true } }])('blocked owner %p', async st => {
    R.findById.mockResolvedValue(row);
    R.findPublicOwnerState.mockResolvedValue(st);
    expect(await code(requestsService.getById('r'))).toBe('PUBLIC_ACCOUNT_BLOCKED');
  });
  it('owner sees all, other viewers only their offer, anonymous none', async () => {
    R.findById.mockResolvedValue(row);
    R.findPublicOwnerState.mockResolvedValue(active);
    expect((await requestsService.getById('r', 'own') as any).offers).toHaveLength(2);
    expect((await requestsService.getById('r', 'a') as any).offers).toEqual([offers[0]]);
    expect((await requestsService.getById('r') as any).offers).toEqual([]);
    expect((await requestsService.getById('r', null) as any).offers).toEqual([]);
  });
  it('viewer with row lacking offers gets an empty list', async () => {
    R.findById.mockResolvedValue({ ...row, offers: undefined });
    R.findPublicOwnerState.mockResolvedValue(active);
    expect((await requestsService.getById('r', 'a') as any).offers).toEqual([]);
  });
  it.each([null, { isActive: false }, { isActive: true, sellerProfile: { suspended: true } }])('hides an accepted offer from a blocked offerer %p', async st => {
    R.findById.mockResolvedValue({ ...row, acceptedOffer: { id: 'x', offererUserId: 'z' } });
    R.findPublicOwnerState.mockResolvedValueOnce(active).mockResolvedValueOnce(st);
    expect((await requestsService.getById('r', 'own') as any).acceptedOffer).toBeNull();
  });
  it('keeps an accepted offer from a visible offerer', async () => {
    const ao = { id: 'x', offererUserId: 'z' };
    R.findById.mockResolvedValue({ ...row, acceptedOffer: ao });
    R.findPublicOwnerState.mockResolvedValue(active);
    expect((await requestsService.getById('r', 'own') as any).acceptedOffer).toBe(ao);
  });
});

describe('cancel', () => {
  it('404, not owner, not open, success', async () => {
    R.findById.mockResolvedValue(null);
    expect(await code(requestsService.cancel('u', 'r'))).toBe('REQUEST_NOT_FOUND');
    R.findById.mockResolvedValue({ customerId: 'x' });
    expect(await code(requestsService.cancel('u', 'r'))).toBe('NOT_YOUR_REQUEST');
    R.findById.mockResolvedValue({ customerId: 'u' });
    R.cancelIfOpen.mockResolvedValue({ count: 0 });
    expect(await code(requestsService.cancel('u', 'r'))).toBe('REQUEST_NOT_OPEN');
    R.cancelIfOpen.mockResolvedValue({ count: 1 });
    R.findRowById.mockResolvedValue({ id: 'r', status: 'CANCELLED' });
    await expect(requestsService.cancel('u', 'r')).resolves.toMatchObject({ status: 'CANCELLED' });
  });
});

describe('submitOffer', () => {
  const future = new Date(Date.now() + 1e7);
  const req = (o: any = {}) => ({ id: 'r', customerId: 'own', status: 'OPEN', type: 'PRODUCT', expiresAt: future, title: 'T', ...o });
  const input: any = { price: 10, message: 'm', meta: { a: 1 } };
  const seller = { id: 'sp', suspended: false };
  const run = (op?: string) => requestsService.submitOffer('u', 'r', input, op);

  it('offline operation id: replay, conflict on other request/user', async () => {
    P.requestOffer.findUnique.mockResolvedValue({ id: 'o', requestId: 'r', offererUserId: 'u' });
    await expect(run('op')).resolves.toMatchObject({ id: 'o' });
    P.requestOffer.findUnique.mockResolvedValue({ id: 'o', requestId: 'other', offererUserId: 'u' });
    expect(await code(run('op'))).toBe('OFFLINE_OP_ID_CONFLICT');
    P.requestOffer.findUnique.mockResolvedValue({ id: 'o', requestId: 'r', offererUserId: 'z' });
    expect(await code(run('op'))).toBe('OFFLINE_OP_ID_CONFLICT');
  });
  it.each([
    [null, 'REQUEST_NOT_FOUND'],
    [req({ status: 'ACCEPTED' }), 'REQUEST_NOT_OPEN'],
    [req({ expiresAt: new Date(Date.now() - 1) }), 'REQUEST_EXPIRED'],
    [req({ customerId: 'u' }), 'CANNOT_OFFER_OWN_REQUEST'],
  ])('request gate %#', async (r, c) => {
    R.findById.mockResolvedValue(r);
    expect(await code(run())).toBe(c);
  });
  it.each([['PRODUCT', 'NOT_A_SELLER'], ['RENTAL', 'NOT_A_SELLER'], ['SERVICE', 'NOT_A_SERVICE_PROVIDER']])('no seller profile for %s', async (type, c) => {
    R.findById.mockResolvedValue(req({ type }));
    (sellersRepository as any).findByUserId.mockResolvedValue(null);
    expect(await code(run())).toBe(c);
  });
  it('suspended seller', async () => {
    R.findById.mockResolvedValue(req());
    (sellersRepository as any).findByUserId.mockResolvedValue({ ...seller, suspended: true });
    expect(await code(run())).toBe('SELLER_SUSPENDED');
  });
  it('service request without a provider record', async () => {
    R.findById.mockResolvedValue(req({ type: 'SERVICE' }));
    (sellersRepository as any).findByUserId.mockResolvedValue(seller);
    (serviceProvidersRepository as any).findBySellerProfileId.mockResolvedValue(null);
    expect(await code(run())).toBe('NOT_A_SERVICE_PROVIDER');
  });
  describe('service type + city checks', () => {
    beforeEach(() => {
      R.findById.mockResolvedValue(req({ type: 'SERVICE', serviceTypeId: 'st', city: 'Gaza' }));
      (sellersRepository as any).findByUserId.mockResolvedValue(seller);
      (serviceProvidersRepository as any).findBySellerProfileId.mockResolvedValue({ id: 'pv', serviceAreaCities: ['Gaza'] });
      P.serviceProviderServiceType.findFirst.mockResolvedValue({ id: 'x' });
      O.findByRequestAndOfferer.mockResolvedValue(null);
      O.create.mockResolvedValue({ id: 'new' });
      P.user.findUnique.mockResolvedValue({ name: 'Ali' });
    });
    it('unsupported service type', async () => {
      P.serviceProviderServiceType.findFirst.mockResolvedValue(null);
      expect(await code(run())).toBe('SERVICE_TYPE_NOT_SUPPORTED');
    });
    it('city not served', async () => {
      (serviceProvidersRepository as any).findBySellerProfileId.mockResolvedValue({ id: 'pv', serviceAreaCities: ['Rafah'] });
      expect(await code(run())).toBe('SERVICE_CITY_NOT_SUPPORTED');
    });
    it('serving provider creates the offer', async () => {
      await expect(run()).resolves.toEqual({ id: 'new' });
    });
    it('request without city skips the city check', async () => {
      R.findById.mockResolvedValue(req({ type: 'SERVICE', serviceTypeId: 'st', city: null }));
      (serviceProvidersRepository as any).findBySellerProfileId.mockResolvedValue({ id: 'pv', serviceAreaCities: [] });
      await expect(run()).resolves.toEqual({ id: 'new' });
    });
  });
  describe('product offers', () => {
    beforeEach(() => {
      R.findById.mockResolvedValue(req());
      (sellersRepository as any).findByUserId.mockResolvedValue(seller);
      O.findByRequestAndOfferer.mockResolvedValue(null);
      P.user.findUnique.mockResolvedValue(null);
    });
    it('revives a withdrawn offer as PENDING (with and without op id, with and without meta)', async () => {
      O.findByRequestAndOfferer.mockResolvedValue({ id: 'o', status: 'WITHDRAWN' });
      P.requestOffer.update.mockResolvedValue({ id: 'o' });
      await run('op2');
      expect(P.requestOffer.update.mock.calls[0][0].data).toMatchObject({ status: 'PENDING', offlineOperationId: 'op2' });
      P.requestOffer.findUnique.mockResolvedValue(null);
      await requestsService.submitOffer('u', 'r', { price: 1, message: 'x' } as any);
      expect('offlineOperationId' in P.requestOffer.update.mock.calls[1][0].data).toBe(false);
    });
    it('non-pending existing offer cannot be revised', async () => {
      O.findByRequestAndOfferer.mockResolvedValue({ id: 'o', status: 'ACCEPTED' });
      expect(await code(run())).toBe('OFFER_NOT_PENDING');
    });
    it('pending offer is updated in place', async () => {
      O.findByRequestAndOfferer.mockResolvedValue({ id: 'o', status: 'PENDING' });
      O.update.mockResolvedValue({ id: 'o' });
      await run();
      expect(O.update).toHaveBeenCalledWith('o', expect.objectContaining({ price: 10 }));
    });
    it('create notifies the owner with the offerer name, falling back to a default', async () => {
      O.create.mockResolvedValue({ id: 'n1' });
      await run();
      expect(notificationEvents.onNewRequestOffer).toHaveBeenCalledWith('own', 'r', 'n1', 'مستخدم', 'T');
      P.user.findUnique.mockResolvedValue({ name: 'Sami' });
      await run();
      expect((notificationEvents.onNewRequestOffer as jest.Mock).mock.calls[1][3]).toBe('Sami');
    });
    it('notification failure is logged, not thrown', async () => {
      O.create.mockResolvedValue({ id: 'n1' });
      (notificationEvents.onNewRequestOffer as jest.Mock).mockRejectedValue(new Error('x'));
      await expect(run()).resolves.toEqual({ id: 'n1' });
      await tick();
      expect(require('../../src/shared/observability/logger').logger.error).toHaveBeenCalled();
    });
    it('P2002 race: same op -> existing; other op -> conflict; none -> rethrow', async () => {
      const err = Object.assign(new Error('dup'), { code: 'P2002' });
      O.create.mockRejectedValue(err);
      P.requestOffer.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 'w', requestId: 'r', offererUserId: 'u' });
      await expect(run('op')).resolves.toMatchObject({ id: 'w' });
      P.requestOffer.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 'w', requestId: 'r', offererUserId: 'z' });
      expect(await code(run('op'))).toBe('OFFLINE_OP_ID_CONFLICT');
      P.requestOffer.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
      await expect(run('op')).rejects.toBe(err);
      await expect(run()).rejects.toBe(err);
    });
  });
});

describe('withdrawOffer', () => {
  it('404 / wrong request / not yours / not pending / success', async () => {
    O.findById.mockResolvedValue(null);
    expect(await code(requestsService.withdrawOffer('u', 'r', 'o'))).toBe('OFFER_NOT_FOUND');
    O.findById.mockResolvedValue({ requestId: 'other', offererUserId: 'u' });
    expect(await code(requestsService.withdrawOffer('u', 'r', 'o'))).toBe('OFFER_NOT_FOUND');
    O.findById.mockResolvedValue({ requestId: 'r', offererUserId: 'z' });
    expect(await code(requestsService.withdrawOffer('u', 'r', 'o'))).toBe('NOT_YOUR_OFFER');
    O.findById.mockResolvedValue({ requestId: 'r', offererUserId: 'u' });
    O.withdrawIfPending.mockResolvedValue({ count: 0 });
    expect(await code(requestsService.withdrawOffer('u', 'r', 'o'))).toBe('OFFER_NOT_PENDING');
    O.withdrawIfPending.mockResolvedValue({ count: 1 });
    O.findOfferById.mockResolvedValue({ id: 'o', status: 'WITHDRAWN' });
    await expect(requestsService.withdrawOffer('u', 'r', 'o')).resolves.toMatchObject({ status: 'WITHDRAWN' });
  });
});

describe('acceptOffer', () => {
  const open = (o: any = {}) => ({ id: 'r', customerId: 'u', status: 'OPEN', expiresAt: new Date(Date.now() + 1e7), title: 'T', ...o });
  const pend = { id: 'o', requestId: 'r', status: 'PENDING', offererUserId: 'off' };
  const run = () => requestsService.acceptOffer('u', 'r', 'o');
  it.each([
    [null, 'REQUEST_NOT_FOUND'],
    [open({ customerId: 'z' }), 'NOT_YOUR_REQUEST'],
    [open({ status: 'CANCELLED' }), 'REQUEST_NOT_OPEN'],
    [open({ expiresAt: new Date(Date.now() - 1) }), 'REQUEST_EXPIRED'],
  ])('request gate %#', async (r, c) => {
    R.findById.mockResolvedValue(r);
    expect(await code(run())).toBe(c);
  });
  it.each([
    [null, 'OFFER_NOT_FOUND'],
    [{ ...pend, requestId: 'x' }, 'OFFER_NOT_FOUND'],
    [{ ...pend, status: 'WITHDRAWN' }, 'OFFER_NOT_PENDING'],
  ])('offer gate %#', async (o, c) => {
    R.findById.mockResolvedValue(open());
    O.findById.mockResolvedValue(o);
    expect(await code(run())).toBe(c);
  });
  it('request without expiry can be accepted', async () => {
    R.findById.mockResolvedValue(open({ expiresAt: null }));
    O.findById.mockResolvedValue(pend);
    R.markAccepted.mockResolvedValue({ count: 1 });
    O.accept.mockResolvedValue({ count: 1 });
    (conversationsService.startFromUser as jest.Mock).mockResolvedValue({ id: 'cv' });
    const res: any = await run();
    expect(res.conversationId).toBe('cv');
  });
  it('lost the request race / offer race inside the transaction', async () => {
    R.findById.mockResolvedValue(open());
    O.findById.mockResolvedValue(pend);
    R.markAccepted.mockResolvedValue({ count: 0 });
    expect(await code(run())).toBe('REQUEST_NOT_OPEN');
    R.markAccepted.mockResolvedValue({ count: 1 });
    O.accept.mockResolvedValue({ count: 0 });
    expect(await code(run())).toBe('OFFER_NOT_PENDING');
    expect(O.declineOthers).not.toHaveBeenCalled();
    expect(notificationEvents.onRequestOfferAccepted).not.toHaveBeenCalled();
  });
  it('accepts, declines others, notifies; conversation/notification failures do not fail it', async () => {
    R.findById.mockResolvedValue(open());
    O.findById.mockResolvedValue(pend);
    R.markAccepted.mockResolvedValue({ count: 1 });
    O.accept.mockResolvedValue({ count: 1 });
    (conversationsService.startFromUser as jest.Mock).mockRejectedValue(new Error('c'));
    (notificationEvents.onRequestOfferAccepted as jest.Mock).mockRejectedValue(new Error('n'));
    const res: any = await run();
    expect(res.conversationId).toBeUndefined();
    expect(O.declineOthers).toHaveBeenCalledWith(expect.anything(), 'r', 'o');
    expect(notificationEvents.onRequestOfferAccepted).toHaveBeenCalledWith('off', 'r', 'o', 'T');
    await tick();
    expect(require('../../src/shared/observability/logger').logger.error).toHaveBeenCalledTimes(2);
  });
});

describe('expireDueRequests', () => {
  it.each([[0, 0], [3, 1]])('count=%i logs %i', async (count, logs) => {
    R.expireDue.mockResolvedValue({ count });
    await expect(requestsService.expireDueRequests()).resolves.toBe(count);
    expect(require('../../src/shared/observability/logger').logger.info).toHaveBeenCalledTimes(logs);
  });
});
