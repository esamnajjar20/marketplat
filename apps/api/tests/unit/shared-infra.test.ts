/**
 * Small shared helpers unit coverage (coverage batch 5):
 * paymentMethodSchema, cacheInvalidationRegistry, publishDurableNotifications.
 */
import { storePaymentMethodSchema } from '../../src/shared/utils/paymentMethodSchema';
import { getCacheInvalidationRule } from '../../src/shared/cache/cacheInvalidationRegistry';
import { publishDurableNotifications } from '../../src/shared/go-worker/publishDurableNotifications';
import { publishCreatedNotifications } from '../../src/shared/notifications/notificationLifecycle';

jest.mock('../../src/shared/notifications/notificationLifecycle', () => ({
  publishCreatedNotifications: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../src/shared/observability/logger', () => ({
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() },
}));

describe('storePaymentMethodSchema', () => {
  const valid = {
    id: 'pm1',
    kind: 'jawwal',
    label: 'جوال',
    accountName: 'اسم الحساب',
    accountNumber: '0599123456',
  };

  it('accepts every documented kind and rejects unknown ones', () => {
    for (const kind of ['jawwal', 'palpay', 'bank', 'custom']) {
      expect(storePaymentMethodSchema.safeParse({ ...valid, kind }).success).toBe(true);
    }
    expect(storePaymentMethodSchema.safeParse({ ...valid, kind: 'crypto' }).success).toBe(false);
  });

  it('enforces the field bounds', () => {
    expect(storePaymentMethodSchema.safeParse({ ...valid, id: '' }).success).toBe(false);
    expect(storePaymentMethodSchema.safeParse({ ...valid, label: '' }).success).toBe(false);
    expect(storePaymentMethodSchema.safeParse({ ...valid, accountNumber: '12' }).success).toBe(false);
    expect(
      storePaymentMethodSchema.safeParse({ ...valid, accountNumber: 'x'.repeat(41) }).success
    ).toBe(false);
    expect(
      storePaymentMethodSchema.safeParse({ ...valid, accountName: 'x'.repeat(101) }).success
    ).toBe(false);
  });
});

describe('getCacheInvalidationRule', () => {
  it('matches a prefix exactly, as a path segment, or before the query string', () => {
    const rule = getCacheInvalidationRule('/ads');
    expect(rule).not.toBeNull();
    expect(getCacheInvalidationRule('/ads/123')).toEqual(rule);
    expect(getCacheInvalidationRule('/ads?city=gaza')).toEqual(rule);
  });

  it('does not match a longer word sharing the prefix, and returns null for unknown paths', () => {
    const rule = getCacheInvalidationRule('/ads');
    expect(rule).not.toBeNull();
    // "/ads" must not swallow "/adsense" style siblings
    expect(getCacheInvalidationRule('/adsense')).not.toEqual(rule);
    expect(getCacheInvalidationRule('/definitely-not-real')).toBeNull();
  });
});

describe('publishDurableNotifications', () => {
  const publish = publishCreatedNotifications as jest.Mock;
  beforeEach(() => jest.clearAllMocks());

  it('does nothing for an empty id list', async () => {
    const prisma = { notification: { findMany: jest.fn() } };
    await publishDurableNotifications(prisma as never, [], 'test');
    expect(prisma.notification.findMany).not.toHaveBeenCalled();
  });

  it('loads rows in 500-id slices and publishes them', async () => {
    const rows = [{ id: 'n1', userId: 'u1', type: 'T', title: 't', body: 'b', data: null }];
    const prisma = { notification: { findMany: jest.fn().mockResolvedValue(rows) } };
    const ids = Array.from({ length: 501 }, (_, i) => `n${i}`);
    await publishDurableNotifications(prisma as never, ids, 'test');
    expect(prisma.notification.findMany).toHaveBeenCalledTimes(2);
    expect(prisma.notification.findMany.mock.calls[0][0].where.id.in).toHaveLength(500);
    expect(prisma.notification.findMany.mock.calls[1][0].where.id.in).toHaveLength(1);
    expect(publish).toHaveBeenCalledTimes(2);
    expect(publish).toHaveBeenCalledWith(rows, 'test durable notifications');
  });

  it('swallows query failures after logging them', async () => {
    const prisma = { notification: { findMany: jest.fn().mockRejectedValue(new Error('db down')) } };
    await expect(publishDurableNotifications(prisma as never, ['n1'], 'test')).resolves.toBeUndefined();
    expect(publish).not.toHaveBeenCalled();
  });
});
