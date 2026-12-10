/** Coverage batch 23: appointments.service branches. */
jest.mock('../../src/modules/services/appointments/appointments.repository', () => ({ appointmentsRepository: new Proxy({}, { get: (t: any, k: string) => (t[k] ??= jest.fn()) }) }));
jest.mock('../../src/modules/identity/sellers/sellers.repository', () => ({ sellersRepository: new Proxy({}, { get: (t: any, k: string) => (t[k] ??= jest.fn()) }) }));
jest.mock('../../src/modules/services/service-providers/service-providers.repository', () => ({ serviceProvidersRepository: new Proxy({}, { get: (t: any, k: string) => (t[k] ??= jest.fn()) }) }));
jest.mock('../../src/modules/services/service-requests/service-requests.repository', () => ({ serviceRequestsRepository: new Proxy({}, { get: (t: any, k: string) => (t[k] ??= jest.fn()) }) }));
jest.mock('../../src/modules/services/service-types/service-types.repository', () => ({ serviceTypesRepository: new Proxy({}, { get: (t: any, k: string) => (t[k] ??= jest.fn()) }) }));
jest.mock('../../src/modules/trust/blocked-users', () => ({ blockedUsersService: { isBlockedEitherDirection: jest.fn() } }));
jest.mock('../../src/modules/engagement/notifications/notifications.service', () => ({ notificationEvents: { onAppointmentChanged: jest.fn() } }));
jest.mock('../../src/modules/engagement/activity', () => ({
  activityService: { record: jest.fn() },
  activityTemplates: { appointmentBooked: jest.fn(() => ({ t: 'booked' })), appointmentCancelled: jest.fn(() => ({ t: 'cancelled' })) },
}));
jest.mock('../../src/modules/services/service-providers/provider-scheduling', () => ({ providerSchedulingService: { isDayOff: jest.fn(), countDayBookings: jest.fn() } }));
jest.mock('../../src/shared/locks/providerScheduleLock', () => ({ withProviderScheduleLock: jest.fn(async (_id: string, fn: () => Promise<unknown>) => fn()) }));
jest.mock('../../src/shared/observability/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() } }));

import { appointmentsService as svc } from '../../src/modules/services/appointments/appointments.service';
import { appointmentsRepository as aRepo } from '../../src/modules/services/appointments/appointments.repository';
import { sellersRepository as sRepo } from '../../src/modules/identity/sellers/sellers.repository';
import { serviceProvidersRepository as pRepo } from '../../src/modules/services/service-providers/service-providers.repository';
import { serviceRequestsRepository as rRepo } from '../../src/modules/services/service-requests/service-requests.repository';
import { serviceTypesRepository as tRepo } from '../../src/modules/services/service-types/service-types.repository';
import { blockedUsersService as blocked } from '../../src/modules/trust/blocked-users';
import { notificationEvents as notif } from '../../src/modules/engagement/notifications/notifications.service';
import { activityService } from '../../src/modules/engagement/activity';
import { providerSchedulingService as sched } from '../../src/modules/services/service-providers/provider-scheduling';
import { logger } from '../../src/shared/observability/logger';
import { prisma } from '../../src/config/prisma';

const m = (f: unknown) => f as jest.Mock;
const day = { open: '06:00', close: '23:00' };
const wh = { sun: day, mon: day, tue: day, wed: day, thu: day, fri: day, sat: day };
const prov = (o: any = {}) => ({ id: 'prov1', sellerProfileId: 'sp1', workingHours: wh, maxAppointmentsPerDay: null, ...o });
const input = { scheduledStart: new Date('2099-08-01T10:00:00Z'), scheduledEnd: new Date('2099-08-01T11:00:00Z'), notes: 'n' } as any;
const appt = { id: 'a1', providerId: 'prov1', requestId: null, status: 'SCHEDULED', scheduledStart: input.scheduledStart, scheduledEnd: input.scheduledEnd } as any;
const req = (o: any = {}) => ({
  id: 'r1', status: 'ACCEPTED', customerId: 'cust', listing: { providerId: 'prov1', serviceTypeId: 'st1', title: 'L', depositAmount: null, provider: { sellerProfile: { userId: 'provUser' } } }, ...o,
});

beforeEach(() => {
  jest.resetAllMocks();
  m(sRepo.findByUserId).mockResolvedValue({ id: 'sp1', userId: 'provUser', suspended: false });
  m(pRepo.findBySellerProfileId).mockResolvedValue(prov());
  m(pRepo.findById).mockResolvedValue(prov());
  m(tRepo.findById).mockResolvedValue({ isActive: true, capabilities: { appointments: true } });
  m(blocked.isBlockedEitherDirection).mockResolvedValue(false);
  m(aRepo.findOverlapping).mockResolvedValue(null);
  m(aRepo.create).mockResolvedValue(appt);
  m(sched.isDayOff).mockResolvedValue(false);
  m(sched.countDayBookings).mockResolvedValue(0);
  m(notif.onAppointmentChanged).mockResolvedValue(null);
  const { withProviderScheduleLock } = require('../../src/shared/locks/providerScheduleLock');
  m(withProviderScheduleLock).mockImplementation(async (_i: string, fn: () => Promise<unknown>) => fn());
  const act = require('../../src/modules/engagement/activity');
  m(act.activityTemplates.appointmentBooked).mockReturnValue({ t: 'booked' });
  m(act.activityTemplates.appointmentCancelled).mockReturnValue({ t: 'cancelled' });
});

const rej = async (p: Promise<unknown>) => (await p.then(() => ({}), e => e)) as any;

describe('createAppointment: provider resolution', () => {
  it('no seller profile', async () => { m(sRepo.findByUserId).mockResolvedValue(null); expect((await rej(svc.createAppointment('u', input))).message).toMatch(/seller profile/); });
  it('suspended seller', async () => { m(sRepo.findByUserId).mockResolvedValue({ id: 'sp1', suspended: true }); expect((await rej(svc.createAppointment('u', input))).code).toBe('SELLER_SUSPENDED'); });
  it('no provider profile', async () => { m(pRepo.findBySellerProfileId).mockResolvedValue(null); expect((await rej(svc.createAppointment('u', input))).message).toMatch(/provider profile/); });
  it('standalone booking succeeds and records activity, no notifications', async () => {
    await expect(svc.createAppointment('provUser', input)).resolves.toBe(appt);
    expect(aRepo.create).toHaveBeenCalledWith('prov1', { requestId: undefined, scheduledStart: input.scheduledStart, scheduledEnd: input.scheduledEnd, notes: 'n', depositAmount: null });
    expect(activityService.record).toHaveBeenCalledWith({ userId: 'provUser', t: 'booked' });
    expect(notif.onAppointmentChanged).not.toHaveBeenCalled();
  });
});

describe('createAppointment: linked request', () => {
  const withReq = { ...input, requestId: 'r1' };
  it('request missing', async () => { m(rRepo.findById).mockResolvedValue(null); expect((await rej(svc.createAppointment('provUser', withReq))).code).toBe('SERVICE_REQUEST_NOT_FOUND'); });
  it.each(['PENDING', 'COMPLETED', 'CANCELLED', 'DECLINED'])('rejects status %s', async s => {
    m(rRepo.findById).mockResolvedValue(req({ status: s }));
    expect((await rej(svc.createAppointment('provUser', withReq))).message).toMatch(/accepted request/);
  });
  it('customer path: provider missing', async () => {
    m(rRepo.findById).mockResolvedValue(req()); m(pRepo.findById).mockResolvedValue(null);
    expect((await rej(svc.createAppointment('cust', withReq))).code).toBe('SERVICE_PROVIDER_NOT_FOUND');
  });
  it('provider path: request for another provider', async () => {
    m(rRepo.findById).mockResolvedValue(req({ listing: { ...req().listing, providerId: 'other' } }));
    expect((await rej(svc.createAppointment('provUser', withReq))).code).toBe('NOT_YOUR_SERVICE_REQUEST');
  });
  it.each([[null], [{ isActive: false, capabilities: {} }]])('service type invalid %j', async t => {
    m(rRepo.findById).mockResolvedValue(req()); m(tRepo.findById).mockResolvedValue(t);
    expect((await rej(svc.createAppointment('provUser', withReq))).code).toBe('SERVICE_TYPE_INVALID');
  });
  it('service type without appointments capability', async () => {
    m(rRepo.findById).mockResolvedValue(req()); m(tRepo.findById).mockResolvedValue({ isActive: true, capabilities: { appointments: false } });
    expect((await rej(svc.createAppointment('provUser', withReq))).code).toBe('APPOINTMENTS_NOT_SUPPORTED');
  });
  it('blocked counterparty (customer acting -> checks provider user; provider acting -> checks customer)', async () => {
    m(rRepo.findById).mockResolvedValue(req()); m(blocked.isBlockedEitherDirection).mockResolvedValue(true);
    expect((await rej(svc.createAppointment('cust', withReq))).code).toBe('USER_BLOCKED');
    expect(blocked.isBlockedEitherDirection).toHaveBeenLastCalledWith('cust', 'provUser');
    expect((await rej(svc.createAppointment('provUser', withReq))).code).toBe('USER_BLOCKED');
    expect(blocked.isBlockedEitherDirection).toHaveBeenLastCalledWith('provUser', 'cust');
  });
  it('provider booking notifies the customer only; deposit snapshotted', async () => {
    m(rRepo.findById).mockResolvedValue(req({ listing: { ...req().listing, depositAmount: '25.50' } }));
    await svc.createAppointment('provUser', withReq);
    expect(aRepo.create).toHaveBeenCalledWith('prov1', expect.objectContaining({ requestId: 'r1', depositAmount: 25.5 }));
    expect(notif.onAppointmentChanged).toHaveBeenCalledTimes(1);
    expect(notif.onAppointmentChanged).toHaveBeenCalledWith('cust', 'r1', 'L', 'booked', appt.scheduledStart, 'customer', 'a1');
  });
  it('customer booking notifies the provider only (not themselves)', async () => {
    m(rRepo.findById).mockResolvedValue(req());
    await svc.createAppointment('cust', withReq);
    expect(notif.onAppointmentChanged).toHaveBeenCalledTimes(1);
    expect(notif.onAppointmentChanged).toHaveBeenCalledWith('provUser', 'r1', 'L', 'booked', appt.scheduledStart, 'provider', 'a1');
  });
  it('notification failures are logged, never thrown (both recipients)', async () => {
    m(rRepo.findById).mockResolvedValue(req({ customerId: 'cust' }));
    m(notif.onAppointmentChanged).mockRejectedValue(new Error('down'));
    await expect(svc.createAppointment('cust', withReq)).resolves.toBe(appt);
    await new Promise(r => setImmediate(r));
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('notify provider'), expect.anything());
    m(notif.onAppointmentChanged).mockRejectedValue(new Error('down'));
    await svc.createAppointment('provUser', withReq);
    await new Promise(r => setImmediate(r));
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('APPOINTMENT_UPDATE'), expect.anything());
  });
  it('P2002 on a request-linked create -> REQUEST_ALREADY_SCHEDULED; without requestId it is rethrown', async () => {
    m(rRepo.findById).mockResolvedValue(req());
    m(aRepo.create).mockRejectedValue({ code: 'P2002' });
    expect((await rej(svc.createAppointment('provUser', withReq))).code).toBe('REQUEST_ALREADY_SCHEDULED');
    expect((await rej(svc.createAppointment('provUser', input))).code).toBe('P2002');
  });
});

