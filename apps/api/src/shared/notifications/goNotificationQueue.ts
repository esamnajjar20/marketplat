import { randomUUID, createHash } from 'node:crypto';
import { prisma } from '../../config/prisma';
import type { NotificationPushPayload } from '@marketplat/contracts';

function stableDedupeKey(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

async function enqueue(input: {
  jobType: 'PUSH' | 'EMAIL_FALLBACK';
  userId: string;
  payload: Record<string, unknown>;
  availableAt: Date;
  dedupeKey?: string;
}): Promise<void> {
  const id = randomUUID();
  await prisma.$executeRaw`
    INSERT INTO "go_notification_jobs"
      ("id", "jobType", "userId", "payload", "dedupeKey", "availableAt", "createdAt")
    VALUES
      (${id}, ${input.jobType}, ${input.userId}, ${JSON.stringify(input.payload)}::jsonb,
       ${input.dedupeKey ?? null}, ${input.availableAt}, NOW())
    ON CONFLICT ("dedupeKey")
      WHERE "dedupeKey" IS NOT NULL AND "completedAt" IS NULL AND "deadLetterAt" IS NULL
    DO UPDATE SET
      "payload" = EXCLUDED."payload",
      "availableAt" = LEAST("go_notification_jobs"."availableAt", EXCLUDED."availableAt"),
      "lockedAt" = CASE WHEN "go_notification_jobs"."lockedAt" IS NULL THEN NULL ELSE "go_notification_jobs"."lockedAt" END,
      "lastError" = NULL
  `;
}

export function enqueueGoPush(
  userId: string,
  payload: NotificationPushPayload,
  delayMs = 0
): Promise<void> {
  const dedupeKey = delayMs > 0 && payload.tag
    ? `push:${stableDedupeKey(`${userId}:${payload.tag}`)}`
    : undefined;
  return enqueue({
    jobType: 'PUSH',
    userId,
    payload: payload as unknown as Record<string, unknown>,
    availableAt: new Date(Date.now() + Math.max(0, Math.round(delayMs))),
    dedupeKey,
  });
}

export function scheduleGoEmailFallback(userId: string, deferrals = 0, delayMs = 0): Promise<void> {
  return enqueue({
    jobType: 'EMAIL_FALLBACK',
    userId,
    payload: { deferrals: Math.max(0, Math.min(2, Math.trunc(deferrals))) },
    availableAt: new Date(Date.now() + Math.max(0, Math.round(delayMs))),
    // Each quiet-hours deferral is a distinct queue generation. Reusing the
    // currently leased key would update the locked row and then the current
    // worker would mark it complete, swallowing the future deferral.
    dedupeKey: `email:${stableDedupeKey(userId)}:${Math.max(0, Math.min(2, Math.trunc(deferrals)))}`,
  });
}
