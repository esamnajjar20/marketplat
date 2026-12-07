import { internalGoWorkerController as C } from '../../src/modules/platform/internal-go-worker/internal-go-worker.controller';
import { prisma } from '../../src/config/prisma';
import { runProductionScheduledJob } from '../../src/scripts/childJobRunner';
import { fcmDeviceTokensRepository } from '../../src/shared/notifications/fcmDeviceTokensRepository';
import { fcmPushService } from '../../src/shared/notifications/fcmPushService';
import { pushService } from '../../src/shared/notifications/pushService';
import { notificationDispatcher } from '../../src/shared/notifications/notificationDispatcher';
import { marketplaceOrdersService } from '../../src/modules/commerce/marketplace-orders/marketplace-orders.service';
import { processNotificationEmailFallback } from '../../src/shared/email/processNotificationEmailFallback';
import { favoritesRepository } from '../../src/modules/engagement/favorites/favorites.repository';
import { notificationEvents } from '../../src/modules/engagement/notifications';
import * as V from '../../src/modules/platform/internal-go-worker/internal-go-worker.validation';
import { logger } from '../../src/shared/observability/logger';
import { mkRes } from './_ctrl-helper';

jest.mock('../../src/config/prisma', () => ({ prisma: { marketplaceOrder: { findUnique: jest.fn() } } }));
jest.mock('../../src/scripts/childJobRunner', () => ({ runProductionScheduledJob: jest.fn() }));
jest.mock('../../src/shared/notifications/fcmDeviceTokensRepository', () => ({ fcmDeviceTokensRepository: { findByIdForUser: jest.fn() } }));
jest.mock('../../src/shared/notifications/fcmPushService', () => ({ fcmPushService: { sendToToken: jest.fn() } }));
jest.mock('../../src/shared/notifications/pushService', () => ({ pushService: { sendToSubscriptionForOutbox: jest.fn() } }));
jest.mock('../../src/shared/notifications/notificationDispatcher', () => ({ notificationDispatcher: { publishCreatedStrict: jest.fn(), publishDurable: jest.fn() } }));
jest.mock('../../src/modules/commerce/marketplace-orders/marketplace-orders.service', () => ({ marketplaceOrdersService: { updateStatus: jest.fn() } }));
jest.mock('../../src/shared/email/processNotificationEmailFallback', () => ({ processNotificationEmailFallback: jest.fn() }));
jest.mock('../../src/modules/engagement/favorites/favorites.repository', () => ({ favoritesRepository: { findUserIdsByAdId: jest.fn() } }));
jest.mock('../../src/modules/engagement/notifications', () => ({ notificationEvents: { onFavoritedAdPriceChanged: jest.fn(), onFavoritedAdSold: jest.fn() } }));
jest.mock('../../src/modules/platform/internal-go-worker/internal-go-worker.validation', () => ({
  parseScheduledJobRequest: jest.fn(), parseOutboxNotificationsRequest: jest.fn(),
  parseDurableNotificationsRequest: jest.fn(), parsePushTargetRequest: jest.fn(),
}));
jest.mock('../../src/shared/observability/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

const P: any = prisma;
const bad = { ok: false, error: 'bad input' };
const mkReq = (body: any = {}) => {
  const handlers: Record<string, () => void> = {};
  return { body, once: jest.fn((e: string, f: () => void) => { handlers[e] = f; }), off: jest.fn(), handlers } as any;
};
const mkResE = () => { const r: any = mkRes(); r.headersSent = false; r.destroyed = false; r.writableEnded = false; r.once = jest.fn((e: string, f: any) => { r.h = { ...(r.h ?? {}), [e]: f }; }); r.off = jest.fn(); return r; };

beforeEach(() => jest.clearAllMocks());

describe('runScheduledJob', () => {
  it('400 on invalid request, nothing run', async () => {
    (V.parseScheduledJobRequest as jest.Mock).mockReturnValue(bad);
    const res = mkResE();
    await C.runScheduledJob(mkReq(), res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: 'bad input' });
    expect(runProductionScheduledJob).not.toHaveBeenCalled();
  });
  it('runs the job and answers 200; listeners removed', async () => {
    (V.parseScheduledJobRequest as jest.Mock).mockReturnValue({ ok: true, value: { jobName: 'j', scheduledFor: 's' } });
    (runProductionScheduledJob as jest.Mock).mockResolvedValue(undefined);
    const req = mkReq(); const res = mkResE();
    await C.runScheduledJob(req, res);
    expect(runProductionScheduledJob).toHaveBeenCalledWith('j', 's', expect.any(AbortSignal));
    expect(res.json).toHaveBeenCalledWith({ jobName: 'j', scheduledFor: 's', status: 'completed' });
    expect(req.off).toHaveBeenCalledWith('aborted', expect.any(Function));
    expect(res.off).toHaveBeenCalledWith('close', expect.any(Function));
  });
  it('does not answer if headers already sent or the socket is destroyed', async () => {
    (V.parseScheduledJobRequest as jest.Mock).mockReturnValue({ ok: true, value: { jobName: 'j', scheduledFor: 's' } });
    (runProductionScheduledJob as jest.Mock).mockResolvedValue(undefined);
    const r1 = mkResE(); r1.headersSent = true;
    const r2 = mkResE(); r2.destroyed = true;
    await C.runScheduledJob(mkReq(), r1); await C.runScheduledJob(mkReq(), r2);
    expect(r1.status).not.toHaveBeenCalled(); expect(r2.status).not.toHaveBeenCalled();
    (runProductionScheduledJob as jest.Mock).mockRejectedValue(new Error('x'));
    const r3 = mkResE(); r3.headersSent = true;
    await C.runScheduledJob(mkReq(), r3);
    expect(r3.status).not.toHaveBeenCalled();
  });
  it('failure answers 500 and logs the message (also for non-Error throws)', async () => {
    (V.parseScheduledJobRequest as jest.Mock).mockReturnValue({ ok: true, value: { jobName: 'j', scheduledFor: 's' } });
    (runProductionScheduledJob as jest.Mock).mockRejectedValueOnce(new Error('boom')).mockRejectedValueOnce('str');
    const r1 = mkResE(); await C.runScheduledJob(mkReq(), r1);
    const r2 = mkResE(); await C.runScheduledJob(mkReq(), r2);
    expect(r1.status).toHaveBeenCalledWith(500);
    expect(r1.json).toHaveBeenCalledWith({ error: 'scheduled job failed' });
    expect((logger.error as jest.Mock).mock.calls.map(c => c[1].error)).toEqual(['boom', 'str']);
    expect(r2.status).toHaveBeenCalledWith(500);
  });
  it('client disconnect aborts the job signal unless the response already ended', async () => {
    (V.parseScheduledJobRequest as jest.Mock).mockReturnValue({ ok: true, value: { jobName: 'j', scheduledFor: 's' } });
    let signal: AbortSignal | undefined;
    (runProductionScheduledJob as jest.Mock).mockImplementation(async (_j, _s, sig) => { signal = sig; res.h.close(); req.handlers.aborted(); });
    const req = mkReq(); const res = mkResE();
    await C.runScheduledJob(req, res);
    expect(signal?.aborted).toBe(true);
    (runProductionScheduledJob as jest.Mock).mockImplementation(async (_j, _s, sig) => { signal = sig; res2.h.close(); });
    const req2 = mkReq(); const res2 = mkResE(); res2.writableEnded = true;
    await C.runScheduledJob(req2, res2);
    expect(signal?.aborted).toBe(false);
  });
});

