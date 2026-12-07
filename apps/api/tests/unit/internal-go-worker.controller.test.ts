import { EventEmitter } from 'events';

const prismaMock: any = { marketplaceOrder: { findUnique: jest.fn() } };
jest.mock('../../src/config/prisma', () => ({ prisma: prismaMock }));
jest.mock('../../src/scripts/childJobRunner', () => ({ runProductionScheduledJob: jest.fn(), getProductionScheduledJobScript: jest.fn() }));
jest.mock('../../src/shared/notifications/fcmDeviceTokensRepository', () => ({ fcmDeviceTokensRepository: { findByIdForUser: jest.fn() } }));
jest.mock('../../src/shared/notifications/fcmPushService', () => ({ fcmPushService: { sendToToken: jest.fn() } }));
jest.mock('../../src/shared/notifications/pushService', () => ({ pushService: { sendToSubscriptionForOutbox: jest.fn() } }));
jest.mock('../../src/shared/observability/logger', () => ({ logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() } }));
jest.mock('../../src/shared/notifications/notificationDispatcher', () => ({ notificationDispatcher: { publishCreatedStrict: jest.fn(), publishDurable: jest.fn() } }));
jest.mock('../../src/modules/commerce/marketplace-orders/marketplace-orders.service', () => ({ marketplaceOrdersService: { updateStatus: jest.fn() } }));
jest.mock('../../src/shared/email/processNotificationEmailFallback', () => ({ processNotificationEmailFallback: jest.fn() }));
jest.mock('../../src/modules/engagement/favorites/favorites.repository', () => ({ favoritesRepository: { findUserIdsByAdId: jest.fn() } }));
jest.mock('../../src/modules/engagement/notifications', () => ({ notificationEvents: { onFavoritedAdPriceChanged: jest.fn(), onFavoritedAdSold: jest.fn() } }));
jest.mock('../../src/modules/platform/internal-go-worker/internal-go-worker.validation', () => ({
  parseDurableNotificationsRequest: jest.fn(),
  parseOutboxNotificationsRequest: jest.fn(),
  parsePushTargetRequest: jest.fn(),
  parseScheduledJobRequest: jest.fn(),
}));

import { internalGoWorkerController as c } from '../../src/modules/platform/internal-go-worker/internal-go-worker.controller';
import * as val from '../../src/modules/platform/internal-go-worker/internal-go-worker.validation';
import { runProductionScheduledJob } from '../../src/scripts/childJobRunner';
import { fcmDeviceTokensRepository } from '../../src/shared/notifications/fcmDeviceTokensRepository';
import { fcmPushService } from '../../src/shared/notifications/fcmPushService';
import { pushService } from '../../src/shared/notifications/pushService';
import { notificationDispatcher } from '../../src/shared/notifications/notificationDispatcher';
import { marketplaceOrdersService } from '../../src/modules/commerce/marketplace-orders/marketplace-orders.service';
import { processNotificationEmailFallback } from '../../src/shared/email/processNotificationEmailFallback';
import { favoritesRepository } from '../../src/modules/engagement/favorites/favorites.repository';
import { notificationEvents } from '../../src/modules/engagement/notifications';

const v: any = val;
const mkRes = () => {
  const res: any = new EventEmitter();
  res.headersSent = false; res.destroyed = false; res.writableEnded = false;
  res.status = jest.fn(() => res);
  res.json = jest.fn(() => { res.headersSent = true; return res; });
  return res;
};
const mkReq = (body: any = {}) => { const r: any = new EventEmitter(); r.body = body; return r; };
const bad = (fn: any, error = 'nope') => fn.mockReturnValue({ ok: false, error });
const ok = (fn: any, value: any) => fn.mockReturnValue({ ok: true, value });

beforeEach(() => jest.resetAllMocks());

