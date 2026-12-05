/**
 * pushService.ts is the missing backend half of the
 * frontend's already-built push-subscription plumbing (see
 * frontend/lib/pwa.ts and frontend/public/sw.js). These tests mirror
 * emailService.test.ts's structure for the same reasons:
 *   1. The graceful-fallback path (VAPID unconfigured — must not throw,
 *      must not attempt a real network call).
 *   2. The real-send path (VAPID configured) — web-push is mocked at
 *      the module boundary, so no real push service is ever contacted.
 *   3. Per-subscription error handling — one subscription failing must
 *      never stop the others from sending, and must never propagate
 *      (fire-and-forget, same as email).
 *   4. Stale-subscription pruning — a 404/410 from the push service
 *      means the browser subscription is permanently gone and the row
 *      should be deleted, not retried.
 */

const mockSetVapidDetails = jest.fn();
const mockSendNotification = jest.fn();

jest.mock('web-push', () => ({
  setVapidDetails: (...args: unknown[]) => mockSetVapidDetails(...args),
  sendNotification: (...args: unknown[]) => mockSendNotification(...args),
}));

jest.mock('../../src/shared/observability/logger', () => ({
  logger: { error: jest.fn(), info: jest.fn(), warn: jest.fn() },
}));

const mockFindManyByUserId = jest.fn();
const mockDeleteByEndpoints = jest.fn();

// pushService.ts now goes through
// shared/notifications/pushSubscriptionsRepository.ts instead of calling
// prisma.pushSubscription directly (see that file's doc comment for
// why) — the mock boundary moves to match. mockFindManyByUserId takes
// only userId (not a Prisma where-clause) since that's this
// repository's actual signature.
jest.mock('../../src/shared/notifications/pushSubscriptionsRepository', () => ({
  pushSubscriptionsRepository: {
    findManyByUserId: (...args: unknown[]) => mockFindManyByUserId(...args),
    deleteByEndpoints: (...args: unknown[]) => mockDeleteByEndpoints(...args),
  },
}));

const payload = {
  title: 'رسالة جديدة',
  body: 'شخص ما راسلك',
  url: '/messages/conv-1',
  tag: 'conversation-conv-1',
  bypassQuietHours: true,
};

// Prisma is pulled in transitively (emailOutbox/pushSubscriptions repos) and these suites
// swap config/env for a minimal mock, so stub the client instead of constructing it.
jest.mock('../../src/config/prisma', () => ({ prisma: {} }));

