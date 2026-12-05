/**
 * Called by notificationsRepository right after an in-app notification row is
 * written. Fire-and-forget and exception-proof: a scheduling failure must
 * never fail the action that produced the notification.
 *
 * Does nothing unless the queue is enabled AND the type may escalate to email
 * (see notificationEmailFallback.ts). Whether THIS user wants the email is
 * decided when the job runs, not here — that keeps the write path free of an
 * extra user lookup per notification, and the per-user jobId bounds the job
 * count to one pending check per user per window.
 */
import { env } from '../../config/env';
import { logger } from '../observability/logger';
import { isEmailFallbackType } from './notificationEmailFallback';
import { scheduleGoEmailFallback } from '../notifications/goNotificationQueue';

export function maybeScheduleEmailFallback(userId: string, type: string): void {
  if (!isEmailFallbackType(type)) return;
  if (process.env.GO_WORKER_NOTIFICATION_QUEUE_ENABLED === 'true') {
    void scheduleGoEmailFallback(userId).catch(async err => {
      logger.warn('Go Email fallback scheduling failed; trying BullMQ fallback', {
        userId,
        err: err instanceof Error ? err.message : String(err),
      });
      if (env.notificationQueue?.enabled !== true) return;
      try {
        const queue = await import('../queue/notificationQueue');
        await queue.scheduleEmailFallback(userId);
      } catch (fallbackError) {
        logger.error('Both Go and BullMQ Email fallback scheduling failed', {
          userId,
          error: fallbackError instanceof Error ? fallbackError.message : String(fallbackError),
        });
      }
    });
    return;
  }
  if (env.notificationQueue?.enabled !== true) return;
  void import('../queue/notificationQueue')
    .then(q => q.scheduleEmailFallback(userId))
    .catch(err =>
      logger.warn('Email fallback scheduling failed', {
        userId,
        err: err instanceof Error ? err.message : String(err),
      })
    );
}
