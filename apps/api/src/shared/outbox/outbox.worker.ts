import { randomUUID } from 'crypto';
import {
  ActivityEntityType,
  FollowTargetType,
  NotificationType,
  OutboxEvent,
  Prisma,
  UserActivityType,
} from '@prisma/client';
import { prisma } from '../../config/prisma';
import { logger } from '../observability/logger';
import { notificationDispatcher } from '../notifications/notificationDispatcher';
import { pushService, type PushPayload } from '../notifications/pushService';
import { pushSubscriptionsRepository } from '../notifications/pushSubscriptionsRepository';
import { fcmDeviceTokensRepository } from '../notifications/fcmDeviceTokensRepository';
import { fcmPushService } from '../notifications/fcmPushService';
import { isGoWorkerFcmPushEnabled, sendFcmTargetViaGo } from '../go-worker/fcmPush';
import { env } from '../../config/env';
import { bumpGeneration } from '../cache/swrCache';
import { withHomeInvalidationDependents } from '../../modules/discovery/home/home.cache.keys';
import { deliverEdgePurgeTags } from '../cache/edgePurge';
import { asPlainObject } from '../utils/asPlainObject';
import { getGoWorkerBaseUrl, getGoWorkerToken } from '../go-worker/goWorkerConfig';
import { matchesSearchQuery } from '../search/searchTextMatch';
import { readNotificationPreference } from '@marketplat/contracts';

// Claim one event at a time: leasing a batch and then processing it serially lets
// later events' leases expire while they wait behind a slow high-fan-out event.
const BATCH_SIZE = 1;
const LEASE_SECONDS = 120;
const LEASE_HEARTBEAT_INTERVAL_MS = 30_000;
// Idle polling backoff: 1s → 2s → 5s → 10s (max). Resets to 1s on any job.
const IDLE_BACKOFF_MS = [1_000, 2_000, 5_000, 10_000];
// BANDWIDTH-02: when Go confirms it owns the Outbox/Push queues, Express is only a
// watchdog. Polling the same tables every 10s duplicated Go's own loop, so back off
// to 60s (the Go status probe still flips Express back to full speed on failure).
const GO_PRIMARY_IDLE_BACKOFF_MS = [10_000, 30_000, 60_000];
// Go status probes are cached this long. The old 5s TTL was shorter than the idle
// sleep, so every loop iteration hit Go (and, through it, the database).
const GO_STATUS_CACHE_MS = 30_000;
const HEALTH_REPORT_INTERVAL_MS = 5 * 60_000; // BANDWIDTH-02: was 60s (~1.5KB aggregate query per tick)
const OUTBOX_RETENTION_INTERVAL_MS = 10 * 60_000;
const OUTBOX_PROCESSED_RETENTION_MS = 30 * 24 * 60 * 60 * 1_000;
const OUTBOX_RETENTION_BATCH_SIZE = 500;
// Completed push dispatches (and, via FK cascade, their per-device targets) are
// operational ledgers, not user data. Keep them long enough for investigation.
const PUSH_DISPATCH_RETENTION_MS = 30 * 24 * 60 * 60 * 1_000;
// Health anomalies for permanent push failures only count recent completions;
// otherwise one old failure would warn every minute until it is pruned.
const PUSH_FAILURE_HEALTH_WINDOW_MS = 24 * 60 * 60 * 1_000;
const STALE_EVENT_AGE_MS = 5 * 60 * 1_000;
const HIGH_ATTEMPT_THRESHOLD = 10;
// Quarantine poison events after bounded retries, but preserve their payload for operator recovery.
const MAX_PROCESSING_ATTEMPTS = 25;
const MAX_BACKOFF_MS = 60 * 60 * 1_000;
const NOTIFICATION_FANOUT_MAX_ATTEMPTS = 12;
const NOTIFICATION_FANOUT_MAX_BACKOFF_MS = 60 * 60_000;
const NOTIFICATION_FANOUT_EVENT_TYPES = [
  'FOLLOWED_ACTIVITY_NOTIFICATION',
  'SAVED_SEARCH_MATCH_NOTIFICATION',
  'SAVED_SEARCH_MATCH_SCAN',
  'MARKETPLACE_ORDER_NOTIFICATION',
] as const;
/** Bound post-commit work so high-fan-out events cannot create an unbounded promise burst. */
const POST_COMMIT_BATCH_SIZE = 50;
const PUSH_DISPATCH_MAX_PER_POLL = 10;
const PUSH_DISPATCH_MAX_ATTEMPTS = 25;

interface ActivityPayload {
  userId: string;
  type: UserActivityType;
  title: string;
  description?: string | null;
  entityType?: ActivityEntityType | null;
  entityId?: string | null;
  metadata?: unknown;
}

interface FollowTargetPayload {
  targetType: FollowTargetType;
  targetId: string;
}

interface FollowedActivityPayload {
  targets: FollowTargetPayload[];
  title: string;
  body: string;
  type: NotificationType;
  data: Record<string, unknown>;
}

interface MarketplaceOrderNotificationPayload {
  event: 'CREATED' | 'STATUS_CHANGED';
  orderId: string;
  buyerId: string;
  sellerId: string;
  actorId?: string;
  storeName: string;
  total?: string;
  currency?: string;
  status: string;
}