describe('runScheduledJob', () => {
  it('400 with the validator error and does not run anything', async () => {
    bad(v.parseScheduledJobRequest, 'invalid scheduled job request');
    const res = mkRes();
    await c.runScheduledJob(mkReq(), res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: 'invalid scheduled job request' });
    expect(runProductionScheduledJob).not.toHaveBeenCalled();
  });
  it('runs the job with an abort signal and replies completed', async () => {
    ok(v.parseScheduledJobRequest, { jobName: 'daily', scheduledFor: '2026-01-02' });
    (runProductionScheduledJob as jest.Mock).mockResolvedValue(undefined);
    const res = mkRes();
    await c.runScheduledJob(mkReq(), res);
    const [name, date, signal] = (runProductionScheduledJob as jest.Mock).mock.calls[0];
    expect([name, date]).toEqual(['daily', '2026-01-02']);
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ jobName: 'daily', scheduledFor: '2026-01-02', status: 'completed' });
  });
  it('500 with a generic message (no error details leaked) when the job fails', async () => {
    ok(v.parseScheduledJobRequest, { jobName: 'daily', scheduledFor: '2026-01-02' });
    (runProductionScheduledJob as jest.Mock).mockRejectedValue(new Error('secret db password'));
    const res = mkRes();
    await c.runScheduledJob(mkReq(), res);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ error: 'scheduled job failed' });
  });
  it('non-Error throw is also a 500', async () => {
    ok(v.parseScheduledJobRequest, { jobName: 'd', scheduledFor: '2026-01-02' });
    (runProductionScheduledJob as jest.Mock).mockRejectedValue('str');
    const res = mkRes();
    await c.runScheduledJob(mkReq(), res);
    expect(res.status).toHaveBeenCalledWith(500);
  });
  it('does not write a response when the client already disconnected', async () => {
    ok(v.parseScheduledJobRequest, { jobName: 'd', scheduledFor: '2026-01-02' });
    (runProductionScheduledJob as jest.Mock).mockImplementation(async () => { res.destroyed = true; });
    const res = mkRes();
    await c.runScheduledJob(mkReq(), res);
    expect(res.status).not.toHaveBeenCalled();
  });
  it('does not write a 500 when headers already sent', async () => {
    ok(v.parseScheduledJobRequest, { jobName: 'd', scheduledFor: '2026-01-02' });
    (runProductionScheduledJob as jest.Mock).mockImplementation(async () => { res.headersSent = true; throw new Error('x'); });
    const res = mkRes();
    await c.runScheduledJob(mkReq(), res);
    expect(res.status).not.toHaveBeenCalled();
  });
  it('aborts the job when the connection closes before it finishes, and unhooks listeners after', async () => {
    ok(v.parseScheduledJobRequest, { jobName: 'd', scheduledFor: '2026-01-02' });
    let signal!: AbortSignal;
    (runProductionScheduledJob as jest.Mock).mockImplementation(async (_n: string, _d: string, s: AbortSignal) => { signal = s; res.emit('close'); });
    const res = mkRes(); const req = mkReq();
    await c.runScheduledJob(req, res);
    expect(signal.aborted).toBe(true);
    expect(res.listenerCount('close')).toBe(0);
    expect(req.listenerCount('aborted')).toBe(0);
  });
  it('aborts on request "aborted" too', async () => {
    ok(v.parseScheduledJobRequest, { jobName: 'd', scheduledFor: '2026-01-02' });
    let signal!: AbortSignal;
    const req = mkReq();
    (runProductionScheduledJob as jest.Mock).mockImplementation(async (_n: string, _d: string, s: AbortSignal) => { signal = s; req.emit('aborted'); });
    await c.runScheduledJob(req, mkRes());
    expect(signal.aborted).toBe(true);
  });
  it('does not abort on close after the response has ended', async () => {
    ok(v.parseScheduledJobRequest, { jobName: 'd', scheduledFor: '2026-01-02' });
    let signal!: AbortSignal;
    (runProductionScheduledJob as jest.Mock).mockImplementation(async (_n: string, _d: string, s: AbortSignal) => { signal = s; res.writableEnded = true; res.emit('close'); });
    const res = mkRes();
    await c.runScheduledJob(mkReq(), res);
    expect(signal.aborted).toBe(false);
  });
});

describe('publishOutboxNotifications', () => {
  it('400 on invalid body', async () => {
    bad(v.parseOutboxNotificationsRequest, 'invalid outbox notification callback');
    const res = mkRes();
    await c.publishOutboxNotifications(mkReq(), res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(notificationDispatcher.publishCreatedStrict).not.toHaveBeenCalled();
  });
  it('publishes strictly with an event-scoped source label and reports the count', async () => {
    const notifications = [{ id: '1' }, { id: '2' }];
    ok(v.parseOutboxNotificationsRequest, { eventId: 'ev9', notifications });
    (notificationDispatcher.publishCreatedStrict as jest.Mock).mockResolvedValue(undefined);
    const res = mkRes();
    await c.publishOutboxNotifications(mkReq(), res);
    expect(notificationDispatcher.publishCreatedStrict).toHaveBeenCalledWith(notifications, 'go-worker outbox:ev9');
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ eventId: 'ev9', published: 2, durable: true });
  });
  it('a strict publish failure rejects (so Go retries) rather than answering 200', async () => {
    ok(v.parseOutboxNotificationsRequest, { eventId: 'e', notifications: [{ id: '1' }] });
    (notificationDispatcher.publishCreatedStrict as jest.Mock).mockRejectedValue(new Error('redis'));
    const res = mkRes();
    await expect(c.publishOutboxNotifications(mkReq(), res)).rejects.toThrow('redis');
    expect(res.status).not.toHaveBeenCalled();
  });
});