describe('createAppointment: schedule checks', () => {
  it('outside working hours', async () => {
    m(pRepo.findBySellerProfileId).mockResolvedValue(prov({ workingHours: { sun: { open: '01:00', close: '02:00' } } }));
    expect((await rej(svc.createAppointment('u', input))).code).toBe('OUTSIDE_WORKING_HOURS');
  });
  it('no working hours configured skips the check', async () => {
    m(pRepo.findBySellerProfileId).mockResolvedValue(prov({ workingHours: null }));
    await expect(svc.createAppointment('u', input)).resolves.toBe(appt);
  });
  it('pre-check conflict', async () => { m(aRepo.findOverlapping).mockResolvedValue(appt); expect((await rej(svc.createAppointment('u', input))).code).toBe('TIME_SLOT_ALREADY_BOOKED'); });
  it('race: conflict appears inside the lock', async () => {
    m(aRepo.findOverlapping).mockResolvedValueOnce(null).mockResolvedValueOnce(appt);
    expect((await rej(svc.createAppointment('u', input))).code).toBe('TIME_SLOT_ALREADY_BOOKED');
    expect(aRepo.create).not.toHaveBeenCalled();
  });
  it('provider time off', async () => { m(sched.isDayOff).mockResolvedValue(true); expect((await rej(svc.createAppointment('u', input))).code).toBe('PROVIDER_TIME_OFF'); });
  it.each([[2, 2, true], [2, 5, true], [2, 1, false], [0, 0, true]])('cap %i with %i booked -> limited=%s', async (cap, booked, limited) => {
    m(pRepo.findBySellerProfileId).mockResolvedValue(prov({ maxAppointmentsPerDay: cap })); m(sched.countDayBookings).mockResolvedValue(booked);
    const e = await rej(svc.createAppointment('u', input));
    if (limited) expect(e.code).toBe('DAILY_LIMIT_REACHED'); else expect(e.code).toBeUndefined();
  });
  it.each([
    ['pg exclusion 23P01', { code: '23P01' }],
    ['P2004 with constraint name in meta', { code: 'P2004', meta: { c: 'appointments_no_scheduled_overlap_excl' } }],
    ['P2010 with constraint name in message', { code: 'P2010', message: 'violates appointments_no_scheduled_overlap_excl' }],
    ['P2010 with 23P01 in message', { code: 'P2010', message: 'code 23P01' }],
  ])('overlap constraint: %s -> TIME_SLOT_ALREADY_BOOKED', async (_n, err) => {
    m(aRepo.create).mockRejectedValue(err);
    expect((await rej(svc.createAppointment('u', input))).code).toBe('TIME_SLOT_ALREADY_BOOKED');
  });
  it.each([
    ['P2004 unrelated', { code: 'P2004', meta: { x: 1 }, message: 'other' }],
    ['other code', { code: 'P2025' }], ['plain Error', new Error('boom')],
  ])('non-overlap error %s is rethrown unchanged', async (_n, err) => {
    m(aRepo.create).mockRejectedValue(err);
    expect(await rej(svc.createAppointment('u', input))).toBe(err);
  });
  it('unserialisable meta (BigInt) does not mask the error', async () => {
    const err = { code: 'P2004', meta: { n: BigInt(1) }, message: 'x' };
    m(aRepo.create).mockRejectedValue(err);
    expect(await rej(svc.createAppointment('u', input))).toBe(err);
  });
  it('non-object error is rethrown', async () => {
    m(aRepo.create).mockRejectedValue('str');
    expect(await rej(svc.createAppointment('u', input))).toBe('str');
  });
});

