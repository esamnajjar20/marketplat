/**
 * Appointment reminders + review requests.
 *  - Reminder: SCHEDULED appointments starting within REMINDER_WINDOW_HOURS.
 *  - Review request: COMPLETED appointments that ended >= REVIEW_DELAY_HOURS ago
 *    (and within REVIEW_MAX_AGE_DAYS) whose request has no review yet.
 * Each row is claimed with a conditional UPDATE on its marker column, so the
 * job is idempotent and safe if two runners overlap.
 */
import { prisma } from '../config/prisma';
import { closeRedisServiceClients } from '../config/redis';
import { logger } from '../shared/observability/logger';
import { notificationEvents } from '../modules/engagement/notifications/notifications.service';
import { shutdownNotificationStream } from '../shared/realtime/notificationStream';

const REMINDER_WINDOW_HOURS = 24;
const REVIEW_DELAY_HOURS = 2;
const REVIEW_MAX_AGE_DAYS = 7;
const BATCH_SIZE = 200;
const MAX_BATCHES = 25;

const requestInclude = {
  request: {
    select: {
      id: true,
      customerId: true,
      review: { select: { id: true } },
      listing: { select: { title: true } },
    },
  },
} as const;

async function sendReminders(now: Date): Promise<number> {
  const horizon = new Date(now.getTime() + REMINDER_WINDOW_HOURS * 3_600_000);
  let sent = 0;
  for (let batch = 0; batch < MAX_BATCHES; batch += 1) {
    const due = await prisma.appointment.findMany({
      where: {
        status: 'SCHEDULED',
        reminderSentAt: null,
        requestId: { not: null },
        scheduledStart: { gt: now, lte: horizon },
      },
      include: requestInclude,
      orderBy: { scheduledStart: 'asc' },
      take: BATCH_SIZE,
    });
    if (due.length === 0) break;
    for (const appt of due) {
      const claimed = await prisma.appointment.updateMany({
        where: { id: appt.id, status: 'SCHEDULED', reminderSentAt: null },
        data: { reminderSentAt: now },
      });
      if (claimed.count !== 1 || !appt.request) continue;
      try {
        await notificationEvents.onAppointmentReminder(
          appt.request.customerId,
          appt.request.id,
          appt.request.listing.title,
          appt.scheduledStart,
          appt.id
        );
        sent += 1;
      } catch (err) {
        logger.error('[appointmentReminders] reminder failed', { err, appointmentId: appt.id });
      }
    }
    if (due.length < BATCH_SIZE) break;
  }
  return sent;
}

async function sendReviewRequests(now: Date): Promise<number> {
  const latest = new Date(now.getTime() - REVIEW_DELAY_HOURS * 3_600_000);
  const earliest = new Date(now.getTime() - REVIEW_MAX_AGE_DAYS * 86_400_000);
  let sent = 0;
  for (let batch = 0; batch < MAX_BATCHES; batch += 1) {
    const due = await prisma.appointment.findMany({
      where: {
        status: 'COMPLETED',
        reviewRequestedAt: null,
        requestId: { not: null },
        scheduledEnd: { lte: latest, gte: earliest },
        request: { review: null },
      },
      include: requestInclude,
      orderBy: { scheduledEnd: 'asc' },
      take: BATCH_SIZE,
    });
    if (due.length === 0) break;
    for (const appt of due) {
      const claimed = await prisma.appointment.updateMany({
        where: { id: appt.id, status: 'COMPLETED', reviewRequestedAt: null },
        data: { reviewRequestedAt: now },
      });
      if (claimed.count !== 1 || !appt.request) continue;
      try {
        await notificationEvents.onServiceReviewRequest(
          appt.request.customerId,
          appt.request.id,
          appt.request.listing.title,
          appt.id
        );
        sent += 1;
      } catch (err) {
        logger.error('[appointmentReminders] review request failed', {
          err,
          appointmentId: appt.id,
        });
      }
    }
    if (due.length < BATCH_SIZE) break;
  }
  return sent;
}

async function main(): Promise<void> {
  const now = new Date();
  const reminders = await sendReminders(now);
  const reviewRequests = await sendReviewRequests(now);
  logger.info('[appointmentReminders] done', { reminders, reviewRequests });
}

main()
  .catch(error => {
    logger.error('[appointmentReminders] run failed', { error });
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    await closeRedisServiceClients().catch(() => undefined);
    await shutdownNotificationStream().catch(() => undefined);
  });
