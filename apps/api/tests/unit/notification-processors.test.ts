/**
 * notificationProcessors unit coverage (coverage batch 8).
 * Every infrastructure dependency is mocked; the BullMQ retry contract
 * (return = done, throw = retry) is what is under test.
 * notificationEmailFallback stays real: it is a pure rules module.
 */
import {
  processFanout,
  processWeb,
  processFcm,
  processEmailFallback,
} from '../../src/shared/queue/notificationProcessors';
import { pushService } from '../../src/shared/notifications/pushService';
import { fcmPushService } from '../../src/shared/notifications/fcmPushService';
import {
  isGoWorkerFcmPushEnabled,
  sendFcmTargetViaGo,
} from '../../src/shared/go-worker/fcmPush';
import { pushSubscriptionsRepository } from '../../src/shared/notifications/pushSubscriptionsRepository';
import { fcmDeviceTokensRepository } from '../../src/shared/notifications/fcmDeviceTokensRepository';
import { emailService } from '../../src/shared/email/emailService';
import { presence } from '../../src/shared/realtime/presence';
import { evaluateQuietHours } from '../../src/shared/notifications/quietHours';
import { prisma } from '../../src/config/prisma';
import { queueRedis as redis } from '../../src/config/redis';
import { reportBackgroundFailure } from '../../src/shared/jobs/backgroundTask';
import { getNotificationQueue, scheduleEmailFallback } from '../../src/shared/queue/notificationQueue';

jest.mock('../../src/config/env', () => ({
  env: {
    get webPush() {
      return { isConfigured: (global as { __flags?: Record<string, boolean> }).__flags?.webPush };
    },
    get fcm() {
      return { isConfigured: (global as { __flags?: Record<string, boolean> }).__flags?.fcm };
    },
    get email() {
      return { isConfigured: (global as { __flags?: Record<string, boolean> }).__flags?.email };
    },
    notificationQueue: { emailFallbackGapMinutes: 60 },
  },
}));
jest.mock('../../src/config/prisma', () => ({
  prisma: {
    user: { findUnique: jest.fn() },
    notification: { findMany: jest.fn(), count: jest.fn() },
  },
}));
jest.mock('../../src/config/redis', () => ({
  queueRedis: { set: jest.fn(), del: jest.fn().mockResolvedValue(1) },
}));
jest.mock('../../src/shared/observability/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn() },
}));
jest.mock('../../src/shared/notifications/pushService', () => ({
  pushService: { quietHoursDecision: jest.fn(), sendToSubscription: jest.fn() },
}));
jest.mock('../../src/shared/notifications/fcmPushService', () => ({
  fcmPushService: { sendToToken: jest.fn() },
}));
jest.mock('../../src/shared/go-worker/fcmPush', () => ({
  isGoWorkerFcmPushEnabled: jest.fn().mockReturnValue(false),
  sendFcmTargetViaGo: jest.fn(),
}));
jest.mock('../../src/shared/notifications/pushSubscriptionsRepository', () => ({
  pushSubscriptionsRepository: { findManyByUserId: jest.fn(), findByIdForUser: jest.fn() },
}));
jest.mock('../../src/shared/notifications/fcmDeviceTokensRepository', () => ({
  fcmDeviceTokensRepository: { findManyByUserId: jest.fn(), findByIdForUser: jest.fn() },
}));
jest.mock('../../src/shared/email/emailService', () => ({
  emailService: { sendNotificationDigestEmail: jest.fn() },
}));
jest.mock('../../src/shared/realtime/presence', () => ({
  presence: { getPresence: jest.fn() },
}));
jest.mock('../../src/shared/notifications/quietHours', () => ({
  evaluateQuietHours: jest.fn(),
}));
jest.mock('../../src/shared/jobs/backgroundTask', () => ({ reportBackgroundFailure: jest.fn() }));
jest.mock('../../src/shared/queue/notificationQueue', () => ({
  getNotificationQueue: jest.fn(),
  scheduleEmailFallback: jest.fn().mockResolvedValue(undefined),
}));

const queueAdd = jest.fn().mockResolvedValue({ id: 'j2' });
const queueAddBulk = jest.fn().mockResolvedValue([]);
const goFcmEnabled = isGoWorkerFcmPushEnabled as jest.Mock;
const payload = { title: 't', body: 'b' } as never;
const job = (data: Record<string, unknown>, id = 'job1') => ({ id, data }) as never;