function parseMarketplaceOrderNotificationPayload(
  value: unknown
): MarketplaceOrderNotificationPayload {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Marketplace-order notification payload must be an object');
  }
  const payload = value as Record<string, unknown>;
  if (
    !['CREATED', 'STATUS_CHANGED'].includes(String(payload.event)) ||
    typeof payload.orderId !== 'string' ||
    !payload.orderId ||
    typeof payload.buyerId !== 'string' ||
    !payload.buyerId ||
    typeof payload.sellerId !== 'string' ||
    !payload.sellerId ||
    typeof payload.storeName !== 'string' ||
    !payload.storeName ||
    typeof payload.status !== 'string' ||
    !payload.status
  ) {
    throw new Error('Marketplace-order notification payload is missing required fields');
  }
  if (
    payload.event === 'CREATED' &&
    (typeof payload.total !== 'string' || typeof payload.currency !== 'string')
  ) {
    throw new Error('Marketplace-order creation payload is missing total/currency');
  }
  if (
    payload.event === 'STATUS_CHANGED' &&
    (typeof payload.actorId !== 'string' || !payload.actorId)
  ) {
    throw new Error('Marketplace-order status payload is missing actorId');
  }
  return payload as unknown as MarketplaceOrderNotificationPayload;
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} payload must be an object`);
  }
  return value as Record<string, unknown>;
}

function parseActivityPayload(value: unknown): ActivityPayload {
  const payload = asRecord(value, 'User-activity');
  if (
    typeof payload.userId !== 'string' ||
    !payload.userId ||
    typeof payload.type !== 'string' ||
    !payload.type ||
    typeof payload.title !== 'string' ||
    !payload.title
  ) {
    throw new Error('User-activity payload is missing required fields');
  }
  return payload as unknown as ActivityPayload;
}

function parseFollowedActivityPayload(value: unknown): FollowedActivityPayload {
  const payload = asRecord(value, 'Followed-activity');
  if (
    !Array.isArray(payload.targets) ||
    payload.targets.length === 0 ||
    typeof payload.title !== 'string' ||
    typeof payload.body !== 'string' ||
    typeof payload.type !== 'string'
  ) {
    throw new Error('Followed-activity payload is missing required fields');
  }
  for (const target of payload.targets) {
    const t = target as Record<string, unknown> | null;
    if (!t || typeof t.targetType !== 'string' || typeof t.targetId !== 'string' || !t.targetId) {
      throw new Error('Followed-activity payload has an invalid target');
    }
  }
  const data = payload.data;
  return {
    ...(payload as unknown as FollowedActivityPayload),
    data:
      data && typeof data === 'object' && !Array.isArray(data)
        ? (data as Record<string, unknown>)
        : {},
  };
}

interface SavedSearchMatchEntry {
  userId: string;
  savedSearchId: string;
  label: string;
}

interface SavedSearchMatchPayload {
  adId: string;
  adTitle: string;
  matches: SavedSearchMatchEntry[];
}

function parseSavedSearchMatchPayload(value: unknown): SavedSearchMatchPayload {
  const payload = asRecord(value, 'Saved-search');
  if (
    typeof payload.adId !== 'string' ||
    !payload.adId ||
    typeof payload.adTitle !== 'string' ||
    !Array.isArray(payload.matches)
  ) {
    throw new Error('Saved-search payload is missing required fields');
  }
  const matches: SavedSearchMatchEntry[] = payload.matches.map(raw => {
    const m = raw as Record<string, unknown> | null;
    if (
      !m ||
      typeof m.userId !== 'string' ||
      typeof m.savedSearchId !== 'string' ||
      typeof m.label !== 'string'
    ) {
      throw new Error('Saved-search payload has an invalid match entry');
    }
    return { userId: m.userId, savedSearchId: m.savedSearchId, label: m.label };
  });
  return { adId: payload.adId, adTitle: payload.adTitle, matches };
}

interface SavedSearchMatchScanPayload {
  entityType: 'AD' | 'PRODUCT' | 'SERVICE_LISTING';
  entityId: string;
  entityTitle: string;
  // Legacy Ad fields remain accepted so already-enqueued rows drain safely.
  adId: string;
  adTitle: string;
  productId: string | null;
  listingId: string | null;
  ownerUserId: string;
  title: string;
  description: string | null;
  city: string | null;
  categoryId: string | null;
  condition: string | null;
  price: string | null;
  snapshotAt: string;
  cursor: string | null;
}

function nullableString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function parseSavedSearchMatchScanPayload(value: unknown): SavedSearchMatchScanPayload {
  const payload = asRecord(value, 'Saved-search scan');
  const legacyAdId = typeof payload.adId === 'string' ? payload.adId : '';
  const entityType =
    payload.entityType === 'PRODUCT' || payload.entityType === 'SERVICE_LISTING'
      ? payload.entityType
      : 'AD';
  const entityId =
    typeof payload.entityId === 'string' && payload.entityId
      ? payload.entityId
      : entityType === 'PRODUCT'
        ? typeof payload.productId === 'string'
          ? payload.productId
          : ''
        : entityType === 'SERVICE_LISTING'
          ? typeof payload.listingId === 'string'
            ? payload.listingId
            : ''
          : legacyAdId;
  const entityTitle =
    typeof payload.entityTitle === 'string'
      ? payload.entityTitle
      : typeof payload.title === 'string'
        ? payload.title
        : typeof payload.adTitle === 'string'
          ? payload.adTitle
          : '';
  if (
    !entityId ||
    !entityTitle ||
    typeof payload.ownerUserId !== 'string' ||
    !payload.ownerUserId ||
    typeof payload.snapshotAt !== 'string' ||
    Number.isNaN(new Date(payload.snapshotAt).getTime())
  ) {
    throw new Error('Saved-search scan payload is missing required fields');
  }
  return {
    entityType,
    entityId,
    entityTitle,
    adId: legacyAdId,
    adTitle: typeof payload.adTitle === 'string' ? payload.adTitle : entityTitle,
    productId: nullableString(payload.productId),
    listingId: nullableString(payload.listingId),
    ownerUserId: payload.ownerUserId,
    title: entityTitle,
    description: nullableString(payload.description),
    city: nullableString(payload.city),
    categoryId: nullableString(payload.categoryId),
    condition: nullableString(payload.condition),
    price: payload.price === null || payload.price === undefined ? null : String(payload.price),
    snapshotAt: payload.snapshotAt,
    cursor: nullableString(payload.cursor),
  };
}

/** Matches saved-searches.service's entity-specific predicates on an outbox snapshot. */
function savedSearchMatchesEntity(
  filtersJson: unknown,
  entity: SavedSearchMatchScanPayload
): boolean {
  const filters = (
    filtersJson && typeof filtersJson === 'object' && !Array.isArray(filtersJson) ? filtersJson : {}
  ) as {
    type?: string;
    q?: string;
    city?: string;
    categoryId?: string;
    condition?: string;
    minPrice?: number;
    maxPrice?: number;
  };
  const expectedType =
    entity.entityType === 'PRODUCT'
      ? 'products'
      : entity.entityType === 'SERVICE_LISTING'
        ? 'services'
        : 'ads';
  // Rows saved before the `type` field existed default to Ad searches.
  if ((filters.type ?? 'ads') !== expectedType) return false;
  if (filters.q && !matchesSearchQuery([entity.title, entity.description], filters.q)) return false;
  if (entity.entityType === 'AD') {
    if (filters.city && (entity.city ?? '').toLowerCase() !== filters.city.toLowerCase())
      return false;
    if (filters.categoryId && entity.categoryId !== filters.categoryId) return false;
    if (filters.condition && entity.condition !== filters.condition) return false;
  } else if (filters.categoryId && entity.categoryId !== filters.categoryId) {
    return false;
  }

  const price = entity.price !== null ? Number(entity.price) : null;
  if (filters.minPrice !== undefined && (price === null || price < filters.minPrice)) return false;
  if (filters.maxPrice !== undefined && (price === null || price > filters.maxPrice)) return false;
  return true;
}

function preferenceAllowsStoreUpdates(value: unknown): boolean {
  return readNotificationPreference(value, 'storeUpdates');
}

function preferenceAllowsSavedSearch(value: unknown): boolean {
  return readNotificationPreference(value, 'savedSearch');
}

interface GoOutboxNotification {
  id: string;
  userId: string;
  type: string;
  title: string;
  body: string;
  data: unknown;
}

interface GoOutboxResult {
  eventId: string;
  eventType: string;
  processed: true;
  created: GoOutboxNotification[];
}

function isGoOutboxNotification(value: unknown): value is GoOutboxNotification {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row.id === 'string' &&
    typeof row.userId === 'string' &&
    typeof row.type === 'string' &&
    typeof row.title === 'string' &&
    typeof row.body === 'string' &&
    (row.data === null || (typeof row.data === 'object' && !Array.isArray(row.data)))
  );
}

function isGoOutboxResult(value: unknown, event: OutboxEvent): value is GoOutboxResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return (
    row.eventId === event.id &&
    row.eventType === event.eventType &&
    row.processed === true &&
    (row.created === undefined ||
      (Array.isArray(row.created) && row.created.every(isGoOutboxNotification)))
  );
}

/**
 * A Go call can time out after the remote transaction has begun. Both Go and
 * this fallback acquire the same transaction-scoped event lock, so Express
 * never races a still-running Go transaction when deciding to fall back.
 */
async function tryAcquireOutboxExecutionLock(
  tx: Prisma.TransactionClient,
  eventId: string
): Promise<boolean> {
  const rows = await tx.$queryRaw<Array<{ locked: boolean }>>`
    SELECT pg_try_advisory_xact_lock(
      hashtextextended(${'marketplat-outbox:' + eventId}, 0)
    ) AS locked
  `;
  return rows[0]?.locked === true;
}

/**
 * Ask Go to perform the transactional database part of selected outbox events.
 * Express retains the lease heartbeat and all post-commit Redis/SSE/provider
 * work. When the Go response is ambiguous, inspect the durable event row before
 * deciding whether the existing Express processor should run.
 */
let goOutboxPrimaryCheckedAt = 0;
let goOutboxPrimaryCached = false;

/**
 * Go is the preferred Outbox consumer when its background loop is enabled.
 * The existing Express consumer becomes an automatic fallback whenever the
 * protected status route is unavailable or reports disabled. Both consumers
 * still use the same PostgreSQL SKIP LOCKED claims and lease fields.
 */
async function isGoOutboxPrimaryActive(): Promise<boolean> {
  // This separate API-side switch prevents idle health probes from waking a
  // sleeping/optional Go service. Enable it only as part of the coordinated
  // rollout after the Go worker's own GO_WORKER_OUTBOX_ENABLED flag is set.
  if (process.env.GO_WORKER_OUTBOX_PRIMARY_ENABLED?.trim().toLowerCase() !== 'true') {
    goOutboxPrimaryCached = false;
    return false;
  }
  const baseUrl = getGoWorkerBaseUrl();
  const token = getGoWorkerToken();
  if (!baseUrl || !token) return false;
  const now = Date.now();
  if (now - goOutboxPrimaryCheckedAt < GO_STATUS_CACHE_MS) return goOutboxPrimaryCached;
  goOutboxPrimaryCheckedAt = now;
  try {
    const response = await fetch(`${baseUrl}/internal/outbox/worker-status`, {
      method: 'GET',
      redirect: 'error',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(2_000),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      goOutboxPrimaryCached = false;
      return false;
    }
    const payload: unknown = await response.json().catch(() => undefined);
    goOutboxPrimaryCached =
      typeof payload === 'object' &&
      payload !== null &&
      (payload as Record<string, unknown>).enabled === true;
    return goOutboxPrimaryCached;
  } catch {
    goOutboxPrimaryCached = false;
    return false;
  }
}

let goPushDispatchPrimaryCheckedAt = 0;
let goPushDispatchPrimaryCached = false;

/**
 * Pause the Express push-dispatch consumer only after Go confirms that its
 * dedicated worker goroutine passed schema/config readiness. A failed, stale,
 * or unreachable probe leaves Express as the automatic fallback. PostgreSQL
 * SKIP LOCKED and per-target leases remain the final concurrency guard during
 * a rolling handoff.
 */
async function isGoPushDispatchPrimaryActive(): Promise<boolean> {
  if (process.env.GO_WORKER_PUSH_DISPATCH_PRIMARY_ENABLED?.trim().toLowerCase() !== 'true') {
    goPushDispatchPrimaryCached = false;
    return false;
  }
  const baseUrl = getGoWorkerBaseUrl();
  const token = getGoWorkerToken();
  if (!baseUrl || !token) return false;
  const now = Date.now();
  if (now - goPushDispatchPrimaryCheckedAt < GO_STATUS_CACHE_MS) return goPushDispatchPrimaryCached;
  goPushDispatchPrimaryCheckedAt = now;
  try {
    const response = await fetch(`${baseUrl}/internal/push/dispatch/worker-status`, {
      method: 'GET',
      redirect: 'error',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(2_000),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      goPushDispatchPrimaryCached = false;
      return false;
    }
    const payload: unknown = await response.json().catch(() => undefined);
    goPushDispatchPrimaryCached =
      typeof payload === 'object' &&
      payload !== null &&
      (payload as Record<string, unknown>).enabled === true;
    return goPushDispatchPrimaryCached;
  } catch {
    goPushDispatchPrimaryCached = false;
    return false;
  }
}

async function tryExecuteOutboxEventInGo(
  event: OutboxEvent,
  workerId: string
): Promise<GoOutboxResult | null> {
  const baseUrl = getGoWorkerBaseUrl();
  const token = getGoWorkerToken();
  if (!baseUrl || !token) return null;

  try {
    const response = await fetch(`${baseUrl}/internal/outbox/execute-event`, {
      method: 'POST',
      redirect: 'error',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ eventId: event.id, workerId }),
      signal: AbortSignal.timeout(95_000),
    });

    if (response.ok) {
      const result: unknown = await response.json().catch(() => undefined);
      if (isGoOutboxResult(result, event)) return result;
      logger.warn(
        'Go outbox processor returned an invalid success payload; checking durable event state',
        {
          eventId: event.id,
          eventType: event.eventType,
        }
      );
    } else {
      logger.warn(
        'Go outbox processor failed; checking durable event state before Express fallback',
        {
          eventId: event.id,
          eventType: event.eventType,
          status: response.status,
        }
      );
    }
  } catch (error) {
    logger.warn(
      'Go outbox processor unavailable; checking durable event state before Express fallback',
      {
        eventId: event.id,
        eventType: event.eventType,
        errorType: error instanceof Error ? error.name : 'unknown',
      }
    );
  }

  const state = await prisma.outboxEvent.findUnique({
    where: { id: event.id },
    select: { processedAt: true, lockedBy: true },
  });
  if (!state) throw new Error(`Outbox event ${event.id} disappeared while processing`);
  if (state.processedAt) {
    // Notification replay is performed by the caller with keyset batches;
    // do not materialize a potentially very large event fan-out here.
    return {
      eventId: event.id,
      eventType: event.eventType,
      processed: true,
      created: [],
    };
  }
  if (state.lockedBy !== workerId) {
    throw new Error(`Outbox event ${event.id} lease is no longer owned by this worker`);
  }
  return null;
}

async function publishOutboxEventNotificationsByEvent(
  eventId: string,
  label: string,
  workerId: string
): Promise<void> {
  const state = await prisma.outboxEvent.findUnique({
    where: { id: eventId },
    select: {
      processedAt: true,
      notificationsPublishedAt: true,
      lockedBy: true,
      notificationFanoutCursor: true,
      notificationFanoutDeadLetterAt: true,
    },
  });
  if (!state || !state.processedAt) {
    throw new Error(`Outbox event ${eventId} is not committed for notification fan-out`);
  }
  if (state.notificationsPublishedAt !== null) return;
  if (state.notificationFanoutDeadLetterAt !== null) {
    throw new Error(`Outbox event ${eventId} notification fan-out is dead-lettered`);
  }
  if (state.lockedBy !== workerId) {
    throw new Error(`Outbox notification fan-out lease is not owned by ${workerId} (${eventId})`);
  }

  const BATCH_SIZE = 500;
  const prefix = `outbox:${eventId}:`;
  let cursor: string | undefined = state.notificationFanoutCursor ?? undefined;
  while (true) {
    const rows = await prisma.notification.findMany({
      where: {
        idempotencyKey: {
          startsWith: prefix,
          ...(cursor ? { gt: cursor } : {}),
        },
      },
      // idempotencyKey is unique and indexed; using it as the cursor avoids
      // repeatedly sorting all rows for the event by an unrelated primary key.
      orderBy: { idempotencyKey: 'asc' },
      take: BATCH_SIZE,
      select: {
        id: true,
        idempotencyKey: true,
        userId: true,
        type: true,
        title: true,
        body: true,
        data: true,
      },
    });
    if (rows.length === 0) break;
    await notificationDispatcher.publishCreatedStrict(rows, `${label} outbox:${eventId}`);
    cursor = rows[rows.length - 1].idempotencyKey ?? undefined;
    const checkpoint = await prisma.outboxEvent.updateMany({
      where: {
        id: eventId,
        processedAt: { not: null },
        notificationsPublishedAt: null,
        notificationFanoutDeadLetterAt: null,
        lockedBy: workerId,
      },
      data: { notificationFanoutCursor: cursor },
    });
    if (checkpoint.count !== 1) {
      throw new Error(
        `Outbox notification fan-out lease lost before cursor checkpoint (${eventId})`
      );
    }
    if (rows.length < BATCH_SIZE) break;
  }

  // Go and Express both leave notification-producing events unacknowledged
  // after their database transaction. The owner clears this marker only after
  // replaying durable rows through the shared notification lifecycle.
  const acknowledged = await prisma.outboxEvent.updateMany({
    where: {
      id: eventId,
      processedAt: { not: null },
      notificationsPublishedAt: null,
      notificationFanoutDeadLetterAt: null,
      lockedBy: workerId,
    },
    data: {
      notificationsPublishedAt: new Date(),
      lockedAt: null,
      lockedBy: null,
      notificationFanoutLastError: null,
      lastError: null,
    },
  });
  if (acknowledged.count !== 1) {
    const current = await prisma.outboxEvent.findUnique({
      where: { id: eventId },
      select: { notificationsPublishedAt: true, lockedBy: true },
    });
    if (current && current.notificationsPublishedAt !== null) return;
    throw new Error(`Outbox notification fan-out lease lost before acknowledgement (${eventId})`);
  }
}

const NOTIFICATION_FANOUT_LEASE_HEARTBEAT_INTERVAL_MS = LEASE_HEARTBEAT_INTERVAL_MS;

async function claimPendingOutboxNotificationFanout(
  workerId: string
): Promise<{ id: string; eventType: string; attempts: number } | null> {
  const rows = await prisma.$queryRaw<Array<{ id: string; eventType: string; attempts: number }>>`
    WITH candidate AS (
      SELECT "id"
      FROM "outbox_events"
      WHERE "processedAt" IS NOT NULL
        AND "notificationsPublishedAt" IS NULL
        AND "notificationFanoutDeadLetterAt" IS NULL
        AND "eventType" IN (${Prisma.join(NOTIFICATION_FANOUT_EVENT_TYPES)})
        AND "notificationFanoutAvailableAt" <= NOW()
        AND ("lockedAt" IS NULL OR "lockedAt" < NOW() - (${LEASE_SECONDS} * INTERVAL '1 second'))
      ORDER BY "processedAt" ASC, "createdAt" ASC
      LIMIT 1 FOR UPDATE SKIP LOCKED
    )
    UPDATE "outbox_events" AS event
    SET "lockedAt" = NOW(), "lockedBy" = ${workerId},
        "notificationFanoutAttempts" = event."notificationFanoutAttempts" + 1
    FROM candidate
    WHERE event."id" = candidate."id"
    RETURNING event."id", event."eventType", event."notificationFanoutAttempts" AS "attempts"
  `;
  return rows[0] ?? null;
}

function startNotificationFanoutLeaseHeartbeat(eventId: string, workerId: string): () => void {
  let heartbeatInFlight = false;
  const timer = setInterval(() => {
    if (heartbeatInFlight) return;
    heartbeatInFlight = true;
    void prisma.$queryRaw<Array<{ id: string }>>`
      UPDATE "outbox_events" SET "lockedAt" = NOW()
      WHERE "id" = ${eventId} AND "lockedBy" = ${workerId}
        AND "processedAt" IS NOT NULL AND "notificationsPublishedAt" IS NULL
        AND "notificationFanoutDeadLetterAt" IS NULL
      RETURNING "id"
    `
      .then(rows => {
        if (rows.length !== 1) {
          logger.warn('Outbox notification fan-out lease was lost during publication', {
            eventId,
            workerId,
          });
          clearInterval(timer);
        }
      })
      .catch(error => {
        logger.warn('Outbox notification fan-out heartbeat failed', { eventId, workerId, error });
      })
      .finally(() => {
        heartbeatInFlight = false;
      });
  }, NOTIFICATION_FANOUT_LEASE_HEARTBEAT_INTERVAL_MS);
  return () => clearInterval(timer);
}

async function scheduleOutboxNotificationFanoutRetry(
  eventId: string,
  workerId: string,
  attempts: number,
  error: unknown
): Promise<void> {
  const message = (error instanceof Error ? error.message : String(error)).slice(0, 1000);
  const deadLetter = attempts >= NOTIFICATION_FANOUT_MAX_ATTEMPTS;
  const delayMs = Math.min(
    NOTIFICATION_FANOUT_MAX_BACKOFF_MS,
    1_000 * 2 ** Math.min(Math.max(attempts - 1, 0), 12)
  );
  const updated = await prisma.$queryRaw<Array<{ id: string }>>`
    UPDATE "outbox_events"
    SET "lockedAt" = NULL, "lockedBy" = NULL,
        "notificationFanoutAttempts" = GREATEST("notificationFanoutAttempts", ${attempts}),
        "notificationFanoutAvailableAt" = CASE WHEN ${deadLetter}
          THEN "notificationFanoutAvailableAt"
          ELSE NOW() + (${delayMs} * INTERVAL '1 millisecond') END,
        "notificationFanoutDeadLetterAt" = CASE WHEN ${deadLetter} THEN NOW() ELSE NULL END,
        "notificationFanoutLastError" = ${message}
    WHERE "id" = ${eventId} AND "lockedBy" = ${workerId}
      AND "processedAt" IS NOT NULL AND "notificationsPublishedAt" IS NULL
      AND "notificationFanoutDeadLetterAt" IS NULL
    RETURNING "id"
  `;
  if (updated.length !== 1) {
    logger.warn(
      'Outbox notification fan-out retry could not be scheduled because the lease was lost',
      {
        eventId,
        workerId,
        attempts,
      }
    );
    return;
  }
  if (deadLetter) {
    logger.error('Outbox notification fan-out exhausted retries and was dead-lettered', {
      eventId,
      workerId,
      attempts,
      error: message,
    });
  }
}

/**
 * Recover post-commit notification publication in Express as well as Go.
 * This is required when the synchronous Go adapter or the Express publisher
 * commits notifications but the process/network fails before SSE/cache fan-out
 * is acknowledged. The row lease prevents Express and Go from publishing it
 * concurrently; either worker can recover after the lease expires.
 */
async function processPendingOutboxNotificationFanout(): Promise<number> {
  const workerId = `outbox-fanout-${process.pid}-${randomUUID()}`;
  const event = await claimPendingOutboxNotificationFanout(workerId);
  if (!event) return 0;

  const stopHeartbeat = startNotificationFanoutLeaseHeartbeat(event.id, workerId);
  try {
    await publishOutboxEventNotificationsByEvent(
      event.id,
      `Recovered ${event.eventType}`,
      workerId
    );
    logger.info('Recovered pending outbox notification fan-out', {
      eventId: event.id,
      eventType: event.eventType,
    });
  } catch (error) {
    try {
      await scheduleOutboxNotificationFanoutRetry(event.id, workerId, event.attempts, error);
    } catch (retryError) {
      logger.error('Failed to persist outbox notification fan-out retry', {
        eventId: event.id,
        eventType: event.eventType,
        error,
        retryError,
      });
    }
    logger.warn('Outbox notification fan-out failed; durable notifications remain queued', {
      eventId: event.id,
      eventType: event.eventType,
      error,
    });
  } finally {
    stopHeartbeat();
  }
  return 1;
}

async function processSavedSearchMatchEvent(
  event: OutboxEvent,
  workerId: string,
  allowGoExecution = true
): Promise<void> {
  const payload = parseSavedSearchMatchPayload(event.payload);
  const goResult = allowGoExecution ? await tryExecuteOutboxEventInGo(event, workerId) : null;
  if (goResult) {
    await publishOutboxEventNotificationsByEvent(event.id, 'Saved-search', workerId);
    return;
  }
  const processed = await prisma.$transaction(
    async tx => {
      if (!(await tryAcquireOutboxExecutionLock(tx, event.id))) return false;
      const userIds = Array.from(new Set(payload.matches.map(match => match.userId)));
      const allowed = new Set<string>();
      // Keep preference reads bounded even if a valid saved-search event carries
      // the maximum supported number of matches.
      for (let offset = 0; offset < userIds.length; offset += 500) {
        const users = await tx.user.findMany({
          where: { id: { in: userIds.slice(offset, offset + 500) } },
          select: { id: true, notificationPreferences: true },
        });
        for (const user of users) {
          if (preferenceAllowsSavedSearch(user.notificationPreferences)) allowed.add(user.id);
        }
      }

      const eligibleMatches = payload.matches.filter(match => allowed.has(match.userId));
      const title = 'إعلان جديد يطابق بحثك المحفوظ';
      for (let offset = 0; offset < eligibleMatches.length; offset += 500) {
        const batch = eligibleMatches.slice(offset, offset + 500);
        const inserted = batch.length
          ? await tx.notification.createManyAndReturn({
              data: batch.map(match => ({
                userId: match.userId,
                type: NotificationType.SAVED_SEARCH_MATCH,
                title,
                body: `\"${payload.adTitle}\" يطابق بحثك المحفوظ \"${match.label}\"`,
                data: {
                  adId: payload.adId,
                  savedSearchId: match.savedSearchId,
                } as Prisma.InputJsonValue,
                idempotencyKey: `outbox:${event.id}:saved-search:${match.savedSearchId}:recipient:${match.userId}`,
              })),
              skipDuplicates: true,
              select: { id: true, userId: true, type: true, title: true, body: true, data: true },
            })
          : [];
        if (inserted.length) {
          await tx.notificationPushDispatch.createMany({
            data: inserted.map(row => {
              const data = asPlainObject(row.data);
              const savedSearchId = data?.savedSearchId ? String(data.savedSearchId) : event.id;
              const pushPayload: PushPayload = {
                title: row.title,
                body: row.body,
                url: data?.adId ? `/ads/${String(data.adId)}` : '/',
                tag: `saved-search-${savedSearchId}`,
                type: row.type,
              };
              return {
                notificationId: row.id,
                userId: row.userId,
                payload: pushPayload as unknown as Prisma.InputJsonValue,
                idempotencyKey: `notification-push:${row.id}`,
              };
            }),
            skipDuplicates: true,
          });
        }
      }

      const searchIds = Array.from(new Set(payload.matches.map(match => match.savedSearchId)));
      for (let offset = 0; offset < searchIds.length; offset += 500) {
        await tx.savedSearch.updateMany({
          where: { id: { in: searchIds.slice(offset, offset + 500) } },
          data: { lastNotifiedAt: new Date() },
        });
      }
      const acknowledged = await tx.outboxEvent.updateMany({
        where: { id: event.id, lockedBy: workerId, processedAt: null },
        data: {
          processedAt: new Date(),
          notificationsPublishedAt: null,
          lockedAt: new Date(),
          lockedBy: workerId,
          lastError: null,
        },
      });
      if (acknowledged.count !== 1)
        throw new Error('Outbox lease lost before saved-search acknowledgement');
      return true;
    },
    { maxWait: 10_000, timeout: 120_000 }
  );

  if (processed) await publishOutboxEventNotificationsByEvent(event.id, 'Saved-search', workerId);
}

