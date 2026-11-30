import { prisma } from '../../config/prisma';
import { Prisma, PushSubscription } from '@prisma/client';
import { randomUUID } from 'node:crypto';

/**
 * pushService.ts (shared/utils) previously called
 * `prisma.pushSubscription.*` directly, bypassing
 * notifications.repository.ts even though that file already owns
 * upsertPushSubscription/deletePushSubscription for this exact model —
 * two independent code paths reading/writing the same table.
 *
 * The NOT "make pushService import notifications.repository" —
 * every file under shared/utils/ in this codebase imports only from
 * shared/config/other shared/utils modules, never from modules/*
 * (checked: no exception anywhere else in shared/). Having
 * shared/notifications/pushService.ts depend on modules/engagement/notifications would be
 * a new, backwards dependency direction not used anywhere else in this
 * project, and shared/ code is meant to be safely importable from any
 * module — depending back on one specific module breaks that.
 *
 * Instead, PushSubscription access is centralized here, in shared/utils
 * (alongside userCache.ts, unreadNotificationsCache.ts, etc. — other
 * single-model data-access helpers that live in shared/ because
 * multiple layers need them). Both pushService.ts and
 * notifications.repository.ts now call into this single place instead
 * of each talking to prisma.pushSubscription directly — one source of
 * truth for how this table is read and written, matching how every
 * other model in this project has exactly one repository-layer owner.
 */
export interface UpsertPushSubscriptionInput {
  userId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  /** Default device label for a NEW row only (see deviceLabel.ts). */
  defaultLabel?: string | null;
}

export const pushSubscriptionsRepository = {
  findManyByUserId: (userId: string): Promise<PushSubscription[]> =>
    prisma.pushSubscription.findMany({ where: { userId } }),

  // Queue jobs carry the row id (never the endpoint/keys — those are
  // credentials and must not sit in Redis). userId is checked too so a stale
  // job can never deliver to a row that has since moved to another account
  // (PUSH-OWNERSHIP-01 reassigns rows between users on shared devices).
  findByIdForUser: (id: string, userId: string): Promise<PushSubscription | null> =>
    prisma.pushSubscription.findFirst({ where: { id, userId } }),

  // (moved from notifications.repository.ts, same
  // upsert-on-endpoint rationale — endpoint is globally unique, see the
  // PushSubscription model's own doc comment in schema.prisma):
  // re-subscribing the same browser updates its existing row's keys
  // instead of erroring on the unique constraint or creating a
  // duplicate. The authenticated re-registration follows the current
  // session on shared devices (PUSH-OWNERSHIP-01), while label remains
  // user-owned and is never overwritten.
  upsert: async (input: UpsertPushSubscriptionInput): Promise<PushSubscription> => {
    // Browser registration may happen on every application launch. Persist a
    // fresh lastSeenAt at most every 15 minutes, but apply endpoint-key or
    // account ownership changes immediately. The endpoint remains the unique
    // installation identity and a user-selected label is never overwritten.
    const rows = await prisma.$queryRaw<PushSubscription[]>`
      INSERT INTO "push_subscriptions" AS stored
        ("id", "userId", "endpoint", "p256dh", "auth", "label", "createdAt", "lastSeenAt")
      VALUES
        (${randomUUID()}, ${input.userId}, ${input.endpoint}, ${input.p256dh}, ${input.auth}, ${input.defaultLabel ?? null}, NOW(), NOW())
      ON CONFLICT ("endpoint") DO UPDATE SET
        "userId" = EXCLUDED."userId",
        "p256dh" = EXCLUDED."p256dh",
        "auth" = EXCLUDED."auth",
        "lastSeenAt" = CASE
          WHEN stored."lastSeenAt" <= NOW() - INTERVAL '15 minutes'
            OR stored."userId" IS DISTINCT FROM EXCLUDED."userId"
            OR stored."p256dh" IS DISTINCT FROM EXCLUDED."p256dh"
            OR stored."auth" IS DISTINCT FROM EXCLUDED."auth"
          THEN NOW() ELSE stored."lastSeenAt" END
      WHERE stored."userId" IS DISTINCT FROM EXCLUDED."userId"
         OR stored."p256dh" IS DISTINCT FROM EXCLUDED."p256dh"
         OR stored."auth" IS DISTINCT FROM EXCLUDED."auth"
         OR stored."lastSeenAt" <= NOW() - INTERVAL '15 minutes'
      RETURNING "id", "userId", "endpoint", "p256dh", "auth", "label", "createdAt", "lastSeenAt"
    `;
    if (rows[0]) return rows[0];
    // Scope the no-write read to the authenticated owner and current key set;
    // a concurrent ownership reassignment must never return another account's row.
    const existing = await prisma.pushSubscription.findFirst({
      where: {
        endpoint: input.endpoint,
        userId: input.userId,
        p256dh: input.p256dh,
        auth: input.auth,
      },
    });
    if (!existing) throw new Error('Push subscription upsert did not return or persist a row');
    return existing;
  },

  // ── Device list ───────────────────────────────────────────────────
  // All three are scoped by userId in the WHERE clause (ownership-in-the-
  // query, like deleteForUser) so an id guessed from another account is a no-op.
  listForUser: (userId: string): Promise<PushSubscription[]> =>
    prisma.pushSubscription.findMany({ where: { userId }, orderBy: { lastSeenAt: 'desc' } }),

  renameForUser: (userId: string, id: string, label: string): Promise<Prisma.BatchPayload> =>
    prisma.pushSubscription.updateMany({ where: { id, userId }, data: { label } }),

  deleteByIdForUser: (userId: string, id: string): Promise<Prisma.BatchPayload> =>
    prisma.pushSubscription.deleteMany({ where: { id, userId } }),

  // Scoped to userId so a caller can never delete someone else's
  // subscription by guessing/replaying an endpoint.
  deleteForUser: (userId: string, endpoint: string): Promise<Prisma.BatchPayload> =>
    prisma.pushSubscription.deleteMany({ where: { userId, endpoint } }),

  // Used by pushService.ts to prune subscriptions the push service has
  // permanently discarded (404/410 — see pushService.ts's isGoneError).
  // Not scoped to a single userId since a stale-endpoint cleanup batch
  // can span multiple recipients (pushService.notifyUsers' fan-out).
  deleteByEndpoints: (endpoints: string[]): Promise<Prisma.BatchPayload> =>
    prisma.pushSubscription.deleteMany({ where: { endpoint: { in: endpoints } } }),
};