describe('publishOutboxNotifications / publishDurableNotifications', () => {
  it('outbox: 400 / publishes strictly', async () => {
    (V.parseOutboxNotificationsRequest as jest.Mock).mockReturnValue(bad);
    const r1 = mkResE(); await C.publishOutboxNotifications(mkReq(), r1);
    expect(r1.status).toHaveBeenCalledWith(400);
    (V.parseOutboxNotificationsRequest as jest.Mock).mockReturnValue({ ok: true, value: { eventId: 'e1', notifications: [1, 2] } });
    const r2 = mkResE(); await C.publishOutboxNotifications(mkReq(), r2);
    expect(notificationDispatcher.publishCreatedStrict).toHaveBeenCalledWith([1, 2], 'go-worker outbox:e1');
    expect(r2.json).toHaveBeenCalledWith({ eventId: 'e1', published: 2, durable: true });
  });
  it('outbox: publish failure rejects (Go retries)', async () => {
    (V.parseOutboxNotificationsRequest as jest.Mock).mockReturnValue({ ok: true, value: { eventId: 'e', notifications: [] } });
    (notificationDispatcher.publishCreatedStrict as jest.Mock).mockRejectedValue(new Error('redis'));
    await expect(C.publishOutboxNotifications(mkReq(), mkResE())).rejects.toThrow('redis');
  });
  it('durable: 400 / publishes', async () => {
    (V.parseDurableNotificationsRequest as jest.Mock).mockReturnValue(bad);
    const r1 = mkResE(); await C.publishDurableNotifications(mkReq(), r1);
    expect(r1.status).toHaveBeenCalledWith(400);
    (V.parseDurableNotificationsRequest as jest.Mock).mockReturnValue({ ok: true, value: { notificationIds: ['a', 'b', 'c'] } });
    const r2 = mkResE(); await C.publishDurableNotifications(mkReq(), r2);
    expect(notificationDispatcher.publishDurable).toHaveBeenCalledWith(prisma, ['a', 'b', 'c'], 'inventory-monitor');
    expect(r2.json).toHaveBeenCalledWith({ accepted: 3 });
  });
});