/**
 * Execute exactly one saved-search scan page in Go. A non-final page deliberately
 * releases the lease and remains pending; returning "continued" prevents the
 * current Express callback from racing the next Go/Express claim with a local
 * Node scan. If Go is unavailable or still owns the untouched lease, the
 * established Node fallback remains eligible.
 */
async function tryExecuteSavedSearchScanPageInGo(
  event: OutboxEvent,
  workerId: string
): Promise<'completed' | 'continued' | null> {
  const baseUrl = getGoWorkerBaseUrl();
  const token = getGoWorkerToken();
  if (!baseUrl || !token) return null;

  let acceptedPage = false;
  try {
    const response = await fetch(`${baseUrl}/internal/outbox/execute-event`, {
      method: 'POST',
      redirect: 'error',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ eventId: event.id, workerId }),
      signal: AbortSignal.timeout(95_000),
    });
    if (response.ok) {
      const result: unknown = await response.json().catch(() => undefined);
      if (
        result &&
        typeof result === 'object' &&
        !Array.isArray(result) &&
        (result as Record<string, unknown>).eventId === event.id &&
        (result as Record<string, unknown>).eventType === event.eventType &&
        typeof (result as Record<string, unknown>).processed === 'boolean'
      ) {
        const processed = (result as Record<string, unknown>).processed === true;
        if (processed) return 'completed';
        acceptedPage = true;
      }
    }
  } catch (error) {
    logger.warn('Go saved-search scan page unavailable; checking lease before Node fallback', {
      eventId: event.id,
      errorType: error instanceof Error ? error.name : 'unknown',
    });
  }

  const state = await prisma.outboxEvent.findUnique({
    where: { id: event.id },
    select: { processedAt: true, lockedBy: true },
  });
  if (!state) throw new Error(`Saved-search scan event ${event.id} disappeared`);
  if (state.processedAt && state.lockedBy === workerId) return 'completed';
  if (!state.processedAt && state.lockedBy === null && acceptedPage) return 'continued';
  if (!state.processedAt && state.lockedBy === workerId) return null;
  throw new Error(`Saved-search scan event ${event.id} lease changed during Go execution`);
}

/**
 * Durable keyset scan for saved searches. Each 500-row page advances the
 * outbox payload cursor in the same DB transaction as its notifications and
 * push-dispatch records. A crash resumes from the last committed cursor.
 */