describe('setDepositPaid', () => {
  it('updates and returns the fresh row', async () => {
    m(aRepo.setDepositPaid).mockResolvedValue({ count: 1 }); m(aRepo.findById).mockResolvedValue(appt);
    await expect(svc.setDepositPaid('provUser', 'a1', true)).resolves.toBe(appt);
    expect(aRepo.setDepositPaid).toHaveBeenCalledWith('a1', 'prov1', true);
  });
  it.each([[0], [2]])('count %i -> not found', async c => {
    m(aRepo.setDepositPaid).mockResolvedValue({ count: c });
    expect((await rej(svc.setDepositPaid('provUser', 'a1', false))).code).toBe('APPOINTMENT_DEPOSIT_NOT_FOUND');
  });
  it('requires a provider', async () => { m(sRepo.findByUserId).mockResolvedValue(null); expect((await rej(svc.setDepositPaid('u', 'a1', true))).message).toMatch(/seller profile/); });
});

describe('getMyAppointments', () => {
  it('provider user: passes provider id and defaults paging', async () => {
    m(aRepo.findManyByUserId).mockResolvedValue({ appointments: [appt], total: 45 });
    const r = await svc.getMyAppointments('provUser', {} as any);
    expect(aRepo.findManyByUserId).toHaveBeenCalledWith('prov1', 'provUser', {});
    expect(r.items).toEqual([appt]); expect(r.meta).toMatchObject({ total: 45, page: 1, limit: 20 });
  });
  it('non-seller: null provider id; explicit paging honoured', async () => {
    m(sRepo.findByUserId).mockResolvedValue(null); m(aRepo.findManyByUserId).mockResolvedValue({ appointments: [], total: 0 });
    const r = await svc.getMyAppointments('c', { page: 3, limit: 5 } as any);
    expect(aRepo.findManyByUserId).toHaveBeenCalledWith(null, 'c', { page: 3, limit: 5 });
    expect(r.meta).toMatchObject({ page: 3, limit: 5 });
  });
  it('seller without provider profile -> null provider id', async () => {
    m(pRepo.findBySellerProfileId).mockResolvedValue(null); m(aRepo.findManyByUserId).mockResolvedValue({ appointments: [], total: 0 });
    await svc.getMyAppointments('provUser', {} as any);
    expect(aRepo.findManyByUserId).toHaveBeenCalledWith(null, 'provUser', {});
  });
});

