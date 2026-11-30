import { prisma } from '../../config/prisma';
import { Prisma, FcmDeviceToken } from '@prisma/client';
import { randomUUID } from 'node:crypto';

/**
 * NEW — mirrors pushSubscriptionsRepository.ts's shape exactly (same
 * "single repository-layer owner per model" convention documented in
 * that file's header): centralizes all prisma.fcmDeviceToken access
 * here rather than letting the service and the push-sender each talk
 * to prisma directly.
 */
export interface UpsertFcmDeviceTokenInput {
  userId: string;
  token: string;
  platform: string;
  /** Default device label for a NEW row only (see deviceLabel.ts). */
  defaultLabel?: string | null;
}

export const fcmDeviceTokensRepository = {
  // See pushSubscriptionsRepository.findByIdForUser — jobs carry ids, not tokens.
  findByIdForUser: (id: string, userId: string): Promise<FcmDeviceToken | null> =>
    prisma.fcmDeviceToken.findFirst({ where: { id, userId } }),

  findManyByUserId: (userId: string): Promise<FcmDeviceToken[]> =>
    prisma.fcmDeviceToken.findMany({ where: { userId } }),

  // Same rationale as pushSubscriptionsRepository.upsert: `token` is
  // globally unique per device/installation, so re-registering (app
  // reopen, FCM token refresh) updates the existing row instead of
  // erroring on the unique constraint or duplicating it. The authenticated
  // registration follows the current session on shared devices, matching the
  // existing PUSH-OWNERSHIP-01 behavior.
  upsert: async (input: UpsertFcmDeviceTokenInput): Promise<FcmDeviceToken> => {
    // Registration can run on every app launch. Do not write lastSeenAt more
    // than once per 15 minutes unless ownership/platform changes. Credential
    // and account reassignment remain immediate; user-chosen labels survive.
    const rows = await prisma.$queryRaw<FcmDeviceToken[]>`
      INSERT INTO "fcm_device_tokens" AS stored
        ("id", "userId", "token", "platform", "label", "createdAt", "lastSeenAt")
      VALUES
        (${randomUUID()}, ${input.userId}, ${input.token}, ${input.platform}, ${input.defaultLabel ?? null}, NOW(), NOW())
      ON CONFLICT ("token") DO UPDATE SET
        "userId" = EXCLUDED."userId",
        "platform" = EXCLUDED."platform",
        "lastSeenAt" = CASE
          WHEN stored."lastSeenAt" <= NOW() - INTERVAL '15 minutes'
            OR stored."userId" IS DISTINCT FROM EXCLUDED."userId"
            OR stored."platform" IS DISTINCT FROM EXCLUDED."platform"
          THEN NOW() ELSE stored."lastSeenAt" END
      WHERE stored."userId" IS DISTINCT FROM EXCLUDED."userId"
         OR stored."platform" IS DISTINCT FROM EXCLUDED."platform"
         OR stored."lastSeenAt" <= NOW() - INTERVAL '15 minutes'
      RETURNING "id", "userId", "token", "platform", "label", "createdAt", "lastSeenAt"
    `;
    if (rows[0]) return rows[0];
    // Scope the no-write read to the current authenticated owner to avoid
    // returning a concurrently reassigned installation to the previous user.
    const existing = await prisma.fcmDeviceToken.findFirst({
      where: { token: input.token, userId: input.userId, platform: input.platform },
    });
    if (!existing) throw new Error('FCM device token upsert did not return or persist a row');
    return existing;
  },

  // ── Device list — same ownership-in-the-WHERE shape as the web-push repo. ──
  listForUser: (userId: string): Promise<FcmDeviceToken[]> =>
    prisma.fcmDeviceToken.findMany({ where: { userId }, orderBy: { lastSeenAt: 'desc' } }),

  renameForUser: (userId: string, id: string, label: string): Promise<Prisma.BatchPayload> =>
    prisma.fcmDeviceToken.updateMany({ where: { id, userId }, data: { label } }),

  deleteByIdForUser: (userId: string, id: string): Promise<Prisma.BatchPayload> =>
    prisma.fcmDeviceToken.deleteMany({ where: { id, userId } }),

  deleteForUser: (userId: string, token: string): Promise<Prisma.BatchPayload> =>
    prisma.fcmDeviceToken.deleteMany({ where: { userId, token } }),

  // Used by fcmPushService.ts to prune tokens FCM has permanently
  // rejected (uninstall, app data cleared, token expired) — same
  // pattern as pushSubscriptionsRepository.deleteByEndpoints.
  // an empty `in` array is a
  // full-table delete in some ORMs and a no-op in others — Prisma
  // happens to treat it as "match nothing", but that's implicit
  // behavior that shouldn't be relied on. Callers already guard with
  // `if (tokens.length > 0)`, and this explicit early return makes the
  // contract local to the repository so a future caller can't
  // accidentally wipe every row with an empty list.
  deleteByTokens: async (tokens: string[]): Promise<Prisma.BatchPayload> => {
    if (tokens.length === 0) return { count: 0 };
    return prisma.fcmDeviceToken.deleteMany({ where: { token: { in: tokens } } });
  },
};