async function processSavedSearchMatchScanEvent(
  event: OutboxEvent,
  workerId: string,
  allowGoExecution = true
): Promise<void> {
  const goPage = allowGoExecution ? await tryExecuteSavedSearchScanPageInGo(event, workerId) : null;
  if (goPage === 'continued') return; // Go committed one page and released the lease; a later worker pass resumes it.
  if (goPage === 'completed') {
    await publishOutboxEventNotificationsByEvent(event.id, 'Saved-search scan', workerId);
    return;
  }

  while (true) {
    const result = await prisma.$transaction(
      async tx => {
        const current = await tx.outboxEvent.findFirst({
          where: { id: event.id, lockedBy: workerId, processedAt: null },
          select: { payload: true },
        });
        if (!current) return { owned: false, complete: true };

        const payload = parseSavedSearchMatchScanPayload(current.payload);
        const snapshotAt = new Date(payload.snapshotAt);
        const searches = await tx.savedSearch.findMany({
          where: {
            createdAt: { lte: snapshotAt },
            ...(payload.cursor ? { id: { gt: payload.cursor } } : {}),
          },
          orderBy: { id: 'asc' },
          take: 500,
          select: { id: true, userId: true, label: true, filters: true },
        });
        const matching = searches.filter(
          search =>
            search.userId !== payload.ownerUserId &&
            savedSearchMatchesEntity(search.filters, payload)
        );

        if (matching.length > 0) {
          const userIds = Array.from(new Set(matching.map(search => search.userId)));
          const users = await tx.user.findMany({
            where: { id: { in: userIds } },
            select: { id: true, notificationPreferences: true },
          });
          const allowed = new Set(
            users
              .filter(user => preferenceAllowsSavedSearch(user.notificationPreferences))
              .map(user => user.id)
          );
          const eligible = matching.filter(search => allowed.has(search.userId));
          const inserted = eligible.length
            ? await tx.notification.createManyAndReturn({
                data: eligible.map(search => ({
                  userId: search.userId,
                  type: NotificationType.SAVED_SEARCH_MATCH,
                  title:
                    payload.entityType === 'PRODUCT'
                      ? 'منتج جديد يطابق بحثك المحفوظ'
                      : payload.entityType === 'SERVICE_LISTING'
                        ? 'خدمة جديدة تطابق بحثك المحفوظ'
                        : 'إعلان جديد يطابق بحثك المحفوظ',
                  body: `"${payload.entityTitle}" يطابق بحثك المحفوظ "${search.label}"`,
                  data: {
                    ...(payload.entityType === 'PRODUCT'
                      ? { productId: payload.entityId }
                      : payload.entityType === 'SERVICE_LISTING'
                        ? { listingId: payload.entityId }
                        : { adId: payload.entityId }),
                    savedSearchId: search.id,
                  } as Prisma.InputJsonValue,
                  idempotencyKey: `outbox:${event.id}:saved-search:${search.id}:recipient:${search.userId}`,
                })),
                skipDuplicates: true,
                select: { id: true, userId: true, type: true, title: true, body: true, data: true },
              })
            : [];

          if (inserted.length > 0) {
            await tx.notificationPushDispatch.createMany({
              data: inserted.map(row => {
                const data = asPlainObject(row.data);
                const savedSearchId = data?.savedSearchId ? String(data.savedSearchId) : event.id;
                const entityPath = data?.productId
                  ? `/products/${String(data.productId)}`
                  : data?.listingId
                    ? `/services/${String(data.listingId)}`
                    : data?.adId
                      ? `/ads/${String(data.adId)}`
                      : '/';
                const pushPayload: PushPayload = {
                  title: row.title,
                  body: row.body,
                  url: entityPath,
                  tag: `saved-search-${savedSearchId}`,
                  type: row.type,
                };
                return {
                  notificationId: row.id,
                  userId: row.userId,
                  payload: pushPayload as unknown as Prisma.InputJsonValue,
                  idempotencyKey: `notification-push:${row.id}`,
                };
              }),
              skipDuplicates: true,
            });
          }

          // Preserve the established behavior: a matching search is marked as
          // considered even when the recipient has opted out of this notification.
          await tx.savedSearch.updateMany({
            where: { id: { in: matching.map(search => search.id) } },
            data: { lastNotifiedAt: new Date() },
          });
        }

        const complete = searches.length < 500;
        const nextPayload: SavedSearchMatchScanPayload = {
          ...payload,
          cursor: searches.length ? searches[searches.length - 1]!.id : payload.cursor,
        };
        const update = await tx.outboxEvent.updateMany({
          where: { id: event.id, lockedBy: workerId, processedAt: null },
          data: complete
            ? {
                payload: nextPayload as unknown as Prisma.InputJsonValue,
                processedAt: new Date(),
                notificationsPublishedAt: null,
                lockedAt: new Date(),
                lockedBy: workerId,
                lastError: null,
              }
            : { payload: nextPayload as unknown as Prisma.InputJsonValue },
        });
        if (update.count !== 1)
          throw new Error('Saved-search scan outbox lease was lost before checkpoint');
        return { owned: true, complete };
      },
      { maxWait: 10_000, timeout: 30_000 }
    );

    if (!result.owned) return;
    if (result.complete) {
      await publishOutboxEventNotificationsByEvent(event.id, 'Saved-search scan', workerId);
      return;
    }
  }
}

async function processMarketplaceOrderNotificationEvent(
  event: OutboxEvent,
  workerId: string
): Promise<void> {
  const payload = parseMarketplaceOrderNotificationPayload(event.payload);
  const statusCopy: Record<string, { title: string; label: string }> = {
    CONFIRMED: { title: 'تم تأكيد طلبك', label: 'تم تأكيد الطلب' },
    PROCESSING: { title: 'بدأ تجهيز الطلب', label: 'بدأ تجهيز الطلب' },
    SHIPPED: { title: 'تم شحن الطلب', label: 'تم شحن الطلب' },
    DELIVERED: { title: 'تم تسليم الطلب', label: 'تم تسليم الطلب' },
    CANCELLED: { title: 'تم إلغاء الطلب', label: 'تم إلغاء الطلب' },
  };

  const recipients =
    payload.event === 'CREATED'
      ? [
          {
            userId: payload.sellerId,
            type: NotificationType.MARKETPLACE_ORDER_NEW,
            title: 'طلب شراء جديد',
            body: `استلم متجرك طلب شراء جديد بقيمة ${payload.total} ${payload.currency}`,
            event: 'NEW',
          },
          {
            userId: payload.buyerId,
            type: NotificationType.MARKETPLACE_ORDER_UPDATE,
            title: 'تم استلام طلبك',
            body: `استلم متجر "${payload.storeName}" طلبك، ويمكنك متابعة حالته من التفاصيل`,
            event: 'CREATED',
          },
        ]
      : (() => {
          const buyerIsRecipient = payload.actorId !== payload.buyerId;
          const recipientId = buyerIsRecipient ? payload.buyerId : payload.sellerId;
          const copy = statusCopy[payload.status] ?? {
            title: 'تحديث طلب الشراء',
            label: 'تم تحديث حالة الطلب',
          };
          const body = buyerIsRecipient
            ? `${copy.label} لدى متجر "${payload.storeName}". افتح تفاصيل الطلب لمتابعته.`
            : `${copy.label} رقم ${payload.orderId}. افتح تفاصيل الطلب لمراجعته.`;
          return [
            {
              userId: recipientId,
              type: NotificationType.MARKETPLACE_ORDER_UPDATE,
              title: copy.title,
              body,
              event: payload.status,
            },
          ];
        })();

  const processed = await prisma.$transaction(async tx => {
    if (!(await tryAcquireOutboxExecutionLock(tx, event.id))) return false;
    const recipientIds = Array.from(new Set(recipients.map(item => item.userId)));
    const users = recipientIds.length
      ? await tx.user.findMany({
          where: { id: { in: recipientIds } },
          select: { id: true, notificationPreferences: true },
        })
      : [];
    const allowedIds = new Set(
      users
        .filter(user => preferenceAllowsStoreUpdates(user.notificationPreferences))
        .map(user => user.id)
    );
    const eligible = recipients.filter(item => allowedIds.has(item.userId));
    const notifications = eligible.length
      ? await tx.notification.createManyAndReturn({
          data: eligible.map(item => ({
            userId: item.userId,
            type: item.type,
            title: item.title,
            body: item.body,
            data: {
              orderId: payload.orderId,
              status: payload.status,
              event: item.event,
            } as Prisma.InputJsonValue,
            idempotencyKey: `outbox:${event.id}:recipient:${item.userId}`,
          })),
          skipDuplicates: true,
          select: { id: true, userId: true, type: true, title: true, body: true, data: true },
        })
      : [];

    if (notifications.length) {
      await tx.notificationPushDispatch.createMany({
        data: notifications.map(row => ({
          notificationId: row.id,
          userId: row.userId,
          payload: {
            title: row.title,
            body: row.body,
            url: `/orders/${payload.orderId}`,
            tag: `marketplace-order-${payload.orderId}-${payload.status.toLowerCase()}`,
            type: row.type,
          } as unknown as Prisma.InputJsonValue,
          idempotencyKey: `notification-push:${row.id}`,
        })),
        skipDuplicates: true,
      });
    }
    const acknowledged = await tx.outboxEvent.updateMany({
      where: { id: event.id, lockedBy: workerId, processedAt: null },
      data: {
        processedAt: new Date(),
        notificationsPublishedAt: null,
        lockedAt: new Date(),
        lockedBy: workerId,
        lastError: null,
      },
    });
    if (acknowledged.count !== 1)
      throw new Error('Outbox lease lost before marketplace-order notification acknowledgement');
    return true;
  });

  if (processed) {
    await publishOutboxEventNotificationsByEvent(event.id, 'Marketplace-order', workerId);
  }
}

/**
 * Keep the active event lease alive during slow database/network work. The
 * conditional update is also a cheap ownership check; acknowledgement still
 * verifies lockedBy inside the event's transaction, so a lost lease cannot
 * commit transactional side effects.
 */
async function withLeaseHeartbeat<T>(
  event: OutboxEvent,
  workerId: string,
  work: () => Promise<T>
): Promise<T> {
  let heartbeatInFlight = false;
  const timer = setInterval(() => {
    if (heartbeatInFlight) return;
    heartbeatInFlight = true;
    // PostgreSQL clock: lease expiry in claimBatch uses NOW(), so renewal must too.
    void prisma.$queryRaw<Array<{ id: string }>>`
      UPDATE "outbox_events" SET "lockedAt" = NOW()
      WHERE "id" = ${event.id} AND "lockedBy" = ${workerId}
        AND ("processedAt" IS NULL OR ("processedAt" IS NOT NULL AND "notificationsPublishedAt" IS NULL))
      RETURNING "id"
    `
      .then(async rows => {
        if (rows.length !== 1) {
          // Processing is complete only after post-commit notification fan-out
          // is acknowledged. A committed event with a null marker still belongs
          // to this worker and must keep its lease alive through publication.
          const state = await prisma.outboxEvent.findUnique({
            where: { id: event.id },
            select: { processedAt: true, notificationsPublishedAt: true, lockedBy: true },
          });
          if (state?.processedAt && state.notificationsPublishedAt !== null) {
            clearInterval(timer);
            return;
          }
          if (state?.lockedBy !== workerId) {
            logger.warn('Outbox lease heartbeat found that event ownership was lost', {
              eventId: event.id,
              eventType: event.eventType,
              workerId,
            });
            clearInterval(timer);
          }
        }
      })
      .catch(error => {
        // Do not falsely extend a lease when the database did not confirm it.
        // Event acknowledgement remains ownership-checked and will fail safely.
        logger.warn('Outbox lease heartbeat failed', {
          eventId: event.id,
          eventType: event.eventType,
          error,
        });
      })
      .finally(() => {
        heartbeatInFlight = false;
      });
  }, LEASE_HEARTBEAT_INTERVAL_MS);
  try {
    return await work();
  } finally {
    clearInterval(timer);
  }
}

async function claimBatch(workerId: string, expressOnly = false): Promise<OutboxEvent[]> {
  // One atomic statement across workers. When Go is primary, Express still
  // claims event types outside Go's explicit allowlist so new event families
  // cannot remain stranded until a Go deployment catches up.
  return prisma.$queryRaw<OutboxEvent[]>`
    WITH candidates AS (
      SELECT "id"
      FROM "outbox_events"
      WHERE "processedAt" IS NULL
        AND "deadLetterAt" IS NULL
        AND "availableAt" <= NOW()
        AND ("lockedAt" IS NULL OR "lockedAt" < NOW() - (${LEASE_SECONDS} * INTERVAL '1 second'))
        AND (
          ${expressOnly} = false
          OR "eventType" NOT IN (
            'USER_ACTIVITY_RECORD',
            'FOLLOWED_ACTIVITY_NOTIFICATION',
            'SAVED_SEARCH_MATCH_NOTIFICATION',
            'SAVED_SEARCH_MATCH_SCAN',
            'CACHE_GENERATION_BUMP'
          )
        )
      ORDER BY "createdAt" ASC
      LIMIT ${BATCH_SIZE}
      FOR UPDATE SKIP LOCKED
    )
    UPDATE "outbox_events" AS event
    SET "lockedAt" = NOW(), "lockedBy" = ${workerId}, "attempts" = event."attempts" + 1
    FROM candidates
    WHERE event."id" = candidates."id"
    RETURNING event.*
  `;
}

