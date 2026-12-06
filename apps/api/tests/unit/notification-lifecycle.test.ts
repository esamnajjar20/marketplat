/**
 * notificationLifecycle unit coverage (coverage batch 7).
 * Cache invalidation, email-fallback scheduling and SSE fan-out are mocked;
 * the batching/strictness contracts are what is under test.
 */
import {
  publishCreatedNotifications,
  publishNotificationStateChanges,
  publishNotificationStateChange,
} from '../../src/shared/notifications/notificationLifecycle';
import { maybeScheduleEmailFallback } from '../../src/shared/email/emailFallbackScheduler';
import { unreadNotificationsCache } from '../../src/shared/cache/unreadNotificationsCache';
import { publishNotificationEventsToMany } from '../../src/shared/realtime/notificationStream';
import { logger } from '../../src/shared/observability/logger';

jest.mock('../../src/shared/email/emailFallbackScheduler', () => ({
  maybeScheduleEmailFallback: jest.fn(),
}));
jest.mock('../../src/shared/cache/unreadNotificationsCache', () => ({
  unreadNotificationsCache: { invalidate: jest.fn().mockResolvedValue(undefined) },
}));
jest.mock('../../src/shared/realtime/notificationStream', () => ({
  publishNotificationEventsToMany: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../src/shared/observability/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn() },
}));

const invalidate = unreadNotificationsCache.invalidate as jest.Mock;
const publishMany = publishNotificationEventsToMany as jest.Mock;
const scheduleEmail = maybeScheduleEmailFallback as jest.Mock;
const warn = logger.warn as jest.Mock;

const record = (id: string, userId: string, data: unknown = { k: 1 }) => ({
  id,
  userId,
  type: 'ORDER_UPDATE',
  title: `title ${id}`,
  body: `body ${id}`,
  data,
});

beforeEach(() => jest.clearAllMocks());

describe('publishCreatedNotifications', () => {
  it('does nothing for an empty batch', async () => {
    await publishCreatedNotifications([]);
    expect(invalidate).not.toHaveBeenCalled();
    expect(publishMany).not.toHaveBeenCalled();
    expect(scheduleEmail).not.toHaveBeenCalled();
  });

  it('dedupes recipients before invalidating the unread cache', async () => {
    await publishCreatedNotifications([record('n1', 'u1'), record('n2', 'u1'), record('n3', 'u2')]);
    expect(invalidate).toHaveBeenCalledTimes(2);
    expect(invalidate.mock.calls.map(call => call[0]).sort()).toEqual(['u1', 'u2']);
    expect(invalidate).toHaveBeenCalledWith('u1', { strict: false });
  });

  it('crosses the 50-recipient cache batch boundary', async () => {
    const records = Array.from({ length: 51 }, (_, i) => record(`n${i}`, `u${i}`));
    await publishCreatedNotifications(records);
    expect(invalidate).toHaveBeenCalledTimes(51);
  });

  it('schedules the email fallback check per record', async () => {
    await publishCreatedNotifications([record('n1', 'u1'), record('n2', 'u2')]);
    expect(scheduleEmail).toHaveBeenCalledTimes(2);
    expect(scheduleEmail).toHaveBeenCalledWith('u1', 'ORDER_UPDATE');
  });

  it('publishes created SSE events with the record projection', async () => {
    await publishCreatedNotifications([record('n1', 'u1', ['not', 'an', 'object'])], 'orders');
    expect(publishMany).toHaveBeenCalledTimes(1);
    const [entries, options] = publishMany.mock.calls[0];
    expect(options).toEqual({ strict: false });
    expect(entries).toEqual([
      {
        userId: 'u1',
        event: {
          type: 'notification',
          action: 'created',
          notificationId: 'n1',
          notificationType: 'ORDER_UPDATE',
          title: 'title n1',
          body: 'body n1',
          data: null, // arrays are rejected by asPlainObject
        },
      },
    ]);
  });

  it('logs and continues when cache invalidation partially fails without strict delivery', async () => {
    invalidate.mockRejectedValueOnce(new Error('redis down'));
    await publishCreatedNotifications([record('n1', 'u1'), record('n2', 'u2')], 'orders');
    expect(warn).toHaveBeenCalledWith(
      'orders: unread notification cache invalidation partially failed',
      { batchSize: 2, failures: 1 }
    );
    expect(publishMany).toHaveBeenCalledTimes(1);
  });

  it('throws before any SSE publish when strict invalidation fails', async () => {
    invalidate.mockRejectedValueOnce(new Error('redis down'));
    await expect(
      publishCreatedNotifications([record('n1', 'u1'), record('n2', 'u2')], 'orders', {
        strictDelivery: true,
      })
    ).rejects.toThrow('orders: unread notification cache invalidation failed for 1 recipient(s): redis down');
    expect(publishMany).not.toHaveBeenCalled();
    expect(scheduleEmail).not.toHaveBeenCalled();
  });

  it('logs but does not throw when the SSE publish fails without strict delivery', async () => {
    publishMany.mockRejectedValueOnce(new Error('stream down'));
    await expect(publishCreatedNotifications([record('n1', 'u1')], 'orders')).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(
      'orders: notification SSE publish failed after durable insert',
      expect.objectContaining({ batchSize: 1 })
    );
  });

  it('rethrows the SSE failure with strict delivery', async () => {
    const failure = new Error('stream down');
    publishMany.mockRejectedValueOnce(failure);
    await expect(
      publishCreatedNotifications([record('n1', 'u1')], 'orders', { strictDelivery: true })
    ).rejects.toBe(failure);
  });
});