describe('publishDurableNotifications', () => {
  it('400 on invalid body', async () => {
    bad(v.parseDurableNotificationsRequest);
    const res = mkRes();
    await c.publishDurableNotifications(mkReq(), res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(notificationDispatcher.publishDurable).not.toHaveBeenCalled();
  });
  it('publishes and reports accepted count', async () => {
    ok(v.parseDurableNotificationsRequest, { notificationIds: ['a', 'b', 'c'] });
    (notificationDispatcher.publishDurable as jest.Mock).mockResolvedValue(undefined);
    const res = mkRes();
    await c.publishDurableNotifications(mkReq(), res);
    expect(notificationDispatcher.publishDurable).toHaveBeenCalledWith(prismaMock, ['a', 'b', 'c'], 'inventory-monitor');
    expect(res.json).toHaveBeenCalledWith({ accepted: 3 });
  });
});

describe('processEmailFallback', () => {
  const run = async (body: any) => { const res = mkRes(); await c.processEmailFallback(mkReq(body), res); return res; };
  it.each([
    [{}], [{ userId: '' }], [{ userId: '   ' }], [{ userId: 5 }], [{ userId: 'x'.repeat(129) }],
    [{ userId: 'u', deferrals: -1 }], [{ userId: 'u', deferrals: 3 }], [{ userId: 'u', jobId: 'j'.repeat(129) }],
  ])('400 for %p', async body => {
    const res = await run(body);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: 'invalid email fallback request' });
    expect(processNotificationEmailFallback).not.toHaveBeenCalled();
  });
  it('400 for a missing body', async () => {
    const res = mkRes();
    await c.processEmailFallback({ body: undefined } as any, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });
  it.each([
    [{ userId: ' u1 ' }, ['u1', 0, undefined]],
    [{ userId: 'u1', deferrals: 2, jobId: ' j ' }, ['u1', 2, 'j']],
    [{ userId: 'u1', deferrals: 1.5 }, ['u1', 0, undefined]],
    [{ userId: 'u1', deferrals: '2' }, ['u1', 0, undefined]],
    [{ userId: 'u1', jobId: '   ' }, ['u1', 0, undefined]],
    [{ userId: 'x'.repeat(128), deferrals: 0 }, ['x'.repeat(128), 0, undefined]],
  ])('processes %p', async (body, args) => {
    (processNotificationEmailFallback as jest.Mock).mockResolvedValue(undefined);
    const res = await run(body);
    expect(processNotificationEmailFallback).toHaveBeenCalledWith(...args);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ userId: args[0], status: 'processed' });
  });
});