async function processActivityEvent(
  event: OutboxEvent,
  workerId: string,
  allowGoExecution = true
): Promise<void> {
  const payload = parseActivityPayload(event.payload);
  const goResult = allowGoExecution ? await tryExecuteOutboxEventInGo(event, workerId) : null;
  if (goResult) return;
  await prisma.$transaction(async tx => {
    if (!(await tryAcquireOutboxExecutionLock(tx, event.id))) return;
    await tx.userActivity.createMany({
      data: [
        {
          userId: payload.userId,
          type: payload.type,
          title: payload.title,
          description: payload.description ?? null,
          entityType: payload.entityType ?? null,
          entityId: payload.entityId ?? null,
          ...(payload.metadata !== undefined
            ? { metadata: payload.metadata as Prisma.InputJsonValue }
            : {}),
          idempotencyKey: `outbox:${event.idempotencyKey}`,
        },
      ],
      skipDuplicates: true,
    });
    const acknowledged = await tx.outboxEvent.updateMany({
      where: { id: event.id, lockedBy: workerId, processedAt: null },
      data: { processedAt: new Date(), lockedAt: null, lockedBy: null, lastError: null },
    });
    if (acknowledged.count !== 1) throw new Error('Outbox lease lost before acknowledgement');
  });
}

function preferenceAllowsFollowUpdates(value: unknown): boolean {
  return readNotificationPreference(value, 'followUpdates');
}

async function processFollowedActivityEvent(
  event: OutboxEvent,
  workerId: string,
  allowGoExecution = true
): Promise<void> {
  const payload = parseFollowedActivityPayload(event.payload);
  const goResult = allowGoExecution ? await tryExecuteOutboxEventInGo(event, workerId) : null;
  if (goResult) {
    await publishOutboxEventNotificationsByEvent(event.id, 'Followed-activity', workerId);
    return;
  }
  const processed = await prisma.$transaction(
    async tx => {
      if (!(await tryAcquireOutboxExecutionLock(tx, event.id))) return false;
      const targetPredicate = Prisma.join(
        payload.targets.map(
          target =>
            Prisma.sql`("targetType" = ${target.targetType} AND "targetId" = ${target.targetId})`
        ),
        ' OR '
      );
      let cursor: string | undefined;
      while (true) {
        const followers = await tx.$queryRaw<Array<{ followerId: string }>>`
        SELECT DISTINCT "followerId"
        FROM "follows"
        WHERE (${targetPredicate})
          AND (${cursor ? Prisma.sql`"followerId" > ${cursor}` : Prisma.sql`TRUE`})
        ORDER BY "followerId" ASC
        LIMIT 500
      `;
        if (followers.length === 0) break;
        cursor = followers[followers.length - 1].followerId;
        const candidateIds = followers.map(row => row.followerId);
        const users = await tx.user.findMany({
          where: { id: { in: candidateIds } },
          select: { id: true, notificationPreferences: true },
        });
        const allowedIds = users
          .filter(user => preferenceAllowsFollowUpdates(user.notificationPreferences))
          .map(user => user.id);

        // Each insert and push-dispatch write is capped at 500 rows. The whole
        // event and acknowledgement still share one transaction for retry safety.
        const inserted = allowedIds.length
          ? await tx.notification.createManyAndReturn({
              data: allowedIds.map(userId => ({
                userId,
                type: payload.type,
                title: payload.title,
                body: payload.body,
                data: payload.data as Prisma.InputJsonValue,
                idempotencyKey: `outbox:${event.id}:recipient:${userId}`,
              })),
              skipDuplicates: true,
              select: { id: true, userId: true, type: true, title: true, body: true, data: true },
            })
          : [];
        if (inserted.length) {
          await tx.notificationPushDispatch.createMany({
            data: inserted.map(row => ({
              notificationId: row.id,
              userId: row.userId,
              payload: {
                title: row.title,
                body: row.body,
                url: '/?feed=following',
                tag: `followed-activity-${event.aggregateId}`,
                type: row.type,
              } as unknown as Prisma.InputJsonValue,
              idempotencyKey: `notification-push:${row.id}`,
            })),
            skipDuplicates: true,
          });
        }
        if (followers.length < 500) break;
      }
      const acknowledged = await tx.outboxEvent.updateMany({
        where: { id: event.id, lockedBy: workerId, processedAt: null },
        data: {
          processedAt: new Date(),
          notificationsPublishedAt: null,
          lockedAt: new Date(),
          lockedBy: workerId,
          lastError: null,
        },
      });
      if (acknowledged.count !== 1)
        throw new Error('Outbox lease lost before notification acknowledgement');
      return true;
    },
    { maxWait: 10_000, timeout: 120_000 }
  );

  if (processed)
    await publishOutboxEventNotificationsByEvent(event.id, 'Followed-activity', workerId);
}

interface NotificationPushDispatchRow {
  id: string;
  userId: string;
  payload: unknown;
  attempts: number;
  targetsSeededAt: Date | null;
}

function parsePushDispatchPayload(value: unknown): PushPayload {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Notification push dispatch payload must be an object');
  }
  const payload = value as Record<string, unknown>;
  if (
    typeof payload.title !== 'string' ||
    !payload.title ||
    typeof payload.body !== 'string' ||
    payload.body.length > 500
  ) {
    throw new Error('Notification push dispatch payload is missing title/body');
  }
  for (const key of ['url', 'tag', 'image', 'type'] as const) {
    if (payload[key] !== undefined && payload[key] !== null && typeof payload[key] !== 'string') {
      throw new Error(`Notification push dispatch payload field ${key} must be a string`);
    }
  }
  if (payload.urgent !== undefined && typeof payload.urgent !== 'boolean') {
    throw new Error('Notification push dispatch payload field urgent must be boolean');
  }
  return payload as unknown as PushPayload;
}

async function claimPushDispatch(workerId: string): Promise<NotificationPushDispatchRow | null> {
  const rows = await prisma.$queryRaw<NotificationPushDispatchRow[]>`
    WITH candidate AS (
      SELECT "id" FROM "notification_push_dispatches"
      WHERE "processedAt" IS NULL AND "deadLetterAt" IS NULL
        AND "availableAt" <= NOW()
        AND ("lockedAt" IS NULL OR "lockedAt" < NOW() - (${LEASE_SECONDS} * INTERVAL '1 second'))
      ORDER BY "createdAt" ASC
      LIMIT 1 FOR UPDATE SKIP LOCKED
    )
    UPDATE "notification_push_dispatches" AS dispatch
    SET "lockedAt" = NOW(), "lockedBy" = ${workerId}, "attempts" = dispatch."attempts" + 1
    FROM candidate WHERE dispatch."id" = candidate."id"
    RETURNING dispatch."id", dispatch."userId", dispatch."payload", dispatch."attempts", dispatch."targetsSeededAt"
  `;
  return rows[0] ?? null;
}

/** Renew the dispatch lease independently from its per-device target leases.
 * A target lease prevents two workers from sending to the same device at once;
 * this lease prevents another worker from reclaiming the dispatch while the
 * current worker is still resolving provider outcomes and persisting the summary.
 */
function startPushDispatchLeaseHeartbeat(dispatchId: string, workerId: string): () => void {
  let heartbeatInFlight = false;
  let stopped = false;
  const timer = setInterval(() => {
    if (heartbeatInFlight || stopped) return;
    heartbeatInFlight = true;
    // Use PostgreSQL's clock, not the worker host clock: lease expiry is evaluated
    // with NOW() in claimPushDispatch, so app/database clock skew must not shorten
    // or artificially extend this lease.
    void prisma.$queryRaw<Array<{ id: string }>>`
      UPDATE "notification_push_dispatches"
      SET "lockedAt" = NOW()
      WHERE "id" = ${dispatchId} AND "lockedBy" = ${workerId}
        AND "processedAt" IS NULL AND "deadLetterAt" IS NULL
      RETURNING "id"
    `
      .then(rows => {
        if (rows.length !== 1) {
          logger.warn('Push dispatch lease heartbeat found that dispatch ownership was lost', {
            dispatchId,
            workerId,
          });
          stopped = true;
          clearInterval(timer);
        }
      })
      .catch(error => {
        // A failed heartbeat does not extend the lease. The final acknowledgement
        // remains conditional on lockedBy, and a later worker may recover after expiry.
        logger.warn('Push dispatch lease heartbeat failed', { dispatchId, workerId, error });
      })
      .finally(() => {
        heartbeatInFlight = false;
      });
  }, LEASE_HEARTBEAT_INTERVAL_MS);
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}

const PUSH_TARGET_MAX_ATTEMPTS = 12;
const PUSH_TARGET_BATCH_SIZE = 50;

async function seedPushDeliveryTargets(
  dispatch: NotificationPushDispatchRow,
  workerId: string
): Promise<void> {
  if (dispatch.targetsSeededAt) return;
  // Snapshot the registered device row IDs once. Secrets (endpoint/token) never
  // enter this ledger; each attempt resolves the current row by id + userId.
  const [subscriptions, tokens] = await Promise.all([
    pushSubscriptionsRepository.findManyByUserId(dispatch.userId),
    fcmDeviceTokensRepository.findManyByUserId(dispatch.userId),
  ]);
  await prisma.notificationPushDeliveryTarget.createMany({
    data: [
      ...subscriptions.map(row => ({
        dispatchId: dispatch.id,
        channel: 'WEB_PUSH',
        targetId: row.id,
      })),
      ...tokens.map(row => ({ dispatchId: dispatch.id, channel: 'FCM', targetId: row.id })),
    ],
    skipDuplicates: true,
  });
  const seeded = await prisma.notificationPushDispatch.updateMany({
    where: { id: dispatch.id, lockedBy: workerId, processedAt: null, deadLetterAt: null },
    data: { targetsSeededAt: new Date() },
  });
  if (seeded.count !== 1)
    throw new Error('Push dispatch lease lost while seeding delivery targets');
}

interface ClaimedPushDeliveryTarget {
  id: string;
  dispatchId: string;
  channel: string;
  targetId: string;
  status: string;
  attempts: number;
  availableAt: Date;
}

async function claimPushDeliveryTargets(
  dispatchId: string,
  workerId: string
): Promise<ClaimedPushDeliveryTarget[]> {
  return prisma.$queryRaw<ClaimedPushDeliveryTarget[]>`
    WITH candidates AS (
      SELECT "id" FROM "notification_push_delivery_targets"
      WHERE "dispatchId" = ${dispatchId} AND "status" = 'PENDING'
        AND "availableAt" <= NOW()
        AND "attempts" < ${PUSH_TARGET_MAX_ATTEMPTS}
        AND ("lockedAt" IS NULL OR "lockedAt" < NOW() - (${LEASE_SECONDS} * INTERVAL '1 second'))
      ORDER BY "createdAt" ASC
      LIMIT ${PUSH_TARGET_BATCH_SIZE}
      FOR UPDATE SKIP LOCKED
    )
    UPDATE "notification_push_delivery_targets" AS target
    SET "lockedAt" = NOW(), "lockedBy" = ${workerId}, "attempts" = target."attempts" + 1
    FROM candidates
    WHERE target."id" = candidates."id"
    RETURNING target."id", target."dispatchId", target."channel", target."targetId",
      target."status", target."attempts", target."availableAt"
  `;
}

async function withPushTargetLeaseHeartbeat<T>(
  dispatchId: string,
  workerId: string,
  work: () => Promise<T>
): Promise<T> {
  let heartbeatInFlight = false;
  const timer = setInterval(() => {
    if (heartbeatInFlight) return;
    heartbeatInFlight = true;
    // Keep lease renewal on the same database clock used by target-claim expiry.
    void prisma.$queryRaw<Array<{ id: string }>>`
      UPDATE "notification_push_delivery_targets" AS target
      SET "lockedAt" = NOW()
      WHERE target."dispatchId" = ${dispatchId} AND target."status" = 'PENDING'
        AND target."lockedBy" = ${workerId}
        AND EXISTS (
          SELECT 1 FROM "notification_push_dispatches" AS dispatch
          WHERE dispatch."id" = target."dispatchId" AND dispatch."lockedBy" = ${workerId}
            AND dispatch."processedAt" IS NULL AND dispatch."deadLetterAt" IS NULL
            AND dispatch."lockedAt" >= NOW() - (${LEASE_SECONDS} * INTERVAL '1 second')
        )
      RETURNING target."id"
    `
      .then(rows => {
        if (rows.length === 0) {
          logger.warn(
            'Push target lease heartbeat stopped because target or parent dispatch ownership was lost',
            { dispatchId, workerId }
          );
          clearInterval(timer);
        }
      })
      .catch(error =>
        logger.warn('Push target lease heartbeat failed', { dispatchId, workerId, error })
      )
      .finally(() => {
        heartbeatInFlight = false;
      });
  }, LEASE_HEARTBEAT_INTERVAL_MS);
  try {
    return await work();
  } finally {
    clearInterval(timer);
  }
}