const flags = (over: Record<string, boolean> = {}) => {
  (global as { __flags?: Record<string, boolean> }).__flags = {
    webPush: true,
    fcm: true,
    email: true,
    ...over,
  };
};

beforeEach(() => {
  jest.clearAllMocks();
  flags();
  goFcmEnabled.mockReturnValue(false);
  (getNotificationQueue as jest.Mock).mockReturnValue({ add: queueAdd, addBulk: queueAddBulk });
});

describe('processFanout', () => {
  it('fans out one web job per subscription and one fcm job per token', async () => {
    (pushSubscriptionsRepository.findManyByUserId as jest.Mock).mockResolvedValue([{ id: 's1' }, { id: 's2' }]);
    (fcmDeviceTokensRepository.findManyByUserId as jest.Mock).mockResolvedValue([{ id: 't1' }]);
    await processFanout(job({ userId: 'u1', payload }));
    expect(queueAddBulk).toHaveBeenCalledWith([
      { name: 'web', data: { userId: 'u1', subscriptionId: 's1', payload } },
      { name: 'web', data: { userId: 'u1', subscriptionId: 's2', payload } },
      { name: 'fcm', data: { userId: 'u1', tokenId: 't1', payload } },
    ]);
  });

  it('re-queues a deferred job when quiet hours still block, with a derived id', async () => {
    (pushService.quietHoursDecision as jest.Mock).mockResolvedValue({ blocked: true, resumeInMs: 300_000 });
    await processFanout(job({ userId: 'u1', payload, deferred: true }));
    expect(queueAdd).toHaveBeenCalledTimes(1);
    const [name, data, options] = queueAdd.mock.calls[0];
    expect(name).toBe('fanout');
    expect(data).toEqual({ userId: 'u1', payload, deferred: true });
    expect(options.jobId).toBe('job1_r');
    expect(options.delay).toBeGreaterThanOrEqual(300_000);
    expect(options.delay).toBeLessThan(360_000);
    expect(queueAddBulk).not.toHaveBeenCalled();
    expect(pushSubscriptionsRepository.findManyByUserId).not.toHaveBeenCalled();
  });

  it('skips the quiet-hours recheck for urgent deferred payloads', async () => {
    (pushSubscriptionsRepository.findManyByUserId as jest.Mock).mockResolvedValue([]);
    (fcmDeviceTokensRepository.findManyByUserId as jest.Mock).mockResolvedValue([]);
    await processFanout(job({ userId: 'u1', payload: { title: 't', body: 'b', bypassQuietHours: true }, deferred: true }));
    expect(pushService.quietHoursDecision).not.toHaveBeenCalled();
  });

  it('warns and skips web jobs when VAPID is not configured', async () => {
    flags({ webPush: false });
    (fcmDeviceTokensRepository.findManyByUserId as jest.Mock).mockResolvedValue([]);
    await processFanout(job({ userId: 'u1', payload }));
    expect(pushSubscriptionsRepository.findManyByUserId).not.toHaveBeenCalled();
    expect(queueAddBulk).not.toHaveBeenCalled();
  });

  it('still fetches FCM tokens with the Go worker path even when Firebase is unconfigured', async () => {
    flags({ fcm: false });
    goFcmEnabled.mockReturnValue(true);
    (pushSubscriptionsRepository.findManyByUserId as jest.Mock).mockResolvedValue([]);
    (fcmDeviceTokensRepository.findManyByUserId as jest.Mock).mockResolvedValue([{ id: 't1' }]);
    await processFanout(job({ userId: 'u1', payload }));
    expect(fcmDeviceTokensRepository.findManyByUserId).toHaveBeenCalledWith('u1');
    expect(queueAddBulk).toHaveBeenCalledWith([
      { name: 'fcm', data: { userId: 'u1', tokenId: 't1', payload } },
    ]);
  });

  it('adds nothing when the user has no devices', async () => {
    (pushSubscriptionsRepository.findManyByUserId as jest.Mock).mockResolvedValue([]);
    (fcmDeviceTokensRepository.findManyByUserId as jest.Mock).mockResolvedValue([]);
    await processFanout(job({ userId: 'u1', payload }));
    expect(queueAddBulk).not.toHaveBeenCalled();
  });
});