describe('replayFailedTask', () => {
  const run = async (body: any) => { const res = mkRes(); await c.replayFailedTask(mkReq(body), res); return res; };
  const payload = { adId: 'ad1', title: 'T' };
  it.each([
    [{}], [{ taskId: 't' }], [{ taskId: '', taskType: 'X', payload }],
    [{ taskId: 't', taskType: 'X', payload: null }], [{ taskId: 't', taskType: 'X', payload: [] }],
    [{ taskId: 't', taskType: 'X', payload: 'str' }],
    [{ taskId: 't', taskType: 'X', payload: { title: 'T' } }],
    [{ taskId: 't', taskType: 'X', payload: { adId: 'a' } }],
    [{ taskId: 't', taskType: 'X', payload: { adId: ' ', title: 'T' } }],
    [{ taskId: 't'.repeat(129), taskType: 'X', payload }],
    [{ taskId: 't', taskType: 'X', payload: { adId: 'a'.repeat(129), title: 'T' } }],
    [{ taskId: 't', taskType: 'X', payload: { adId: 'a', title: 'T'.repeat(257) } }],
  ])('400 for %p', async body => {
    const res = await run(body);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: 'invalid failed-task replay payload' });
    expect(notificationEvents.onFavoritedAdSold).not.toHaveBeenCalled();
  });
  it('replays price-change fan-out with the task id as idempotency key', async () => {
    (favoritesRepository.findUserIdsByAdId as jest.Mock).mockReturnValue('RECIPIENTS');
    (notificationEvents.onFavoritedAdPriceChanged as jest.Mock).mockResolvedValue({ count: 4 });
    const res = await run({ taskId: ' t1 ', taskType: 'FAVORITED_AD_PRICE_CHANGED', payload: { adId: ' ad1 ', title: ' T ' } });
    expect(favoritesRepository.findUserIdsByAdId).toHaveBeenCalledWith('ad1');
    expect(notificationEvents.onFavoritedAdPriceChanged).toHaveBeenCalledWith('RECIPIENTS', 'ad1', 'T', undefined, 't1');
    expect(res.json).toHaveBeenCalledWith({ taskId: 't1', status: 'replayed', notificationsCreated: 4 });
  });
  it('replays sold fan-out', async () => {
    (notificationEvents.onFavoritedAdSold as jest.Mock).mockResolvedValue({ count: 0 });
    const res = await run({ taskId: 't1', taskType: 'FAVORITED_AD_SOLD', payload });
    expect(notificationEvents.onFavoritedAdSold).toHaveBeenCalledWith(undefined, 'ad1', 'T', undefined, 't1');
    expect(notificationEvents.onFavoritedAdPriceChanged).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({ taskId: 't1', status: 'replayed', notificationsCreated: 0 });
  });
  it.each([['OTHER'], [''], ['favorited_ad_sold']])('422 for unsupported task type %p', async taskType => {
    const res = await run({ taskId: 't1', taskType, payload });
    expect(res.status).toHaveBeenCalledWith(422);
    expect(res.json).toHaveBeenCalledWith({ error: 'task type is not eligible for automatic replay' });
    expect(notificationEvents.onFavoritedAdSold).not.toHaveBeenCalled();
  });
  it('a missing task type is 422 (payload is valid)', async () => {
    const res = await run({ taskId: 't1', payload });
    expect(res.status).toHaveBeenCalledWith(422);
  });
});

describe('expireMarketplaceOrder', () => {
  const run = async (body: any) => { const res = mkRes(); await c.expireMarketplaceOrder(mkReq(body), res); return res; };
  const pending = { buyerId: 'b1', status: 'PENDING', paymentStatus: 'UNPAID', paymentMethod: 'CARD' };
  it.each([[{}], [{ orderId: '' }], [{ orderId: '  ' }], [{ orderId: 5 }], [{ orderId: 'o'.repeat(129) }]])('400 for %p', async body => {
    const res = await run(body);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: 'invalid orderId' });
    expect(prismaMock.marketplaceOrder.findUnique).not.toHaveBeenCalled();
  });
  it('skips unknown orders', async () => {
    prismaMock.marketplaceOrder.findUnique.mockResolvedValue(null);
    const res = await run({ orderId: 'o1' });
    expect(res.json).toHaveBeenCalledWith({ orderId: 'o1', status: 'skipped', reason: 'not_found' });
    expect(marketplaceOrdersService.updateStatus).not.toHaveBeenCalled();
  });
  it.each([
    ['not pending', { ...pending, status: 'CONFIRMED' }],
    ['already paid', { ...pending, paymentStatus: 'PAID' }],
    ['cash on delivery', { ...pending, paymentMethod: 'CASH_ON_DELIVERY' }],
  ])('skips orders that are %s (never cancels them)', async (_n, order) => {
    prismaMock.marketplaceOrder.findUnique.mockResolvedValue(order);
    const res = await run({ orderId: 'o1' });
    expect(res.json).toHaveBeenCalledWith({ orderId: 'o1', status: 'skipped', reason: 'no_longer_eligible' });
    expect(marketplaceOrdersService.updateStatus).not.toHaveBeenCalled();
  });
  it('cancels an eligible order as its buyer and trims the id', async () => {
    prismaMock.marketplaceOrder.findUnique.mockResolvedValue(pending);
    (marketplaceOrdersService.updateStatus as jest.Mock).mockResolvedValue({});
    const res = await run({ orderId: ' o1 ' });
    expect(prismaMock.marketplaceOrder.findUnique).toHaveBeenCalledWith({ where: { id: 'o1' }, select: { buyerId: true, status: true, paymentStatus: true, paymentMethod: true } });
    expect(marketplaceOrdersService.updateStatus).toHaveBeenCalledWith('b1', 'o1', 'CANCELLED');
    expect(res.json).toHaveBeenCalledWith({ orderId: 'o1', status: 'expired' });
  });
  it('a failed cancel is a no-op when someone moved the order meanwhile', async () => {
    prismaMock.marketplaceOrder.findUnique.mockResolvedValueOnce(pending).mockResolvedValueOnce({ status: 'CONFIRMED' });
    (marketplaceOrdersService.updateStatus as jest.Mock).mockRejectedValue(new Error('conflict'));
    const res = await run({ orderId: 'o1' });
    expect(res.json).toHaveBeenCalledWith({ orderId: 'o1', status: 'skipped', reason: 'concurrent_transition' });
  });
  it('a failed cancel is a no-op when the order vanished', async () => {
    prismaMock.marketplaceOrder.findUnique.mockResolvedValueOnce(pending).mockResolvedValueOnce(null);
    (marketplaceOrdersService.updateStatus as jest.Mock).mockRejectedValue(new Error('gone'));
    const res = await run({ orderId: 'o1' });
    expect(res.json).toHaveBeenCalledWith({ orderId: 'o1', status: 'skipped', reason: 'concurrent_transition' });
  });
  it('a failed cancel on a still-pending order rethrows so Go retries', async () => {
    prismaMock.marketplaceOrder.findUnique.mockResolvedValueOnce(pending).mockResolvedValueOnce({ status: 'PENDING' });
    const e = new Error('db down');
    (marketplaceOrdersService.updateStatus as jest.Mock).mockRejectedValue(e);
    const res = mkRes();
    await expect(c.expireMarketplaceOrder(mkReq({ orderId: 'o1' }), res)).rejects.toBe(e);
    expect(res.status).not.toHaveBeenCalled();
  });
});

