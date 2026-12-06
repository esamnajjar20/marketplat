/**
 * processNotificationEmailFallback unit coverage (coverage batch 8).
 * The Go-queue adapter twin of processEmailFallback: same policy chain, but
 * deferrals reschedule through goNotificationQueue and the send carries the
 * caller's idempotency scope.
 */
import { processNotificationEmailFallback } from '../../src/shared/email/processNotificationEmailFallback';
import { scheduleGoEmailFallback } from '../../src/shared/notifications/goNotificationQueue';
import { emailService } from '../../src/shared/email/emailService';
import { presence } from '../../src/shared/realtime/presence';
import { evaluateQuietHours } from '../../src/shared/notifications/quietHours';
import { prisma } from '../../src/config/prisma';
import { queueRedis as redis } from '../../src/config/redis';

jest.mock('../../src/config/env', () => ({
  env: {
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
jest.mock('../../src/shared/notifications/goNotificationQueue', () => ({
  scheduleGoEmailFallback: jest.fn().mockResolvedValue(undefined),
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

const eligibleUser = {
  email: 'u@example.com',
  emailVerified: true,
  isActive: true,
  notificationPreferences: { emailFallback: true },
};
const unread = [{ title: 'عرض سعر جديد', body: 'تفاصيل' }];

const happyPathMocks = () => {
  (prisma.user.findUnique as jest.Mock).mockResolvedValue(eligibleUser);
  (evaluateQuietHours as jest.Mock).mockReturnValue({ blocked: false });
  (presence.getPresence as jest.Mock).mockResolvedValue({});
  (prisma.notification.findMany as jest.Mock).mockResolvedValue(unread);
  (prisma.notification.count as jest.Mock).mockResolvedValue(4);
  (redis.set as jest.Mock).mockResolvedValue('OK');
  (emailService.sendNotificationDigestEmail as jest.Mock).mockResolvedValue(true);
};

beforeEach(() => {
  jest.clearAllMocks();
  (global as { __flags?: Record<string, boolean> }).__flags = { email: true };
});

describe('processNotificationEmailFallback', () => {
  it('exits before the database when email is not configured', async () => {
    (global as { __flags?: Record<string, boolean> }).__flags = { email: false };
    await processNotificationEmailFallback('u1');
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it('exits for missing, inactive, unverified or opted-out users', async () => {
    (prisma.user.findUnique as jest.Mock)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ ...eligibleUser, isActive: false })
      .mockResolvedValueOnce({ ...eligibleUser, email: null })
      .mockResolvedValueOnce({ ...eligibleUser, notificationPreferences: null });
    for (let i = 0; i < 4; i++) {
      await processNotificationEmailFallback('u1');
    }
    expect(evaluateQuietHours).not.toHaveBeenCalled();
  });

  it('reschedules through the Go queue while quiet hours block, up to two deferrals', async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(eligibleUser);
    (evaluateQuietHours as jest.Mock).mockReturnValue({ blocked: true, resumeInMs: 90_000 });

    await processNotificationEmailFallback('u1', 0);
    expect(scheduleGoEmailFallback).toHaveBeenCalledTimes(1);
    const [userId, deferrals, delay] = (scheduleGoEmailFallback as jest.Mock).mock.calls[0];
    expect(userId).toBe('u1');
    expect(deferrals).toBe(1);
    expect(delay).toBeGreaterThanOrEqual(90_000);
    expect(delay).toBeLessThan(150_000);

    jest.clearAllMocks();
    await processNotificationEmailFallback('u1', 2);
    expect(scheduleGoEmailFallback).not.toHaveBeenCalled();
  });

  it('exits while the user is online', async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(eligibleUser);
    (evaluateQuietHours as jest.Mock).mockReturnValue({ blocked: false });
    (presence.getPresence as jest.Mock).mockResolvedValue({ u1: { online: true } });
    await processNotificationEmailFallback('u1');
    expect(prisma.notification.findMany).not.toHaveBeenCalled();
  });

  it('exits when nothing unread is eligible, and when the gap claim is lost', async () => {
    happyPathMocks();
    (prisma.notification.findMany as jest.Mock).mockResolvedValueOnce([]);
    await processNotificationEmailFallback('u1');
    expect(redis.set).not.toHaveBeenCalled();

    happyPathMocks();
    (redis.set as jest.Mock).mockResolvedValueOnce(null);
    await processNotificationEmailFallback('u1');
    expect(emailService.sendNotificationDigestEmail).not.toHaveBeenCalled();
  });

  it('sends the digest with the caller idempotency scope and the capped summary', async () => {
    happyPathMocks();
    await processNotificationEmailFallback('u1', 0, 'digest:2026-12-06');
    const [to, summary, scope] = (emailService.sendNotificationDigestEmail as jest.Mock).mock.calls[0];
    expect(to).toBe('u@example.com');
    expect(scope).toBe('digest:2026-12-06');
    expect(summary.shown).toEqual(unread);
    expect(summary.more).toBe(3); // 4 unread, 1 shown
    expect(summary.subject).toContain('4');
  });

  it('releases the gap claim and throws when the send fails', async () => {
    happyPathMocks();
    (emailService.sendNotificationDigestEmail as jest.Mock).mockResolvedValue(false);
    await expect(processNotificationEmailFallback('u1')).rejects.toThrow(
      'Notification digest email was not sent'
    );
    expect(redis.del).toHaveBeenCalledWith('emailfb_gap_u1');
  });
});