async function processPushDispatchBatch(): Promise<number> {
  let processed = 0;
  for (let i = 0; i < PUSH_DISPATCH_MAX_PER_POLL; i += 1) {
    const workerId = `push-dispatch-${process.pid}-${randomUUID()}`;
    const dispatch = await claimPushDispatch(workerId);
    if (!dispatch) break;
    const stopDispatchHeartbeat = startPushDispatchLeaseHeartbeat(dispatch.id, workerId);
    try {
      const payload = parsePushDispatchPayload(dispatch.payload);
      const quiet = await pushService.quietHoursDecision(dispatch.userId, payload.urgent);
      if (quiet.blocked && !payload.bypassQuietHours) {
        const quietDelayMs = Math.max(1_000, quiet.resumeInMs ?? 60_000);
        const deferred = await prisma.$queryRaw<Array<{ id: string }>>`
          UPDATE "notification_push_dispatches"
          SET "availableAt" = NOW() + (${quietDelayMs} * INTERVAL '1 millisecond'),
              "attempts" = GREATEST("attempts" - 1, 0), "lockedAt" = NULL, "lockedBy" = NULL
          WHERE "id" = ${dispatch.id} AND "lockedBy" = ${workerId}
            AND "processedAt" IS NULL AND "deadLetterAt" IS NULL
          RETURNING "id"
        `;
        if (deferred.length !== 1)
          logger.warn('Quiet-hours push deferral lost its lease', {
            dispatchId: dispatch.id,
            workerId,
          });
        continue;
      }

      await seedPushDeliveryTargets(dispatch, workerId);
      // Claim each target atomically. Dispatch leases alone are insufficient: if a
      // slow provider call outlives a dispatch lease, a second worker can reclaim
      // the dispatch. Target leases + SKIP LOCKED prevent both workers from sending
      // the same pending target concurrently.
      // Lease expiry must use the same PostgreSQL clock as target claiming. Using
      // Date.now() here could terminalize an active target early (or leave an
      // abandoned target pending) when a worker host clock is skewed.
      await prisma.$executeRaw`
        UPDATE "notification_push_delivery_targets"
        SET "status" = 'FAILED', "processedAt" = NOW(),
            "lastError" = 'Target retry limit reached after abandoned attempts',
            "lockedAt" = NULL, "lockedBy" = NULL
        WHERE "dispatchId" = ${dispatch.id} AND "status" = 'PENDING'
          AND "attempts" >= ${PUSH_TARGET_MAX_ATTEMPTS}
          AND ("lockedAt" IS NULL OR "lockedAt" < NOW() - (${LEASE_SECONDS} * INTERVAL '1 second'))
      `;
      const targets = await claimPushDeliveryTargets(dispatch.id, workerId);
      const outcomes = await withPushTargetLeaseHeartbeat(dispatch.id, workerId, () =>
        Promise.all(
          targets.map(async target => {
            try {
              if (target.channel === 'WEB_PUSH') {
                if (!env.webPush.isConfigured) return { target, outcome: 'unconfigured' as const };
                const outcome = await pushService.sendToSubscriptionForOutbox(
                  target.targetId,
                  dispatch.userId,
                  payload
                );
                return { target, outcome };
              }
              if (target.channel === 'FCM') {
                if (isGoWorkerFcmPushEnabled()) {
                  const outcome = await sendFcmTargetViaGo({
                    userId: dispatch.userId,
                    targetId: target.targetId,
                    payload,
                  });
                  return { target, outcome };
                }
                if (!env.fcm.isConfigured) return { target, outcome: 'unconfigured' as const };
                const token = await fcmDeviceTokensRepository.findByIdForUser(
                  target.targetId,
                  dispatch.userId
                );
                if (!token) return { target, outcome: 'missing' as const };
                const outcome = await fcmPushService.sendToToken(token, payload);
                return { target, outcome };
              }
              return { target, outcome: 'failed' as const };
            } catch (error) {
              logger.warn('Individual push target delivery threw', {
                dispatchId: dispatch.id,
                channel: target.channel,
                targetId: target.targetId,
                error,
              });
              return { target, outcome: 'transient' as const };
            }
          })
        )
      );

      for (const { target, outcome } of outcomes) {
        const attemptedCount = target.attempts;
        if (outcome === 'sent' || outcome === 'gone' || outcome === 'missing') {
          const persisted = await prisma.$queryRaw<Array<{ id: string }>>`
            UPDATE "notification_push_delivery_targets"
            SET "status" = ${outcome === 'sent' ? 'SENT' : 'GONE'}, "processedAt" = NOW(),
                "lastError" = NULL, "lockedAt" = NULL, "lockedBy" = NULL
            WHERE "id" = ${target.id} AND "dispatchId" = ${dispatch.id}
              AND "status" = 'PENDING' AND "lockedBy" = ${workerId}
            RETURNING "id"
          `;
          if (persisted.length !== 1)
            logger.warn(
              'Push target outcome was not persisted because target lease ownership was lost',
              {
                dispatchId: dispatch.id,
                targetId: target.id,
                channel: target.channel,
                workerId,
                outcome,
              }
            );
        } else if (outcome === 'transient' && attemptedCount < PUSH_TARGET_MAX_ATTEMPTS) {
          const retryDelayMs = Math.min(1_000 * 2 ** Math.min(attemptedCount, 12), MAX_BACKOFF_MS);
          const persisted = await prisma.$queryRaw<Array<{ id: string }>>`
            UPDATE "notification_push_delivery_targets"
            SET "availableAt" = NOW() + (${retryDelayMs} * INTERVAL '1 millisecond'),
                "lastError" = 'Transient provider failure', "lockedAt" = NULL, "lockedBy" = NULL
            WHERE "id" = ${target.id} AND "dispatchId" = ${dispatch.id}
              AND "status" = 'PENDING' AND "lockedBy" = ${workerId}
            RETURNING "id"
          `;
          if (persisted.length !== 1)
            logger.warn(
              'Push target retry was not persisted because target lease ownership was lost',
              {
                dispatchId: dispatch.id,
                targetId: target.id,
                channel: target.channel,
                workerId,
              }
            );
        } else {
          const message =
            outcome === 'unconfigured'
              ? `Provider not configured: ${target.channel}`
              : outcome === 'failed'
                ? 'Permanent provider failure'
                : 'Transient retry limit reached';
          const persisted = await prisma.$queryRaw<Array<{ id: string }>>`
            UPDATE "notification_push_delivery_targets"
            SET "status" = 'FAILED', "processedAt" = NOW(), "lastError" = ${message.slice(0, 1000)},
                "lockedAt" = NULL, "lockedBy" = NULL
            WHERE "id" = ${target.id} AND "dispatchId" = ${dispatch.id}
              AND "status" = 'PENDING' AND "lockedBy" = ${workerId}
            RETURNING "id"
          `;
          if (persisted.length !== 1)
            logger.warn(
              'Push target failure was not persisted because target lease ownership was lost',
              {
                dispatchId: dispatch.id,
                targetId: target.id,
                channel: target.channel,
                workerId,
              }
            );
        }
      }

      const [pendingCount, failedCount, totalCount] = await Promise.all([
        prisma.notificationPushDeliveryTarget.count({
          where: { dispatchId: dispatch.id, status: 'PENDING' },
        }),
        prisma.notificationPushDeliveryTarget.count({
          where: { dispatchId: dispatch.id, status: 'FAILED' },
        }),
        prisma.notificationPushDeliveryTarget.count({ where: { dispatchId: dispatch.id } }),
      ]);
      if (pendingCount > 0) {
        const retryError = failedCount > 0 ? `Target failures: ${failedCount}/${totalCount}` : null;
        // Compute the next dispatch time from target rows in PostgreSQL. This avoids
        // mixing worker-host timestamps with the database clock used by target claims.
        const retry = await prisma.$queryRaw<Array<{ id: string }>>`
          UPDATE "notification_push_dispatches" AS dispatch
          SET "availableAt" = COALESCE((
                SELECT MIN(GREATEST(target."availableAt",
                  COALESCE(target."lockedAt" + (${LEASE_SECONDS} * INTERVAL '1 second'), target."availableAt")))
                FROM "notification_push_delivery_targets" AS target
                WHERE target."dispatchId" = dispatch."id" AND target."status" = 'PENDING'
              ), NOW() + INTERVAL '1 second'),
              "lockedAt" = NULL, "lockedBy" = NULL, "lastError" = ${retryError}
          WHERE dispatch."id" = ${dispatch.id} AND dispatch."lockedBy" = ${workerId}
            AND dispatch."processedAt" IS NULL AND dispatch."deadLetterAt" IS NULL
          RETURNING dispatch."id"
        `;
        if (retry.length !== 1)
          logger.warn('Push dispatch retry could not be persisted because the lease was lost', {
            dispatchId: dispatch.id,
            workerId,
          });
        continue;
      }

      // Make the final acknowledgement conditional on the database's current target
      // state, not only on a previously-read count. This closes the check/ack gap if
      // target state changes while the worker is summarizing outcomes.
      const acknowledged = await prisma.$queryRaw<Array<{ id: string }>>`
        UPDATE "notification_push_dispatches" AS dispatch
        SET "processedAt" = NOW(), "lockedAt" = NULL, "lockedBy" = NULL,
            "lastError" = ${failedCount > 0 ? `Target failures: ${failedCount}/${totalCount}` : null}
        WHERE dispatch."id" = ${dispatch.id} AND dispatch."lockedBy" = ${workerId}
          AND dispatch."processedAt" IS NULL AND dispatch."deadLetterAt" IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM "notification_push_delivery_targets" AS target
            WHERE target."dispatchId" = dispatch."id" AND target."status" = 'PENDING'
          )
        RETURNING dispatch."id"
      `;
      if (acknowledged.length !== 1) {
        logger.warn(
          'Push dispatch was not acknowledged because lease ownership was lost or pending targets remain',
          { dispatchId: dispatch.id, workerId }
        );
      } else {
        processed += 1;
        if (failedCount > 0)
          logger.error('Push dispatch completed with per-target failures', {
            dispatchId: dispatch.id,
            failedCount,
            totalCount,
          });
      }
    } catch (error) {
      const message = (error instanceof Error ? error.message : String(error)).slice(0, 1000);
      await prisma.notificationPushDeliveryTarget
        .updateMany({
          where: { dispatchId: dispatch.id, status: 'PENDING', lockedBy: workerId },
          data: { lockedAt: null, lockedBy: null },
        })
        .catch(releaseError =>
          logger.warn('Could not release push target leases after dispatch failure', {
            dispatchId: dispatch.id,
            workerId,
            error: releaseError,
          })
        );
      if (dispatch.attempts >= PUSH_DISPATCH_MAX_ATTEMPTS) {
        // Do not quarantine a parent while another worker may still be delivering
        // one of its targets. Otherwise that active target could lose the chance to
        // persist SENT, while its now-dead-lettered parent can never be reclaimed.
        // Parent quarantine and terminalization of abandoned PENDING targets are
        // one SQL statement: either both happen, or neither does.
        const quarantined = await prisma.$queryRaw<
          Array<{ id: string; terminalizedTargetCount: number }>
        >`
          WITH quarantined_dispatch AS (
            UPDATE "notification_push_dispatches" AS dispatch
            SET "deadLetterAt" = NOW(), "lockedAt" = NULL, "lockedBy" = NULL, "lastError" = ${message}
            WHERE dispatch."id" = ${dispatch.id} AND dispatch."lockedBy" = ${workerId}
              AND dispatch."processedAt" IS NULL AND dispatch."deadLetterAt" IS NULL
              AND NOT EXISTS (
                SELECT 1 FROM "notification_push_delivery_targets" AS active_target
                WHERE active_target."dispatchId" = dispatch."id" AND active_target."status" = 'PENDING'
                  AND active_target."lockedAt" IS NOT NULL
                  AND active_target."lockedAt" >= NOW() - (${LEASE_SECONDS} * INTERVAL '1 second')
              )
            RETURNING dispatch."id"
          ), terminalized_targets AS (
            UPDATE "notification_push_delivery_targets" AS target
            SET "status" = 'FAILED', "processedAt" = NOW(),
                "lastError" = 'Parent push dispatch quarantined after bounded retries',
                "lockedAt" = NULL, "lockedBy" = NULL
            FROM quarantined_dispatch AS dispatch
            WHERE target."dispatchId" = dispatch."id" AND target."status" = 'PENDING'
            RETURNING target."id"
          )
          SELECT dispatch."id", (SELECT COUNT(*)::int FROM terminalized_targets) AS "terminalizedTargetCount"
          FROM quarantined_dispatch AS dispatch
        `;
        if (quarantined.length === 1) {
          logger.error('Notification push dispatch quarantined after bounded retries', {
            dispatchId: dispatch.id,
            attempts: dispatch.attempts,
            error: message,
            terminalizedTargetCount: quarantined[0].terminalizedTargetCount,
          });
        } else {
          // An unexpired target lease means delivery may still be in flight. Keep the
          // parent recoverable and retry soon; the next attempt can quarantine it once
          // that target has completed or its lease has expired.
          const deferred = await prisma.$queryRaw<Array<{ id: string }>>`
            UPDATE "notification_push_dispatches"
            SET "availableAt" = NOW() + INTERVAL '1 second', "lockedAt" = NULL, "lockedBy" = NULL,
                "lastError" = ${message}
            WHERE "id" = ${dispatch.id} AND "lockedBy" = ${workerId}
              AND "processedAt" IS NULL AND "deadLetterAt" IS NULL
            RETURNING "id"
          `;
          if (deferred.length === 1)
            logger.warn('Push dispatch quarantine deferred while target lease remains active', {
              dispatchId: dispatch.id,
              workerId,
            });
          else
            logger.warn(
              'Push dispatch was not quarantined because this worker no longer owns its lease',
              { dispatchId: dispatch.id, workerId }
            );
        }
      } else {
        const delayMs = Math.min(1_000 * 2 ** Math.min(dispatch.attempts, 12), MAX_BACKOFF_MS);
        const retry = await prisma.$queryRaw<Array<{ id: string }>>`
          UPDATE "notification_push_dispatches"
          SET "availableAt" = NOW() + (${delayMs} * INTERVAL '1 millisecond'),
              "lockedAt" = NULL, "lockedBy" = NULL, "lastError" = ${message}
          WHERE "id" = ${dispatch.id} AND "lockedBy" = ${workerId}
            AND "processedAt" IS NULL AND "deadLetterAt" IS NULL
          RETURNING "id"
        `;
        if (retry.length !== 1)
          logger.warn('Push dispatch retry could not be persisted because the lease was lost', {
            dispatchId: dispatch.id,
            workerId,
          });
      }
    } finally {
      stopDispatchHeartbeat();
    }
  }
  return processed;
}