describe('pushAdapterHealth', () => {
  it('reports ready', () => {
    const res = mkRes();
    c.pushAdapterHealth({} as any, res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ ready: true });
  });
});

describe('sendPushTarget', () => {
  const payload = { title: 'T', body: 'B', url: '/u', tag: 'g' };
  it('400 on invalid body', async () => {
    bad(v.parsePushTargetRequest, 'invalid push target request');
    const res = mkRes();
    await c.sendPushTarget(mkReq(), res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: 'invalid push target request' });
  });
  it('WEB_PUSH goes through pushService with user and target ids', async () => {
    ok(v.parsePushTargetRequest, { channel: 'WEB_PUSH', userId: 'u1', targetId: 't1', payload });
    (pushService.sendToSubscriptionForOutbox as jest.Mock).mockResolvedValue('sent');
    const res = mkRes();
    await c.sendPushTarget(mkReq(), res);
    expect(pushService.sendToSubscriptionForOutbox).toHaveBeenCalledWith('t1', 'u1', payload);
    expect(fcmDeviceTokensRepository.findByIdForUser).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({ outcome: 'sent' });
  });
  it('FCM looks the token up for that user and sends only title/body/url/tag', async () => {
    ok(v.parsePushTargetRequest, { channel: 'FCM', userId: 'u1', targetId: 't1', payload: { ...payload, extra: 'x' } });
    (fcmDeviceTokensRepository.findByIdForUser as jest.Mock).mockResolvedValue({ token: 'tok' });
    (fcmPushService.sendToToken as jest.Mock).mockResolvedValue('delivered');
    const res = mkRes();
    await c.sendPushTarget(mkReq(), res);
    expect(fcmDeviceTokensRepository.findByIdForUser).toHaveBeenCalledWith('t1', 'u1');
    expect(fcmPushService.sendToToken).toHaveBeenCalledWith({ token: 'tok' }, payload);
    expect(res.json).toHaveBeenCalledWith({ outcome: 'delivered' });
  });
  it('FCM with an unknown token reports missing without sending', async () => {
    ok(v.parsePushTargetRequest, { channel: 'FCM', userId: 'u1', targetId: 't1', payload });
    (fcmDeviceTokensRepository.findByIdForUser as jest.Mock).mockResolvedValue(null);
    const res = mkRes();
    await c.sendPushTarget(mkReq(), res);
    expect(fcmPushService.sendToToken).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({ outcome: 'missing' });
  });
  it.each([
    ['WEB_PUSH', () => (pushService.sendToSubscriptionForOutbox as jest.Mock).mockRejectedValue(new Error('vapid'))],
    ['FCM', () => { (fcmDeviceTokensRepository.findByIdForUser as jest.Mock).mockResolvedValue({}); (fcmPushService.sendToToken as jest.Mock).mockRejectedValue('x'); }],
  ])('%s provider failure -> 503 so the durable target retries', async (channel, setup) => {
    ok(v.parsePushTargetRequest, { channel, userId: 'u1', targetId: 't1', payload });
    setup();
    const res = mkRes();
    await c.sendPushTarget(mkReq(), res);
    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.json).toHaveBeenCalledWith({ error: 'push provider adapter unavailable' });
  });
});