describe('pushService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('when VAPID is not configured (the default fallback)', () => {
    beforeEach(() => {
      jest.resetModules();
      jest.doMock('../../src/config/env', () => ({
        env: { webPush: { isConfigured: false, publicKey: '', privateKey: '', subject: '' } },
      }));
    });

    it('notifyUser does not throw and does not call web-push or the database', async () => {
      const { pushService } = require('../../src/shared/notifications/pushService');

      await expect(pushService.notifyUser('user-1', payload)).resolves.toBeUndefined();

      expect(mockSetVapidDetails).not.toHaveBeenCalled();
      expect(mockSendNotification).not.toHaveBeenCalled();
      expect(mockFindManyByUserId).not.toHaveBeenCalled();
    });

    it('notifyUser logs a clearly-labeled fallback warning', async () => {
      const { pushService } = require('../../src/shared/notifications/pushService');
      const { logger } = require('../../src/shared/observability/logger');

      await pushService.notifyUser('user-1', payload);

      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('PUSH NOT SENT'),
        expect.objectContaining({ userId: 'user-1', title: payload.title })
      );
    });

    it('notifyUsers also falls back to logging for every recipient without throwing', async () => {
      const { pushService } = require('../../src/shared/notifications/pushService');

      await expect(pushService.notifyUsers(['u1', 'u2'], payload)).resolves.toBeUndefined();
      expect(mockSendNotification).not.toHaveBeenCalled();
    });

    it('notifyUsers resolves immediately with an empty userIds array', async () => {
      const { pushService } = require('../../src/shared/notifications/pushService');

      await expect(pushService.notifyUsers([], payload)).resolves.toBeUndefined();
      expect(mockFindManyByUserId).not.toHaveBeenCalled();
    });
  });

  describe('when VAPID is configured', () => {
    beforeEach(() => {
      jest.resetModules();
      jest.doMock('../../src/config/env', () => ({
        env: {
          webPush: {
            isConfigured: true,
            publicKey: 'public-key',
            privateKey: 'private-key',
            subject: 'mailto:admin@example.com',
          },
        },
      }));
    });

    it('sets VAPID details from env on first send', async () => {
      mockFindManyByUserId.mockResolvedValue([]);
      const { pushService } = require('../../src/shared/notifications/pushService');

      await pushService.notifyUser('user-1', payload);

      expect(mockSetVapidDetails).toHaveBeenCalledWith(
        'mailto:admin@example.com',
        'public-key',
        'private-key'
      );
    });

    it('does nothing further when the user has no subscriptions', async () => {
      mockFindManyByUserId.mockResolvedValue([]);
      const { pushService } = require('../../src/shared/notifications/pushService');

      await pushService.notifyUser('user-1', payload);

      expect(mockSendNotification).not.toHaveBeenCalled();
    });

    it('sends to every subscription row the user has, with keys mapped to web-push shape', async () => {
      mockFindManyByUserId.mockResolvedValue([
        { id: 'sub-1', userId: 'user-1', endpoint: 'https://push/1', p256dh: 'p1', auth: 'a1' },
        { id: 'sub-2', userId: 'user-1', endpoint: 'https://push/2', p256dh: 'p2', auth: 'a2' },
      ]);
      mockSendNotification.mockResolvedValue(undefined);
      const { pushService } = require('../../src/shared/notifications/pushService');

      await pushService.notifyUser('user-1', payload);

      expect(mockSendNotification).toHaveBeenCalledTimes(2);
      expect(mockSendNotification).toHaveBeenCalledWith(
        { endpoint: 'https://push/1', keys: { p256dh: 'p1', auth: 'a1' } },
        JSON.stringify({
          title: payload.title,
          body: payload.body,
          url: payload.url,
          tag: payload.tag,
        }),
        expect.objectContaining({ TTL: expect.any(Number) })
      );
      expect(mockSendNotification).toHaveBeenCalledWith(
        { endpoint: 'https://push/2', keys: { p256dh: 'p2', auth: 'a2' } },
        JSON.stringify({
          title: payload.title,
          body: payload.body,
          url: payload.url,
          tag: payload.tag,
        }),
        expect.objectContaining({ TTL: expect.any(Number) })
      );
    });

    it('limits inline device fan-out to three concurrent sends', async () => {
      mockFindManyByUserId.mockResolvedValue(
        Array.from({ length: 8 }, (_, index) => ({
          id: `sub-${index + 1}`,
          userId: 'user-1',
          endpoint: `https://push/${index + 1}`,
          p256dh: `p${index + 1}`,
          auth: `a${index + 1}`,
        }))
      );
      let active = 0;
      let maxActive = 0;
      mockSendNotification.mockImplementation(async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise(resolve => setTimeout(resolve, 5));
        active -= 1;
      });
      const { pushService } = require('../../src/shared/notifications/pushService');

      await pushService.notifyUser('user-1', payload);

      expect(mockSendNotification).toHaveBeenCalledTimes(8);
      expect(maxActive).toBeLessThanOrEqual(3);
      expect(maxActive).toBeGreaterThan(1);
    });

    it('does not throw when a send fails with a non-Gone error, and logs it as a warning', async () => {
      mockFindManyByUserId.mockResolvedValue([
        { id: 'sub-1', userId: 'user-1', endpoint: 'https://push/1', p256dh: 'p1', auth: 'a1' },
      ]);
      mockSendNotification.mockRejectedValue(new Error('network blip'));
      const { pushService } = require('../../src/shared/notifications/pushService');
      const { logger } = require('../../src/shared/observability/logger');

      await expect(pushService.notifyUser('user-1', payload)).resolves.toBeUndefined();
      expect(logger.warn).toHaveBeenCalledWith(
        'Push send failed after retry',
        expect.objectContaining({ err: expect.any(Error) })
      );
      expect(mockDeleteByEndpoints).not.toHaveBeenCalled();
    });

    it('one subscription failing (non-retryable) does not stop the others from sending', async () => {
      mockFindManyByUserId.mockResolvedValue([
        { id: 'sub-1', userId: 'user-1', endpoint: 'https://push/1', p256dh: 'p1', auth: 'a1' },
        { id: 'sub-2', userId: 'user-1', endpoint: 'https://push/2', p256dh: 'p2', auth: 'a2' },
      ]);
      // A 4xx other than 404/410/429 is non-retryable: exactly one attempt for
      // sub-1, then sub-2 is still sent.
      mockSendNotification
        .mockRejectedValueOnce(Object.assign(new Error('bad request'), { statusCode: 400 }))
        .mockResolvedValueOnce(undefined);
      const { pushService } = require('../../src/shared/notifications/pushService');

      await pushService.notifyUser('user-1', payload);

      expect(mockSendNotification).toHaveBeenCalledTimes(2);
      expect(mockSendNotification.mock.calls[0][0].endpoint).toBe('https://push/1');
      expect(mockSendNotification.mock.calls[1][0].endpoint).toBe('https://push/2');
    });

    it('retries a transient failure once for that subscription, then still sends the others', async () => {
      mockFindManyByUserId.mockResolvedValue([
        { id: 'sub-1', userId: 'user-1', endpoint: 'https://push/1', p256dh: 'p1', auth: 'a1' },
        { id: 'sub-2', userId: 'user-1', endpoint: 'https://push/2', p256dh: 'p2', auth: 'a2' },
      ]);
      mockSendNotification
        // Subscriptions are sent concurrently (Promise.all): call 1 = sub-1 (fails,
        // no statusCode => transient), call 2 = sub-2, call 3 = sub-1's retry.
        .mockRejectedValueOnce(new Error('network blip'))
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce(undefined);
      const { pushService } = require('../../src/shared/notifications/pushService');

      // Use the real 1.5s retry delay here. Advancing fake timers before the
      // retry timer is registered can leave this promise pending indefinitely.
      await pushService.notifyUser('user-1', payload);

      expect(mockSendNotification).toHaveBeenCalledTimes(3);
      const endpoints = mockSendNotification.mock.calls.map(c => c[0].endpoint).sort();
      expect(endpoints).toEqual(['https://push/1', 'https://push/1', 'https://push/2']);
    });

    it('prunes the subscription row when the push service returns 410 Gone', async () => {
      mockFindManyByUserId.mockResolvedValue([
        { id: 'sub-1', userId: 'user-1', endpoint: 'https://push/1', p256dh: 'p1', auth: 'a1' },
      ]);
      mockSendNotification.mockRejectedValue(Object.assign(new Error('Gone'), { statusCode: 410 }));
      mockDeleteByEndpoints.mockResolvedValue({ count: 1 });
      const { pushService } = require('../../src/shared/notifications/pushService');
      const { logger } = require('../../src/shared/observability/logger');

      await pushService.notifyUser('user-1', payload);

      expect(mockDeleteByEndpoints).toHaveBeenCalledWith(['https://push/1']);
      // 410 is expected/routine — must not be logged as a warning like
      // an unexpected failure would be.
      expect(logger.warn).not.toHaveBeenCalledWith(
        'Push send failed after retry',
        expect.anything()
      );
    });

    it('prunes the subscription row when the push service returns 404 Not Found', async () => {
      mockFindManyByUserId.mockResolvedValue([
        { id: 'sub-1', userId: 'user-1', endpoint: 'https://push/1', p256dh: 'p1', auth: 'a1' },
      ]);
      mockSendNotification.mockRejectedValue(
        Object.assign(new Error('Not Found'), { statusCode: 404 })
      );
      mockDeleteByEndpoints.mockResolvedValue({ count: 1 });
      const { pushService } = require('../../src/shared/notifications/pushService');

      await pushService.notifyUser('user-1', payload);

      expect(mockDeleteByEndpoints).toHaveBeenCalledWith(['https://push/1']);
    });

    it('does not throw even if pruning the stale subscription itself fails', async () => {
      mockFindManyByUserId.mockResolvedValue([
        { id: 'sub-1', userId: 'user-1', endpoint: 'https://push/1', p256dh: 'p1', auth: 'a1' },
      ]);
      mockSendNotification.mockRejectedValue(Object.assign(new Error('Gone'), { statusCode: 410 }));
      mockDeleteByEndpoints.mockRejectedValue(new Error('db unavailable'));
      const { pushService } = require('../../src/shared/notifications/pushService');

      await expect(pushService.notifyUser('user-1', payload)).resolves.toBeUndefined();
    });

    it('notifyUsers sends to every given user independently', async () => {
      mockFindManyByUserId
        .mockResolvedValueOnce([
          { id: 'sub-1', userId: 'u1', endpoint: 'https://push/1', p256dh: 'p1', auth: 'a1' },
        ])
        .mockResolvedValueOnce([
          { id: 'sub-2', userId: 'u2', endpoint: 'https://push/2', p256dh: 'p2', auth: 'a2' },
        ]);
      mockSendNotification.mockResolvedValue(undefined);
      const { pushService } = require('../../src/shared/notifications/pushService');

      await pushService.notifyUsers(['u1', 'u2'], payload);

      expect(mockFindManyByUserId).toHaveBeenCalledWith('u1');
      expect(mockFindManyByUserId).toHaveBeenCalledWith('u2');
      expect(mockSendNotification).toHaveBeenCalledTimes(2);
    });

    it('reuses VAPID configuration across multiple calls instead of re-setting it each time', async () => {
      mockFindManyByUserId.mockResolvedValue([]);
      const { pushService } = require('../../src/shared/notifications/pushService');

      await pushService.notifyUser('u1', payload);
      await pushService.notifyUser('u2', payload);

      expect(mockSetVapidDetails).toHaveBeenCalledTimes(1);
    });
  });
});