describe('updateAppointmentStatus', () => {
  const upd = (status: string, userId = 'provUser') => svc.updateAppointmentStatus(userId, 'a1', status as any);
  beforeEach(() => { m(aRepo.findById).mockResolvedValue(appt); m(aRepo.updateStatus).mockImplementation(async (_i: string, s: string) => ({ ...appt, status: s })); });
  it('not found', async () => { m(aRepo.findById).mockResolvedValue(null); expect((await rej(upd('COMPLETED'))).code).toBe('BOOKING_NOT_FOUND'); });
  it('suspended provider is blocked', async () => {
    m(sRepo.findByUserId).mockResolvedValue({ id: 'sp1', suspended: true });
    expect((await rej(upd('COMPLETED'))).code).toBe('SELLER_SUSPENDED');
  });
  it('stranger is forbidden (no request link)', async () => {
    m(pRepo.findBySellerProfileId).mockResolvedValue(prov({ id: 'other' }));
    expect((await rej(upd('COMPLETED', 'x'))).code).toBe('NOT_YOUR_APPOINTMENT');
  });
  it('stranger with a request owned by someone else is forbidden', async () => {
    m(aRepo.findById).mockResolvedValue({ ...appt, requestId: 'r1' }); m(rRepo.findById).mockResolvedValue(req());
    m(sRepo.findByUserId).mockResolvedValue(null);
    expect((await rej(upd('CANCELLED', 'x'))).code).toBe('NOT_YOUR_APPOINTMENT');
  });
  it('customer may only cancel', async () => {
    m(aRepo.findById).mockResolvedValue({ ...appt, requestId: 'r1' }); m(rRepo.findById).mockResolvedValue(req()); m(sRepo.findByUserId).mockResolvedValue(null);
    expect((await rej(upd('COMPLETED', 'cust'))).code).toBe('CUSTOMER_APPOINTMENT_ACTION_NOT_ALLOWED');
    expect((await rej(upd('NO_SHOW', 'cust'))).code).toBe('CUSTOMER_APPOINTMENT_ACTION_NOT_ALLOWED');
  });
  it.each(['COMPLETED', 'CANCELLED', 'NO_SHOW'])('already %s cannot change', async s => {
    m(aRepo.findById).mockResolvedValue({ ...appt, status: s });
    expect((await rej(upd('CANCELLED'))).code).toBe('APPOINTMENT_NOT_SCHEDULED');
    expect(aRepo.updateStatus).not.toHaveBeenCalled();
  });
  it('provider cancel without request: activity recorded, no notification', async () => {
    await upd('CANCELLED');
    expect(activityService.record).toHaveBeenCalledWith({ userId: 'provUser', t: 'cancelled' });
    expect(notif.onAppointmentChanged).not.toHaveBeenCalled();
  });
  it.each([['COMPLETED', 'completed'], ['NO_SHOW', 'no_show'], ['CANCELLED', 'cancelled']])('provider %s with request notifies customer as %s', async (s, kind) => {
    m(aRepo.findById).mockResolvedValue({ ...appt, requestId: 'r1' }); m(rRepo.findById).mockResolvedValue(req());
    await upd(s);
    expect(notif.onAppointmentChanged).toHaveBeenCalledWith('cust', 'r1', 'L', kind, appt.scheduledStart, 'customer', 'a1');
    expect(activityService.record).toHaveBeenCalledTimes(s === 'CANCELLED' ? 1 : 0);
  });
  it('customer cancel notifies the provider user', async () => {
    m(aRepo.findById).mockResolvedValue({ ...appt, requestId: 'r1' }); m(rRepo.findById).mockResolvedValue(req()); m(sRepo.findByUserId).mockResolvedValue(null);
    await upd('CANCELLED', 'cust');
    expect(notif.onAppointmentChanged).toHaveBeenCalledWith('provUser', 'r1', 'L', 'cancelled', appt.scheduledStart, 'provider', 'a1');
  });
  it('a suspended seller who is the customer can still cancel', async () => {
    m(aRepo.findById).mockResolvedValue({ ...appt, requestId: 'r1' }); m(rRepo.findById).mockResolvedValue(req({ customerId: 'provUser' }));
    m(pRepo.findBySellerProfileId).mockResolvedValue(prov({ id: 'other' })); m(sRepo.findByUserId).mockResolvedValue({ id: 'sp1', suspended: true });
    await expect(upd('CANCELLED')).resolves.toMatchObject({ status: 'CANCELLED' });
  });
  it('linked request that no longer exists leaves a non-provider forbidden', async () => {
    m(aRepo.findById).mockResolvedValue({ ...appt, requestId: 'r1' }); m(rRepo.findById).mockResolvedValue(null); m(sRepo.findByUserId).mockResolvedValue(null);
    expect((await rej(upd('CANCELLED', 'cust'))).code).toBe('NOT_YOUR_APPOINTMENT');
  });
  it('notification rejection is logged only', async () => {
    m(aRepo.findById).mockResolvedValue({ ...appt, requestId: 'r1' }); m(rRepo.findById).mockResolvedValue(req());
    m(notif.onAppointmentChanged).mockRejectedValue(new Error('x'));
    await expect(upd('COMPLETED')).resolves.toBeDefined();
    await new Promise(r => setImmediate(r));
    expect(logger.error).toHaveBeenCalled();
  });
});