async function markRetry(event: OutboxEvent, workerId: string, error: unknown): Promise<void> {
  const message = (error instanceof Error ? error.message : String(error)).slice(0, 1000);
  if (event.attempts >= MAX_PROCESSING_ATTEMPTS) {
    const quarantined = await prisma.outboxEvent.updateMany({
      where: { id: event.id, lockedBy: workerId, processedAt: null, deadLetterAt: null },
      data: {
        deadLetterAt: new Date(),
        lockedAt: null,
        lockedBy: null,
        lastError: message,
      },
    });
    if (quarantined.count !== 1) {
      logger.warn(
        'Outbox event was not quarantined because this worker no longer owns the event lease',
        {
          eventId: event.id,
          eventType: event.eventType,
          workerId,
          attempts: event.attempts,
        }
      );
      return;
    }
    logger.error(
      'Outbox event moved to dead-letter quarantine after bounded retries; payload retained for recovery',
      {
        eventId: event.id,
        eventType: event.eventType,
        attempts: event.attempts,
        deadLetterAt: new Date().toISOString(),
        error,
      }
    );
    return;
  }

  const exponent = Math.min(Math.max(event.attempts - 1, 0), 12);
  const delayMs = Math.min(1_000 * 2 ** exponent, MAX_BACKOFF_MS);
  const updated = await prisma.$queryRaw<Array<{ id: string }>>`
    UPDATE "outbox_events"
    SET "lockedAt" = NULL, "lockedBy" = NULL,
        "availableAt" = NOW() + (${delayMs} * INTERVAL '1 millisecond'),
        "lastError" = ${message}
    WHERE "id" = ${event.id} AND "lockedBy" = ${workerId} AND "processedAt" IS NULL
    RETURNING "id"
  `;
  if (updated.length !== 1) {
    logger.warn(
      'Outbox retry was not scheduled because this worker no longer owns the event lease',
      {
        eventId: event.id,
        eventType: event.eventType,
        workerId,
        attempts: event.attempts,
      }
    );
    return;
  }
  logger.error('Outbox event processing failed; retry persisted', {
    eventId: event.id,
    eventType: event.eventType,
    attempts: event.attempts,
    delayMs,
    error,
  });
}

/**
 * Prune only successfully processed rows older than the retention window.
 * Idempotency keys live in a compact durable ledger so deleting payload rows
 * cannot make a replayed event key reusable. Each run is bounded and runs in
 * one transaction; pending, leased, and retryable rows are never candidates.
 */
async function pruneProcessedOutboxEvents(): Promise<number> {
  const cutoff = new Date(Date.now() - OUTBOX_PROCESSED_RETENTION_MS);
  return prisma.$transaction(
    async tx => tx.$executeRaw`
    DELETE FROM "outbox_events" AS event
    WHERE event."id" IN (
      SELECT candidate."id"
      FROM "outbox_events" AS candidate
      WHERE candidate."processedAt" IS NOT NULL
        AND candidate."notificationsPublishedAt" IS NOT NULL
        AND candidate."processedAt" < ${cutoff}
      ORDER BY candidate."processedAt" ASC
      LIMIT ${OUTBOX_RETENTION_BATCH_SIZE}
      FOR UPDATE SKIP LOCKED
    )
  `
  );
}

/**
 * Prune completed push dispatches older than the retention window. Targets are
 * removed by ON DELETE CASCADE. Dead-lettered dispatches (processedAt IS NULL)
 * and anything pending/leased are never candidates, so operator recovery data
 * is preserved. Bounded per run and skip-locked like the outbox prune.
 */
async function pruneProcessedPushDispatches(): Promise<number> {
  const cutoff = new Date(Date.now() - PUSH_DISPATCH_RETENTION_MS);
  return prisma.$transaction(
    async tx => tx.$executeRaw`
    DELETE FROM "notification_push_dispatches" AS dispatch
    WHERE dispatch."id" IN (
      SELECT candidate."id"
      FROM "notification_push_dispatches" AS candidate
      WHERE candidate."processedAt" IS NOT NULL
        AND candidate."processedAt" < ${cutoff}
      ORDER BY candidate."processedAt" ASC
      LIMIT ${OUTBOX_RETENTION_BATCH_SIZE}
      FOR UPDATE SKIP LOCKED
    )
  `
  );
}

/** Emit anomaly-focused queue health without logging every normal polling cycle. */
async function reportOutboxHealth(): Promise<void> {
  const now = new Date();
  const staleBefore = new Date(now.getTime() - STALE_EVENT_AGE_MS);
  const expiredLeaseBefore = new Date(now.getTime() - LEASE_SECONDS * 1_000);
  const recentFailureSince = new Date(now.getTime() - PUSH_FAILURE_HEALTH_WINDOW_MS);
  const [
    pending,
    staleReady,
    pendingNotificationFanout,
    staleNotificationFanout,
    deadLetterNotificationFanout,
    repeatedFailures,
    expiredLeases,
    deadLetterCount,
    pushDispatchPending,
    stalePushDispatches,
    deadLetterPushDispatches,
    permanentPushFailures,
    pendingPushTargets,
    pushTargetLeaseHealthRows,
    failedPushTargets,
  ] = await Promise.all([
    prisma.outboxEvent.aggregate({
      where: { processedAt: null, deadLetterAt: null },
      _count: { _all: true },
      _min: { createdAt: true },
      _max: { attempts: true },
    }),
    prisma.outboxEvent.count({
      where: {
        processedAt: null,
        deadLetterAt: null,
        createdAt: { lt: staleBefore },
        availableAt: { lte: now },
        OR: [{ lockedAt: null }, { lockedAt: { lt: expiredLeaseBefore } }],
      },
    }),
    prisma.outboxEvent.count({
      where: {
        processedAt: { not: null },
        notificationsPublishedAt: null,
        notificationFanoutDeadLetterAt: null,
      },
    }),
    prisma.outboxEvent.count({
      where: {
        processedAt: { lt: staleBefore },
        notificationsPublishedAt: null,
        notificationFanoutDeadLetterAt: null,
        notificationFanoutAvailableAt: { lte: now },
        OR: [{ lockedAt: null }, { lockedAt: { lt: expiredLeaseBefore } }],
      },
    }),
    prisma.outboxEvent.count({
      where: {
        processedAt: { not: null },
        notificationsPublishedAt: null,
        notificationFanoutDeadLetterAt: { not: null },
      },
    }),
    prisma.outboxEvent.count({
      where: { processedAt: null, deadLetterAt: null, attempts: { gte: HIGH_ATTEMPT_THRESHOLD } },
    }),
    prisma.outboxEvent.count({
      where: {
        processedAt: null,
        deadLetterAt: null,
        lockedAt: { lt: expiredLeaseBefore },
        lockedBy: { not: null },
      },
    }),
    prisma.outboxEvent.count({ where: { processedAt: null, deadLetterAt: { not: null } } }),
    prisma.notificationPushDispatch.count({ where: { processedAt: null, deadLetterAt: null } }),
    prisma.notificationPushDispatch.count({
      where: {
        processedAt: null,
        deadLetterAt: null,
        createdAt: { lt: staleBefore },
        availableAt: { lte: now },
        OR: [{ lockedAt: null }, { lockedAt: { lt: expiredLeaseBefore } }],
      },
    }),
    prisma.notificationPushDispatch.count({
      where: { processedAt: null, deadLetterAt: { not: null } },
    }),
    prisma.notificationPushDispatch.count({
      where: { processedAt: { gte: recentFailureSince }, lastError: { not: null } },
    }),
    prisma.notificationPushDeliveryTarget.count({ where: { status: 'PENDING' } }),
    prisma.$queryRaw<Array<{ stalePushTargetLeases: number; exhaustedPendingPushTargets: number }>>`
      SELECT
        COUNT(*) FILTER (
          WHERE "lockedBy" IS NOT NULL
            AND "lockedAt" < NOW() - (${LEASE_SECONDS} * INTERVAL '1 second')
        )::int AS "stalePushTargetLeases",
        COUNT(*) FILTER (
          WHERE "attempts" >= ${PUSH_TARGET_MAX_ATTEMPTS}
            AND ("lockedAt" IS NULL OR "lockedAt" < NOW() - (${LEASE_SECONDS} * INTERVAL '1 second'))
        )::int AS "exhaustedPendingPushTargets"
      FROM "notification_push_delivery_targets"
      WHERE "status" = 'PENDING'
    `,
    prisma.notificationPushDeliveryTarget.count({
      where: { status: 'FAILED', processedAt: { gte: recentFailureSince } },
    }),
  ]);
  const stalePushTargetLeases = pushTargetLeaseHealthRows[0]?.stalePushTargetLeases ?? 0;
  const exhaustedPendingPushTargets =
    pushTargetLeaseHealthRows[0]?.exhaustedPendingPushTargets ?? 0;

  if (
    staleReady === 0 &&
    staleNotificationFanout === 0 &&
    deadLetterNotificationFanout === 0 &&
    repeatedFailures === 0 &&
    expiredLeases === 0 &&
    deadLetterCount === 0 &&
    stalePushDispatches === 0 &&
    deadLetterPushDispatches === 0 &&
    permanentPushFailures === 0 &&
    stalePushTargetLeases === 0 &&
    exhaustedPendingPushTargets === 0 &&
    failedPushTargets === 0
  )
    return;
  logger.warn('Outbox / notification push dispatch health anomaly detected', {
    pendingCount: pending._count._all,
    oldestPendingCreatedAt: pending._min.createdAt,
    maxPendingAttempts: pending._max.attempts,
    pendingNotificationFanoutCount: pendingNotificationFanout,
    staleNotificationFanoutCount: staleNotificationFanout,
    deadLetterNotificationFanoutCount: deadLetterNotificationFanout,
    staleReadyCount: staleReady,
    repeatedFailureCount: repeatedFailures,
    expiredLeaseCount: expiredLeases,
    deadLetterCount,
    pushDispatchPendingCount: pushDispatchPending,
    stalePushDispatchCount: stalePushDispatches,
    deadLetterPushDispatchCount: deadLetterPushDispatches,
    completedPushDispatchesWithPermanentFailure: permanentPushFailures,
    pendingPushTargetCount: pendingPushTargets,
    stalePushTargetLeaseCount: stalePushTargetLeases,
    exhaustedPendingPushTargetCount: exhaustedPendingPushTargets,
    failedPushTargetCount: failedPushTargets,
    maxPushTargetAttempts: PUSH_TARGET_MAX_ATTEMPTS,
    maxProcessingAttempts: MAX_PROCESSING_ATTEMPTS,
    staleAgeMs: STALE_EVENT_AGE_MS,
    highAttemptThreshold: HIGH_ATTEMPT_THRESHOLD,
  });
}