describe('processWeb', () => {
  it('returns quietly when the subscription disappeared since enqueue', async () => {
    (pushSubscriptionsRepository.findByIdForUser as jest.Mock).mockResolvedValue(null);
    await processWeb(job({ userId: 'u1', subscriptionId: 's1', payload }));
    expect(pushService.sendToSubscription).not.toHaveBeenCalled();
  });

  it('resolves on sent, gone and failed outcomes', async () => {
    (pushSubscriptionsRepository.findByIdForUser as jest.Mock).mockResolvedValue({ id: 's1' });
    for (const outcome of ['sent', 'gone', 'failed']) {
      (pushService.sendToSubscription as jest.Mock).mockResolvedValueOnce(outcome);
      await expect(
        processWeb(job({ userId: 'u1', subscriptionId: 's1', payload }))
      ).resolves.toBeUndefined();
    }
  });

  it('throws on a transient outcome so BullMQ retries with backoff', async () => {
    (pushSubscriptionsRepository.findByIdForUser as jest.Mock).mockResolvedValue({ id: 's1' });
    (pushService.sendToSubscription as jest.Mock).mockResolvedValue('transient');
    await expect(processWeb(job({ userId: 'u1', subscriptionId: 's1', payload }))).rejects.toThrow(
      'Web Push transient failure'
    );
  });
});

describe('processFcm via the Go worker', () => {
  beforeEach(() => goFcmEnabled.mockReturnValue(true));

  it('delegates the send and resolves on a terminal outcome', async () => {
    (sendFcmTargetViaGo as jest.Mock).mockResolvedValue('sent');
    await processFcm(job({ userId: 'u1', tokenId: 't1', payload }));
    expect(sendFcmTargetViaGo).toHaveBeenCalledWith({ userId: 'u1', targetId: 't1', payload });
    expect(fcmDeviceTokensRepository.findByIdForUser).not.toHaveBeenCalled();
  });

  it('throws on transient so the job is retried', async () => {
    (sendFcmTargetViaGo as jest.Mock).mockResolvedValue('transient');
    await expect(processFcm(job({ userId: 'u1', tokenId: 't1', payload }))).rejects.toThrow(
      'FCM transient failure via Go worker'
    );
  });

  it('throws on unconfigured because the Go worker is the only path then', async () => {
    (sendFcmTargetViaGo as jest.Mock).mockResolvedValue('unconfigured');
    await expect(processFcm(job({ userId: 'u1', tokenId: 't1', payload }))).rejects.toThrow(
      'FCM provider is not configured on Go worker'
    );
  });
});

describe('processFcm legacy path', () => {
  it('returns quietly when the token disappeared', async () => {
    (fcmDeviceTokensRepository.findByIdForUser as jest.Mock).mockResolvedValue(null);
    await processFcm(job({ userId: 'u1', tokenId: 't1', payload }));
    expect(fcmPushService.sendToToken).not.toHaveBeenCalled();
  });

  it('sends and resolves on a terminal outcome', async () => {
    (fcmDeviceTokensRepository.findByIdForUser as jest.Mock).mockResolvedValue({ id: 't1' });
    (fcmPushService.sendToToken as jest.Mock).mockResolvedValue('sent');
    await expect(processFcm(job({ userId: 'u1', tokenId: 't1', payload }))).resolves.toBeUndefined();
  });

  it('throws on transient', async () => {
    (fcmDeviceTokensRepository.findByIdForUser as jest.Mock).mockResolvedValue({ id: 't1' });
    (fcmPushService.sendToToken as jest.Mock).mockResolvedValue('transient');
    await expect(processFcm(job({ userId: 'u1', tokenId: 't1', payload }))).rejects.toThrow(
      'FCM transient failure'
    );
  });
});