describe('getAvailability', () => {
  const D = '2099-08-03'; // Monday
  const free = (d = D) => svc.getAvailability('prov1', d);
  const ap = (s: string, e: string) => ({ scheduledStart: new Date(s), scheduledEnd: new Date(e) });
  // getAvailability also gates on the owner user's isActive bit (batch-2 audit), read via prisma.user.
  let findUser: jest.SpyInstance;
  beforeEach(() => {
    m(sRepo.findById).mockResolvedValue({ suspended: false });
    m(aRepo.findManyInRange).mockResolvedValue([]);
    findUser = jest.spyOn(prisma.user, 'findUnique').mockResolvedValue({ isActive: true } as any);
  });
  afterEach(() => { findUser.mockRestore(); });
  it('provider missing', async () => { m(pRepo.findById).mockResolvedValue(null); expect((await rej(free())).code).toBe('SERVICE_PROVIDER_NOT_FOUND'); });
  it('suspended owner is hidden as not found', async () => { m(sRepo.findById).mockResolvedValue({ suspended: true }); expect((await rej(free())).code).toBe('SERVICE_PROVIDER_NOT_FOUND'); });
  it('inactive owner user is hidden as not found', async () => {
    findUser.mockResolvedValue({ isActive: false });
    expect((await rej(free())).code).toBe('SERVICE_PROVIDER_NOT_FOUND');
    expect(aRepo.findManyInRange).not.toHaveBeenCalled();
  });
  it('missing owner user row is hidden as not found', async () => {
    findUser.mockResolvedValue(null);
    expect((await rej(free())).code).toBe('SERVICE_PROVIDER_NOT_FOUND');
  });
  it('missing owner row is tolerated', async () => { m(sRepo.findById).mockResolvedValue(null); expect((await free()).available).toBe(true); });
  it.each(['2099-13-40', 'nope', '2099-02-30'])('invalid date %s -> unavailable', async d => {
    expect(await free(d)).toEqual({ date: d, available: false, freeRanges: [] });
  });
  it('no working hours / closed that weekday -> unavailable', async () => {
    m(pRepo.findById).mockResolvedValue(prov({ workingHours: null }));
    expect((await free()).available).toBe(false);
    m(pRepo.findById).mockResolvedValue(prov({ workingHours: { sun: day } }));
    expect((await free()).available).toBe(false);
    expect(aRepo.findManyInRange).not.toHaveBeenCalled();
  });
  it('day off -> unavailable', async () => { m(sched.isDayOff).mockResolvedValue(true); expect((await free()).available).toBe(false); expect(aRepo.findManyInRange).not.toHaveBeenCalled(); });
  it('daily cap reached -> unavailable; under cap continues', async () => {
    m(pRepo.findById).mockResolvedValue(prov({ maxAppointmentsPerDay: 2 })); m(sched.countDayBookings).mockResolvedValue(2);
    expect((await free()).available).toBe(false);
    m(sched.countDayBookings).mockResolvedValue(1);
    expect((await free()).available).toBe(true);
  });
  it('empty day is one free range covering the working window', async () => {
    const r = await free();
    expect(r.available).toBe(true); expect(r.freeRanges).toHaveLength(1);
    const [s, e] = [new Date(r.freeRanges[0].start), new Date(r.freeRanges[0].end)];
    expect((e.getTime() - s.getTime()) / 3600000).toBe(17);
  });
  it('subtracts booked intervals, merges overlaps, clips to the window', async () => {
    const base = (await free()).freeRanges[0];
    const s = new Date(base.start).getTime(), h = 3600000;
    const iso = (n: number) => new Date(s + n * h).toISOString();
    m(aRepo.findManyInRange).mockResolvedValue([
      ap(iso(-2), iso(1)),        // starts before window
      ap(iso(3), iso(5)),
      ap(iso(4), iso(6)),         // overlaps previous
      ap(iso(5), iso(5.5)),       // fully inside previous: ignored
      ap(iso(7), iso(8)),
      ap(iso(16), iso(30)),       // runs past window
    ]);
    const r = await free();
    expect(r.freeRanges).toEqual([
      { start: iso(1), end: iso(3) }, { start: iso(6), end: iso(7) }, { start: iso(8), end: iso(16) },
    ]);
    expect(r.available).toBe(true);
  });
  it('fully booked day -> available false', async () => {
    const base = (await free()).freeRanges[0];
    m(aRepo.findManyInRange).mockResolvedValue([ap(base.start, base.end)]);
    expect(await free()).toEqual({ date: D, available: false, freeRanges: [] });
  });
});