async function processEdgeCachePurgeEvent(event: OutboxEvent, workerId: string): Promise<void> {
  const payload = event.payload;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Edge-cache purge outbox payload must be an object');
  }
  const rawTags = (payload as Record<string, unknown>).tags;
  if (
    !Array.isArray(rawTags) ||
    rawTags.length < 1 ||
    rawTags.length > 100 ||
    !rawTags.every(
      tag =>
        typeof tag === 'string' && tag.length > 0 && tag.length <= 256 && /^[\x21-\x7E]+$/.test(tag)
    )
  ) {
    throw new Error('Edge-cache purge outbox payload contains invalid tags');
  }

  // Purging is idempotent. If the worker dies after Cloudflare accepts the
  // request but before acknowledgement, the lease expires and the purge repeats.
  await deliverEdgePurgeTags(rawTags as string[]);
  const acknowledged = await prisma.outboxEvent.updateMany({
    where: { id: event.id, lockedBy: workerId, processedAt: null },
    data: { processedAt: new Date(), lockedAt: null, lockedBy: null, lastError: null },
  });
  if (acknowledged.count !== 1) {
    throw new Error('Outbox lease lost before edge-cache purge acknowledgement');
  }
}

async function processCacheGenerationBumpEvent(
  event: OutboxEvent,
  workerId: string,
  allowGoExecution = true
): Promise<void> {
  // Go may execute this event only if its implementation applies the same
  // generation-marker TTL contract as swrCache.ts. Until the Go contract is
  // versioned and asserted by the integration suite, use the TypeScript path
  // for generation events to avoid divergent Redis semantics.
  void allowGoExecution;

  const payload = event.payload;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Cache-generation outbox payload must be an object');
  }
  const eventPayload = payload as Record<string, unknown>;
  const genKey = eventPayload.genKey;
  if (typeof genKey !== 'string' || !genKey || genKey.length > 512) {
    throw new Error('Cache-generation outbox payload has an invalid genKey');
  }
  const requiredValue = eventPayload.retryRequiredGenKeys;
  const dependentValue = eventPayload.retryDependentGenKeys;
  const isGenerationKeyList = (value: unknown): value is string[] =>
    value === undefined ||
    (Array.isArray(value) &&
      value.length <= 10 &&
      value.every(key => typeof key === 'string' && key.length > 0 && key.length <= 512));
  if (!isGenerationKeyList(requiredValue)) {
    throw new Error('Cache-generation outbox payload has invalid required generation keys');
  }
  if (!isGenerationKeyList(dependentValue)) {
    throw new Error('Cache-generation outbox payload has invalid dependent generation keys');
  }
  // The durable event owns the full dependency chain: invalidate its source,
  // then all required sibling sources, and only then dependent caches. This is
  // important when a single mutation hides multiple namespaces: no event may
  // invalidate the homepage while a sibling namespace can still be stale.
  await prisma.$transaction(async tx => {
    if (!(await tryAcquireOutboxExecutionLock(tx, event.id))) return;
    // The transaction lock is shared with Go. It is held while cache keys are
    // invalidated and the durable event is acknowledged, so an ambiguous HTTP
    // timeout cannot cause the two implementations to run this event together.
    const succeeded = await bumpGeneration(genKey, { persistRetry: false });
    if (!succeeded) throw new Error(`Redis generation bump failed for ${genKey}`);
    for (const requiredGenKey of (requiredValue as string[] | undefined) ?? []) {
      const requiredSucceeded = await bumpGeneration(requiredGenKey, { persistRetry: false });
      if (!requiredSucceeded)
        throw new Error(`Redis required generation bump failed for ${requiredGenKey}`);
    }
    // F1: the in-process home listeners (recs generation, re-warm) are NOT registered
    // in the standalone outbox worker, so expand the homepage's dependents from data.
    for (const dependentGenKey of withHomeInvalidationDependents(
      dependentValue as string[] | undefined
    )) {
      const dependentSucceeded = await bumpGeneration(dependentGenKey, { persistRetry: false });
      if (!dependentSucceeded)
        throw new Error(`Redis dependent generation bump failed for ${dependentGenKey}`);
    }
    const acknowledged = await tx.outboxEvent.updateMany({
      where: { id: event.id, lockedBy: workerId, processedAt: null },
      data: { processedAt: new Date(), lockedAt: null, lockedBy: null, lastError: null },
    });
    if (acknowledged.count !== 1)
      throw new Error('Outbox lease lost before cache-generation acknowledgement');
  });
}

export async function processOutboxBatch(
  workerId = `outbox-${process.pid}-${randomUUID()}`,
  allowGoExecution = true,
  expressOnly = false
): Promise<number> {
  const events = await claimBatch(workerId, expressOnly);
  for (const event of events) {
    try {
      await withLeaseHeartbeat(event, workerId, async () => {
        if (event.eventType === 'USER_ACTIVITY_RECORD')
          await processActivityEvent(event, workerId, allowGoExecution);
        else if (event.eventType === 'FOLLOWED_ACTIVITY_NOTIFICATION')
          await processFollowedActivityEvent(event, workerId, allowGoExecution);
        else if (event.eventType === 'SAVED_SEARCH_MATCH_NOTIFICATION')
          await processSavedSearchMatchEvent(event, workerId, allowGoExecution);
        else if (event.eventType === 'SAVED_SEARCH_MATCH_SCAN')
          await processSavedSearchMatchScanEvent(event, workerId, allowGoExecution);
        else if (event.eventType === 'MARKETPLACE_ORDER_NOTIFICATION')
          await processMarketplaceOrderNotificationEvent(event, workerId);
        else if (event.eventType === 'CACHE_GENERATION_BUMP')
          await processCacheGenerationBumpEvent(event, workerId, allowGoExecution);
        else if (event.eventType === 'EDGE_CACHE_PURGE')
          await processEdgeCachePurgeEvent(event, workerId);
        else throw new Error(`Unsupported outbox event type: ${event.eventType}`);
      });
    } catch (error) {
      try {
        // A notification-producing event may already have committed its domain
        // writes and notification rows before the post-commit SSE/cache callback
        // fails. Its normal processing retry predicate (processedAt IS NULL) no
        // longer matches, so schedule the dedicated fan-out retry instead of
        // waiting for the 120-second lease to expire.
        const state = await prisma.outboxEvent.findUnique({
          where: { id: event.id },
          select: {
            processedAt: true,
            notificationsPublishedAt: true,
            lockedBy: true,
            notificationFanoutAttempts: true,
          },
        });
        if (
          state?.processedAt &&
          state.notificationsPublishedAt === null &&
          state.lockedBy === workerId
        ) {
          await scheduleOutboxNotificationFanoutRetry(
            event.id,
            workerId,
            state.notificationFanoutAttempts + 1,
            error
          );
        } else {
          await markRetry(event, workerId, error);
        }
      } catch (retryPersistenceError) {
        // The event remains unacknowledged. Once its lease expires another worker
        // can reclaim it; do not mislabel this as a successfully scheduled retry.
        logger.error('Outbox retry persistence failed; event remains eligible for lease recovery', {
          eventId: event.id,
          eventType: event.eventType,
          workerId,
          error: retryPersistenceError,
        });
      }
    }
  }
  return events.length;
}

export async function runOutboxWorker(shouldStop: () => boolean = () => false): Promise<void> {
  logger.info('Transactional outbox worker started');
  let lastHealthReportAt = 0;
  let lastRetentionRunAt = 0;
  let idleStreak = 0;
  while (!shouldStop()) {
    const primaryConfigured =
      process.env.GO_WORKER_OUTBOX_PRIMARY_ENABLED?.trim().toLowerCase() === 'true';
    const goPrimaryActive = await isGoOutboxPrimaryActive();
    const notificationFanoutCount = await processPendingOutboxNotificationFanout().catch(error => {
      logger.error('Pending outbox notification-fanout recovery failed', { error });
      return 0;
    });
    // When primary mode is configured but Go reports unavailable/ineligible,
    // Express must run its local handlers immediately. Do not proxy each event
    // back to the failed Go service and wait for its 95-second request timeout.
    const allowGoExecution = !primaryConfigured;
    const count = goPrimaryActive
      ? await processOutboxBatch(undefined, false, true).catch(error => {
          logger.error('Express unsupported-event outbox claim failed', { error });
          return 0;
        })
      : await processOutboxBatch(undefined, allowGoExecution).catch(error => {
          logger.error('Express Outbox fallback batch claim failed', { error });
          return 0;
        });
    const goPushDispatchPrimaryActive = await isGoPushDispatchPrimaryActive();
    const pushDispatchCount = goPushDispatchPrimaryActive
      ? 0
      : await processPushDispatchBatch().catch(error => {
          logger.error('Notification push dispatch batch failed', { error });
          return 0;
        });
    const now = Date.now();
    if (now - lastHealthReportAt >= HEALTH_REPORT_INTERVAL_MS) {
      lastHealthReportAt = now;
      await reportOutboxHealth().catch(error => {
        logger.error('Outbox queue health report failed', { error });
      });
    }
    if (now - lastRetentionRunAt >= OUTBOX_RETENTION_INTERVAL_MS) {
      lastRetentionRunAt = now;
      if (!goPrimaryActive) {
        await pruneProcessedOutboxEvents()
          .then(deletedCount => {
            if (deletedCount > 0) {
              logger.info(
                'Express fallback pruned processed outbox rows while preserving idempotency keys',
                {
                  deletedCount,
                  retentionDays: OUTBOX_PROCESSED_RETENTION_MS / (24 * 60 * 60 * 1_000),
                  batchLimit: OUTBOX_RETENTION_BATCH_SIZE,
                }
              );
            }
          })
          .catch(error => {
            logger.error('Express fallback outbox retention cleanup failed', { error });
          });
      }
      if (!goPushDispatchPrimaryActive) {
        await pruneProcessedPushDispatches()
          .then(deletedCount => {
            if (deletedCount > 0) {
              logger.info('Express fallback pruned completed push dispatches', {
                deletedCount,
                retentionDays: PUSH_DISPATCH_RETENTION_MS / (24 * 60 * 60 * 1_000),
                batchLimit: OUTBOX_RETENTION_BATCH_SIZE,
              });
            }
          })
          .catch(error => {
            logger.error('Completed push dispatch retention cleanup failed', { error });
          });
      }
    }
    if (count === 0 && pushDispatchCount === 0 && notificationFanoutCount === 0) {
      // Idle: back off 1s → 2s → 5s → 10s (max); 60s when Go is the primary consumer.
      idleStreak += 1;
      const backoff = goPrimaryActive ? GO_PRIMARY_IDLE_BACKOFF_MS : IDLE_BACKOFF_MS;
      const delay = backoff[Math.min(idleStreak - 1, backoff.length - 1)];
      await new Promise(resolve => setTimeout(resolve, delay));
    } else {
      // A job appeared: reset to 1s immediately on the next poll.
      idleStreak = 0;
    }
  }
}