describe('processEmailFallback', () => {
  const eligibleUser = {
    email: 'u@example.com',
    emailVerified: true,
    isActive: true,
    notificationPreferences: { emailFallback: true },
  };
  const unread = [{ title: 'رسالة جديدة', body: 'مرحبا' }];

  const happyPathMocks = () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(eligibleUser);
    (evaluateQuietHours as jest.Mock).mockReturnValue({ blocked: false });
    (presence.getPresence as jest.Mock).mockResolvedValue({});
    (prisma.notification.findMany as jest.Mock).mockResolvedValue(unread);
    (prisma.notification.count as jest.Mock).mockResolvedValue(1);
    (redis.set as jest.Mock).mockResolvedValue('OK');
    (emailService.sendNotificationDigestEmail as jest.Mock).mockResolvedValue(true);
  };

  it('exits before touching the database when email is not configured', async () => {
    flags({ email: false });
    await processEmailFallback(job({ userId: 'u1' }));
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it('exits for missing, inactive, unverified or opted-out users', async () => {
    (prisma.user.findUnique as jest.Mock)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ ...eligibleUser, isActive: false })
      .mockResolvedValueOnce({ ...eligibleUser, emailVerified: false })
      .mockResolvedValueOnce({ ...eligibleUser, notificationPreferences: {} });
    for (let i = 0; i < 4; i++) {
      await processEmailFallback(job({ userId: 'u1' }));
    }
    expect(emailService.sendNotificationDigestEmail).not.toHaveBeenCalled();
    expect(evaluateQuietHours).not.toHaveBeenCalled();
  });

  it('defers through the queue while quiet hours block, up to two hops', async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(eligibleUser);
    (evaluateQuietHours as jest.Mock).mockReturnValue({ blocked: true, resumeInMs: 120_000 });

    await processEmailFallback(job({ userId: 'u1', deferrals: 1 }));
    expect(scheduleEmailFallback).toHaveBeenCalledTimes(1);
    const [userId, deferrals, delay] = (scheduleEmailFallback as jest.Mock).mock.calls[0];
    expect(userId).toBe('u1');
    expect(deferrals).toBe(2);
    expect(delay).toBeGreaterThanOrEqual(120_000);
    expect(delay).toBeLessThan(180_000);

    jest.clearAllMocks();
    await processEmailFallback(job({ userId: 'u1', deferrals: 2 }));
    expect(scheduleEmailFallback).not.toHaveBeenCalled();
    expect(emailService.sendNotificationDigestEmail).not.toHaveBeenCalled();
  });

  it('exits while the user is online in the app', async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(eligibleUser);
    (evaluateQuietHours as jest.Mock).mockReturnValue({ blocked: false });
    (presence.getPresence as jest.Mock).mockResolvedValue({ u1: { online: true } });
    await processEmailFallback(job({ userId: 'u1' }));
    expect(prisma.notification.findMany).not.toHaveBeenCalled();
  });

  it('exits when there is nothing unread and eligible', async () => {
    happyPathMocks();
    (prisma.notification.findMany as jest.Mock).mockResolvedValue([]);
    await processEmailFallback(job({ userId: 'u1' }));
    expect(redis.set).not.toHaveBeenCalled();
  });

  it('sends at most one digest per gap window', async () => {
    happyPathMocks();
    (redis.set as jest.Mock).mockResolvedValue(null); // NX claim lost
    await processEmailFallback(job({ userId: 'u1' }));
    expect(emailService.sendNotificationDigestEmail).not.toHaveBeenCalled();
  });

  it('sends the digest with the summarized unread window', async () => {
    happyPathMocks();
    await processEmailFallback(job({ userId: 'u1' }));
    expect(redis.set).toHaveBeenCalledWith('emailfb_gap_u1', '1', 'EX', 3600, 'NX');
    const [to, summary, jobId] = (emailService.sendNotificationDigestEmail as jest.Mock).mock.calls[0];
    expect(to).toBe('u@example.com');
    expect(summary.shown).toEqual(unread);
    expect(summary.more).toBe(0);
    expect(summary.subject).toContain('رسالة جديدة');
    expect(jobId).toBe('job1');
  });

  it('releases the gap claim and throws when the provider rejects the send', async () => {
    happyPathMocks();
    (emailService.sendNotificationDigestEmail as jest.Mock).mockResolvedValue(false);
    await expect(processEmailFallback(job({ userId: 'u1' }))).rejects.toThrow(
      'Notification digest email was not sent'
    );
    expect(redis.del).toHaveBeenCalledWith('emailfb_gap_u1');
  });

  it('still throws when releasing the claim fails, and reports the cleanup failure', async () => {
    happyPathMocks();
    (emailService.sendNotificationDigestEmail as jest.Mock).mockResolvedValue(false);
    (redis.del as jest.Mock).mockRejectedValueOnce(new Error('redis down'));
    await expect(processEmailFallback(job({ userId: 'u1' }))).rejects.toThrow(
      'Notification digest email was not sent'
    );
    expect(reportBackgroundFailure).toHaveBeenCalledTimes(1);
  });
});