describe('publishNotificationStateChanges', () => {
  it('ignores empty and blank recipients entirely', async () => {
    await publishNotificationStateChanges({ userIds: ['', 'u1', '', 'u1'], action: 'read' });
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalledWith('u1', { strict: false });

    jest.clearAllMocks();
    await publishNotificationStateChanges({ userIds: [], action: 'read' });
    expect(invalidate).not.toHaveBeenCalled();
    expect(publishMany).not.toHaveBeenCalled();
  });

  it('invalidates without publishing when the transition changed nothing', async () => {
    await publishNotificationStateChanges({ userIds: ['u1'], action: 'read', changed: false });
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(publishMany).not.toHaveBeenCalled();
  });

  it('publishes the transition event with the notification id when given', async () => {
    await publishNotificationStateChanges({
      userIds: ['u1', 'u2'],
      action: 'read',
      notificationId: 'n1',
      label: 'orders',
    });
    const [entries] = publishMany.mock.calls[0];
    expect(entries).toEqual([
      { userId: 'u1', event: { type: 'notification', action: 'read', notificationId: 'n1' } },
      { userId: 'u2', event: { type: 'notification', action: 'read', notificationId: 'n1' } },
    ]);
  });

  it('omits notificationId for bulk transitions so clients refetch', async () => {
    await publishNotificationStateChanges({ userIds: ['u1'], action: 'read' });
    const [entries] = publishMany.mock.calls[0];
    expect(entries[0].event).toEqual({ type: 'notification', action: 'read' });
    expect('notificationId' in entries[0].event).toBe(false);
  });

  it('logs and swallows SSE failures after the DB commit', async () => {
    publishMany.mockRejectedValueOnce(new Error('stream down'));
    await expect(
      publishNotificationStateChanges({ userIds: ['u1'], action: 'deleted', label: 'orders' })
    ).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(
      'orders: notification state SSE publish failed after DB commit',
      expect.objectContaining({ action: 'deleted' })
    );
  });
});

describe('publishNotificationStateChange', () => {
  it('delegates with a single-recipient batch', async () => {
    await publishNotificationStateChange({ userId: 'u1', action: 'read', notificationId: 'n9' });
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalledWith('u1', { strict: false });
    const [entries] = publishMany.mock.calls[0];
    expect(entries).toHaveLength(1);
    expect(entries[0]).toEqual({
      userId: 'u1',
      event: { type: 'notification', action: 'read', notificationId: 'n9' },
    });
  });
});