describe('processEmailFallback', () => {
  it.each([
    [{}], [{ userId: 5 }], [{ userId: '  ' }], [{ userId: 'x'.repeat(129) }],
    [{ userId: 'u', deferrals: -1 }], [{ userId: 'u', deferrals: 3 }],
    [{ userId: 'u', jobId: 'j'.repeat(129) }], [undefined],
  ])('rejects %j', async body => {
    const res = mkResE();
    await C.processEmailFallback(mkReq(body), res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(processNotificationEmailFallback).not.toHaveBeenCalled();
  });
  it('trims inputs, defaults deferrals to 0 and jobId to undefined', async () => {
    const res = mkResE();
    await C.processEmailFallback(mkReq({ userId: ' u1 ' }), res);
    expect(processNotificationEmailFallback).toHaveBeenCalledWith('u1', 0, undefined);
    expect(res.json).toHaveBeenCalledWith({ userId: 'u1', status: 'processed' });
    await C.processEmailFallback(mkReq({ userId: 'u2', deferrals: 2, jobId: ' J ' }), mkResE());
    expect(processNotificationEmailFallback).toHaveBeenLastCalledWith('u2', 2, 'J');
    await C.processEmailFallback(mkReq({ userId: 'u3', deferrals: 1.5 }), mkResE());
    expect(processNotificationEmailFallback).toHaveBeenLastCalledWith('u3', 0, undefined);
  });
});

describe('replayFailedTask', () => {
  const ok = (taskType: string, extra: any = {}) => ({ taskId: 't1', taskType, payload: { adId: 'a1', title: 'T' }, ...extra });
  it.each([
    [{}], [{ taskId: 't' }], [{ taskId: 't', payload: [] }], [{ taskId: 't', payload: { adId: 'a' } }],
    [{ taskId: 't', payload: { title: 'x' } }], [{ taskId: 'x'.repeat(129), payload: { adId: 'a', title: 't' } }],
    [{ taskId: 't', payload: { adId: 'a'.repeat(129), title: 't' } }], [{ taskId: 't', payload: { adId: 'a', title: 't'.repeat(257) } }],
    [{ taskId: ' ', payload: { adId: 'a', title: 't' } }], [undefined],
  ])('400 for %j', async body => {
    const res = mkResE();
    await C.replayFailedTask(mkReq(body), res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(favoritesRepository.findUserIdsByAdId).not.toHaveBeenCalled();
  });
  it('replays a price-change fan-out with the task id for idempotency', async () => {
    (favoritesRepository.findUserIdsByAdId as jest.Mock).mockReturnValue('RECIPIENTS');
    (notificationEvents.onFavoritedAdPriceChanged as jest.Mock).mockResolvedValue({ count: 4 });
    const res = mkResE();
    await C.replayFailedTask(mkReq(ok('FAVORITED_AD_PRICE_CHANGED')), res);
    expect(notificationEvents.onFavoritedAdPriceChanged).toHaveBeenCalledWith('RECIPIENTS', 'a1', 'T', undefined, 't1');
    expect(res.json).toHaveBeenCalledWith({ taskId: 't1', status: 'replayed', notificationsCreated: 4 });
  });
  it('replays a sold fan-out', async () => {
    (notificationEvents.onFavoritedAdSold as jest.Mock).mockResolvedValue({ count: 1 });
    const res = mkResE();
    await C.replayFailedTask(mkReq(ok('FAVORITED_AD_SOLD')), res);
    expect(notificationEvents.onFavoritedAdSold).toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({ taskId: 't1', status: 'replayed', notificationsCreated: 1 });
  });
  it.each(['OTHER', '', undefined])('422 for ineligible task type %p', async tt => {
    const res = mkResE();
    await C.replayFailedTask(mkReq({ ...ok('x'), taskType: tt }), res);
    expect(res.status).toHaveBeenCalledWith(422);
    expect(notificationEvents.onFavoritedAdSold).not.toHaveBeenCalled();
  });
});

describe('expireMarketplaceOrder', () => {
  const order = (o: any = {}) => ({ buyerId: 'b1', status: 'PENDING', paymentStatus: 'UNPAID', paymentMethod: 'CARD', ...o });
  it.each([[{}], [{ orderId: 5 }], [{ orderId: ' ' }], [{ orderId: 'x'.repeat(129) }], [undefined]])('400 for %j', async body => {
    const res = mkResE();
    await C.expireMarketplaceOrder(mkReq(body), res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(P.marketplaceOrder.findUnique).not.toHaveBeenCalled();
  });
  it('skips unknown orders', async () => {
    P.marketplaceOrder.findUnique.mockResolvedValue(null);
    const res = mkResE();
    await C.expireMarketplaceOrder(mkReq({ orderId: 'o' }), res);
    expect(res.json).toHaveBeenCalledWith({ orderId: 'o', status: 'skipped', reason: 'not_found' });
  });
  it.each([[{ status: 'SHIPPED' }], [{ paymentStatus: 'PAID' }], [{ paymentMethod: 'CASH_ON_DELIVERY' }]])('skips ineligible order %j and never cancels', async o => {
    P.marketplaceOrder.findUnique.mockResolvedValue(order(o));
    const res = mkResE();
    await C.expireMarketplaceOrder(mkReq({ orderId: 'o' }), res);
    expect(res.json).toHaveBeenCalledWith({ orderId: 'o', status: 'skipped', reason: 'no_longer_eligible' });
    expect(marketplaceOrdersService.updateStatus).not.toHaveBeenCalled();
  });
  it('cancels as the buyer', async () => {
    P.marketplaceOrder.findUnique.mockResolvedValue(order());
    const res = mkResE();
    await C.expireMarketplaceOrder(mkReq({ orderId: ' o ' }), res);
    expect(marketplaceOrdersService.updateStatus).toHaveBeenCalledWith('b1', 'o', 'CANCELLED');
    expect(res.json).toHaveBeenCalledWith({ orderId: 'o', status: 'expired' });
  });
  it.each([[null], [{ status: 'CANCELLED' }]])('transition failure with concurrent change %j is a no-op', async latest => {
    P.marketplaceOrder.findUnique.mockResolvedValueOnce(order()).mockResolvedValueOnce(latest);
    (marketplaceOrdersService.updateStatus as jest.Mock).mockRejectedValue(new Error('conflict'));
    const res = mkResE();
    await C.expireMarketplaceOrder(mkReq({ orderId: 'o' }), res);
    expect(res.json).toHaveBeenCalledWith({ orderId: 'o', status: 'skipped', reason: 'concurrent_transition' });
  });
  it('transition failure while still pending rethrows for retry', async () => {
    P.marketplaceOrder.findUnique.mockResolvedValueOnce(order()).mockResolvedValueOnce({ status: 'PENDING' });
    const err = new Error('real failure');
    (marketplaceOrdersService.updateStatus as jest.Mock).mockRejectedValue(err);
    await expect(C.expireMarketplaceOrder(mkReq({ orderId: 'o' }), mkResE())).rejects.toBe(err);
  });
});

describe('pushAdapterHealth / sendPushTarget', () => {
  const val = (channel: string) => ({ ok: true, value: { channel, userId: 'u', targetId: 't', payload: { title: 'T', body: 'B', url: '/x', tag: 'g' } } });
  it('health is ready', () => {
    const res = mkResE(); C.pushAdapterHealth({} as any, res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ ready: true });
  });
  it('400 on invalid target', async () => {
    (V.parsePushTargetRequest as jest.Mock).mockReturnValue(bad);
    const res = mkResE(); await C.sendPushTarget(mkReq(), res);
    expect(res.status).toHaveBeenCalledWith(400);
  });
  it('WEB_PUSH goes through the web push adapter', async () => {
    (V.parsePushTargetRequest as jest.Mock).mockReturnValue(val('WEB_PUSH'));
    (pushService.sendToSubscriptionForOutbox as jest.Mock).mockResolvedValue('sent');
    const res = mkResE(); await C.sendPushTarget(mkReq(), res);
    expect(pushService.sendToSubscriptionForOutbox).toHaveBeenCalledWith('t', 'u', expect.objectContaining({ title: 'T' }));
    expect(res.json).toHaveBeenCalledWith({ outcome: 'sent' });
  });
  it('FCM sends via the token owned by the user; missing token reports "missing"', async () => {
    (V.parsePushTargetRequest as jest.Mock).mockReturnValue(val('FCM'));
    (fcmDeviceTokensRepository.findByIdForUser as jest.Mock).mockResolvedValueOnce('TOKEN').mockResolvedValueOnce(null);
    (fcmPushService.sendToToken as jest.Mock).mockResolvedValue('delivered');
    const r1 = mkResE(); await C.sendPushTarget(mkReq(), r1);
    expect(fcmDeviceTokensRepository.findByIdForUser).toHaveBeenCalledWith('t', 'u');
    expect(fcmPushService.sendToToken).toHaveBeenCalledWith('TOKEN', { title: 'T', body: 'B', url: '/x', tag: 'g' });
    expect(r1.json).toHaveBeenCalledWith({ outcome: 'delivered' });
    const r2 = mkResE(); await C.sendPushTarget(mkReq(), r2);
    expect(r2.json).toHaveBeenCalledWith({ outcome: 'missing' });
    expect(fcmPushService.sendToToken).toHaveBeenCalledTimes(1);
  });
  it('provider failure answers 503 so Go retries (Error and non-Error)', async () => {
    (V.parsePushTargetRequest as jest.Mock).mockReturnValue(val('WEB_PUSH'));
    (pushService.sendToSubscriptionForOutbox as jest.Mock).mockRejectedValueOnce(new Error('down')).mockRejectedValueOnce('s');
    const r1 = mkResE(); await C.sendPushTarget(mkReq(), r1);
    const r2 = mkResE(); await C.sendPushTarget(mkReq(), r2);
    expect(r1.status).toHaveBeenCalledWith(503); expect(r2.status).toHaveBeenCalledWith(503);
    expect((logger.warn as jest.Mock).mock.calls.map(c => c[1].error)).toEqual(['down', 's']);
  });
});
