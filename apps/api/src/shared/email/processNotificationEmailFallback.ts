import type { NotificationType } from '@prisma/client';
import { env } from '../../config/env';
import { prisma } from '../../config/prisma';
import { queueRedis as redis } from '../../config/redis';
import { emailService } from './emailService';
import { presence } from '../realtime/presence';
import { evaluateQuietHours } from '../notifications/quietHours';
import {
  DIGEST_MAX_ITEMS,
  EMAIL_FALLBACK_TYPES,
  emailFallbackGapKey,
  summarizeDigest,
  userWantsEmailFallback,
} from './notificationEmailFallback';
import { scheduleGoEmailFallback } from '../notifications/goNotificationQueue';

const MAX_DEFERRALS = 2;
const LOOKBACK_MS = 24 * 60 * 60 * 1000;

/** The Go queue owns timing/retries; this API adapter performs user policy,
 * presence and email composition using the existing canonical services. */
export async function processNotificationEmailFallback(
  userId: string,
  deferrals = 0,
  idempotencyScope?: string
): Promise<void> {
  if (!env.email.isConfigured) return;
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { email: true, emailVerified: true, isActive: true, notificationPreferences: true },
  });
  if (!user?.isActive || !user.emailVerified || !user.email) return;
  if (!userWantsEmailFallback(user.notificationPreferences)) return;

  const quiet = evaluateQuietHours(user.notificationPreferences, false);
  if (quiet.blocked) {
    if (deferrals < MAX_DEFERRALS) {
      await scheduleGoEmailFallback(
        userId,
        deferrals + 1,
        quiet.resumeInMs + Math.floor(Math.random() * 60_000)
      );
    }
    return;
  }
  const presenceMap = await presence.getPresence([userId]);
  if (presenceMap[userId]?.online) return;

  const where = {
    userId,
    readAt: null,
    type: { in: [...EMAIL_FALLBACK_TYPES] as NotificationType[] },
    createdAt: { gte: new Date(Date.now() - LOOKBACK_MS) },
  };
  const [items, total] = await Promise.all([
    prisma.notification.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: DIGEST_MAX_ITEMS,
      select: { title: true, body: true },
    }),
    prisma.notification.count({ where }),
  ]);
  if (items.length === 0) return;

  const gapKey = emailFallbackGapKey(userId);
  const claimed = await redis.set(
    gapKey,
    '1',
    'EX',
    env.notificationQueue.emailFallbackGapMinutes * 60,
    'NX'
  );
  if (claimed !== 'OK') return;
  const sent = await emailService.sendNotificationDigestEmail(
    user.email,
    summarizeDigest(items, total),
    idempotencyScope
  );
  if (!sent) {
    await redis.del(gapKey).catch(() => undefined);
    throw new Error('Notification digest email was not sent');
  }
}
