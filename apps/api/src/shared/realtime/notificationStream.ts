/**
 * Live notification fan-out (SSE).
 *
 * GET /notifications/stream holds an open response per client.
 * create/createMany publish a small JSON event to that user's sockets
 * and over Redis so other app instances deliver too.
 *
 * resumable stream:
 *  - Persistable events (notification, message:*, conversation:*) are appended to a short-lived
 *    per-user Redis Stream (replayBuffer.ts); the entry id is sent as the SSE
 *    `id:`. A client that reconnects with `Last-Event-ID` gets what it missed
 *    replayed, or an `event: resync` when the buffer cannot prove completeness.
 *  - Bulk fan-outs (admin broadcasts) skip the buffer: one stream per recipient
 *    for 100K users would cost far more memory than a missed promo toast is
 *    worth; their rows are in Postgres and the client refetches on reconnect.
 *  - The publisher used to receive its own Redis message back and deliver it a
 *    second time to its local clients; messages now carry an origin and a
 *    process ignores its own.
 */
import { randomUUID } from 'crypto';
import type { Response } from 'express';
import type { NotificationType } from '@prisma/client';
import type { MessagingLiveEvent } from '@marketplat/contracts';
import type Redis from 'ioredis';
import { env } from '../../config/env';
import { pubSubRedis as redis, cacheRedis } from '../../config/redis';
import { logger } from '../observability/logger';
import {
  appendReplayEvent,
  compareEventIds,
  parseEventId,
  readReplayEvents,
  type ReplayOptions,
  type ReplayRedis,
} from './replayBuffer';

/** Unified SSE payload — notifications + chat messages on one stream. */
export type LiveStreamEvent =
  | {
      type: 'notification';
      action: 'created' | 'updated' | 'read' | 'deleted';
      notificationId?: string;
      notificationType?: NotificationType | string;
      title?: string;
      body?: string;
      /** Small per-type payload (conversationId, adId, requestId…) so the client
       * can deep-link without a refetch. Mirrors Notification.data. */
      data?: Record<string, unknown> | null;
    }
  | MessagingLiveEvent;

/** @deprecated alias — prefer LiveStreamEvent */
export type NotificationLiveEvent = LiveStreamEvent;

const CHANNEL = 'notifications:live';

/** Distinguishes this process's own Redis echoes (PM2 cluster = several processes). */
const INSTANCE_ID = randomUUID();

/** Above this many recipients an event is delivered live only (see header). */
const BULK_NO_BUFFER_THRESHOLD = 200;
/** The buffer must never slow a publish noticeably; past this we go live-only. */
const REPLAY_IO_TIMEOUT_MS = 300;
/** Replay on connect is allowed a little longer — it runs once per reconnect. */
const REPLAY_READ_TIMEOUT_MS = 1_500;
/** Hard cap for events accumulated while a reconnect replay is in progress.
 * If exceeded, the client is forced to resync from the durable API instead of
 * allowing a slow connection to grow an unbounded in-memory queue. */
const MAX_PENDING_EVENTS = 250;
const MAX_PENDING_BYTES = 256 * 1024;
/** Per-socket output bounds after replay has completed. */
// One person rarely has more than a handful of tabs/devices open. Bound the
// sockets a single account can hold in this process so a client reconnect-loop
// bug or an abusive caller cannot exhaust file descriptors and buffers. The
// OLDEST stream is closed, so the newest (active) tab keeps working.
const MAX_STREAMS_PER_USER = 20;
const MAX_CLIENT_OUTBOUND_EVENTS = 100;
const MAX_CLIENT_OUTBOUND_BYTES = 256 * 1024;

type Client = {
  res: Response;
  heartbeat: NodeJS.Timeout;
  /** False while the replay for a reconnect is being written; live events queue in `pending` meanwhile. */
  ready: boolean;
  pending: Array<{ id?: string; payload: LiveStreamEvent }>;
  pendingBytes: number;
  pendingOverflowed: boolean;
  /** Highest id written to this client — drops duplicates between replay and live. */
  lastSentId?: string;
  /**
   * true only while replayThenGoLive writes replayed
   * entries. The "already sent" id check in sendToClient runs ONLY then —
   * live delivery must never drop a message just because a concurrent
   * publish of a different event finished its XADD first (id order is not
   * the same as real arrival order under Promise.all).
   */
  duringReplay: boolean;
  outbound: Array<{ frame: string; bytes: number; isResync?: boolean }>;
  outboundBytes: number;
  blocked: boolean;
  resyncPending: boolean;
  onDrain: () => void;
};

const localClients = new Map<string, Set<Client>>();

let subscriber: Redis | null = null;
let redisReady: Promise<void> | null = null;

function replayOptions(): ReplayOptions {
  // Optional chaining: some unit-test mocks of `env` predate
  return {
    maxEvents: env.sseReplay?.maxEvents ?? 100,
    ttlSeconds: env.sseReplay?.ttlSeconds ?? 3600,
  };
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

function eventNameFor(payload: LiveStreamEvent): 'message' | 'notification' {
  return payload.type.startsWith('message:') || payload.type.startsWith('conversation:')
    ? 'message'
    : 'notification';
}

function encodeSse(event: string, data: unknown, id?: string): string {
  return `${id ? `id: ${id}\n` : ''}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

function writeFrame(client: Client, frame: string): boolean {
  if (client.res.destroyed || client.res.writableEnded) return false;
  try {
    const writable = client.res.write(frame);
    if (!writable) client.blocked = true;
    return true;
  } catch {
    return false;
  }
}

function flushOutbound(client: Client): void {
  if (client.blocked || client.res.destroyed || client.res.writableEnded) return;
  while (client.outbound.length > 0) {
    const next = client.outbound.shift()!;
    client.outboundBytes = Math.max(0, client.outboundBytes - next.bytes);
    if (!writeFrame(client, next.frame)) return;
    if (next.isResync) client.resyncPending = false;
    if (client.blocked) return;
  }
}

/**
 * Queue at most a bounded amount per client. On overflow, discard the volatile
 * queue and send one resync marker; the durable API is the recovery source.
 */
function enqueueSse(client: Client, event: string, data: unknown, id?: string): boolean {
  if (client.res.destroyed || client.res.writableEnded) return false;
  if (client.resyncPending && event !== 'resync') return false;
  const frame = encodeSse(event, data, id);
  const bytes = Buffer.byteLength(frame);
  const queueRequired = client.blocked || client.outbound.length > 0;
  if (!queueRequired && bytes <= MAX_CLIENT_OUTBOUND_BYTES) {
    if (writeFrame(client, frame)) return true;
    return false;
  }

  if (bytes > MAX_CLIENT_OUTBOUND_BYTES ||
      client.outbound.length >= MAX_CLIENT_OUTBOUND_EVENTS ||
      client.outboundBytes + bytes > MAX_CLIENT_OUTBOUND_BYTES) {
    if (!client.ready) {
      client.pending.length = 0;
      client.pendingBytes = 0;
      client.pendingOverflowed = true;
    }
    client.outbound.length = 0;
    client.outboundBytes = 0;
    client.resyncPending = true;
    const marker = encodeSse('resync', { reason: 'slow_consumer' });
    const markerBytes = Buffer.byteLength(marker);
    client.outbound.push({ frame: marker, bytes: markerBytes, isResync: true });
    client.outboundBytes = markerBytes;
    if (!client.blocked) flushOutbound(client);
    return false;
  }

  client.outbound.push({ frame, bytes });
  client.outboundBytes += bytes;
  if (!client.blocked) flushOutbound(client);
  return true;
}

/** Writes one event to one client, skipping anything it has already been sent. */
function sendToClient(client: Client, payload: LiveStreamEvent, id?: string): void {
  // dedup only during replay; live order is not guaranteed.
  if (client.duringReplay && id && client.lastSentId && compareEventIds(id, client.lastSentId) <= 0)
    return;
  if (enqueueSse(client, eventNameFor(payload), payload, id) && id) client.lastSentId = id;
}

function deliverLocal(userId: string, payload: LiveStreamEvent, id?: string): void {
  const set = localClients.get(userId);
  if (!set || set.size === 0) return;
  for (const client of set) {
    if (!client.ready) {
      const pendingBytes = Buffer.byteLength(JSON.stringify(payload));
      if (
        client.pending.length >= MAX_PENDING_EVENTS ||
        pendingBytes > MAX_PENDING_BYTES ||
        client.pendingBytes + pendingBytes > MAX_PENDING_BYTES
      ) {
        // Drop the transient tail and force a durable resync after replay.
        // Bound both object count and serialized bytes per reconnecting client.
        client.pending.length = 0;
        client.pendingBytes = 0;
        client.pendingOverflowed = true;
        continue;
      }
      client.pending.push({ id, payload });
      client.pendingBytes += pendingBytes;
      continue;
    }
    sendToClient(client, payload, id);
  }
}

function ensureRedisSub(): Promise<void> {
  if (redisReady) return redisReady;
  redisReady = (async () => {
    try {
      subscriber = redis.duplicate();
      subscriber.on('error', err => {
        logger.warn('notificationStream subscriber error', { err });
      });
      if (subscriber.status === 'wait') {
        await subscriber.connect();
      }
      subscriber.on('message', (channel, message) => {
        if (channel !== CHANNEL) return;
        try {
          const parsed = JSON.parse(message) as {
            userId: string;
            event: LiveStreamEvent;
            id?: string | null;
            origin?: string;
          };
          // Already delivered synchronously by publishNotificationEvent in this process.
          if (parsed?.origin === INSTANCE_ID) return;
          if (parsed?.userId && parsed.event) {
            deliverLocal(parsed.userId, parsed.event, parsed.id ?? undefined);
          }
        } catch {
          /* ignore */
        }
      });
      await subscriber.subscribe(CHANNEL);
      logger.info('notificationStream Redis pub/sub ready');
    } catch (err) {
      logger.warn('notificationStream Redis unavailable — local-only fan-out', { err });
      subscriber = null;
      // A rejected initial subscription must not poison the cached readiness
      // promise forever; the next durable publish gets a fresh connection try.
      redisReady = null;
    }
  })();
  return redisReady;
}

/** Appends to the replay buffer; null = not buffered (disabled, failed or slow) → live-only. */
async function bufferEvent(userId: string, event: LiveStreamEvent, strict = false): Promise<string | null> {
  try {
    const id = await withTimeout(
      appendReplayEvent(cacheRedis as unknown as ReplayRedis, userId, event, replayOptions()),
      REPLAY_IO_TIMEOUT_MS
    );
    if (strict && !id) {
      throw new Error('notification replay buffer did not acknowledge the event');
    }
    return id;
  } catch (err) {
    logger.warn('notificationStream replay append failed — live-only', {
      userId,
      err: err instanceof Error ? err.message : String(err),
    });
    if (strict) throw err;
    return null;
  }
}

/**
 * Writes the replay for a reconnect, then switches the client to live mode.
 * Everything from the first `await` result to `ready = true` is synchronous,
 * so no live event can slip between "replayed" and "live".
 */
async function replayThenGoLive(
  userId: string,
  client: Client,
  lastEventId?: string
): Promise<void> {
  let gap = false;
  if (lastEventId && parseEventId(lastEventId)) {
    try {
      const result = await withTimeout(
        readReplayEvents(
          cacheRedis as unknown as ReplayRedis,
          userId,
          lastEventId,
          replayOptions()
        ),
        REPLAY_READ_TIMEOUT_MS
      );
      gap = result.gap;
      // On a gap the client refetches everything anyway; replaying a partial
      // tail first would only apply some events twice.
      if (!gap) {
        for (const { id, event } of result.events) {
          // a >BULK_NO_BUFFER_THRESHOLD fan-out left only
          // this tiny marker (its real events were never buffered), so the
          // tail is not a complete record. Treat it as a gap → resync.
          if ((event as { __bulkGap?: boolean } | null | undefined)?.__bulkGap === true) {
            gap = true;
            break;
          }
          sendToClient(client, event as LiveStreamEvent, id);
        }
      }
    } catch (err) {
      gap = true;
      logger.warn('notificationStream replay read failed — asking client to resync', {
        userId,
        err: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // keep duringReplay=true while flushing `pending`
  // so sendToClient still drops ids already written during Redis replay.
  // Supersedes that earlier duringReplay
  // before the flush and is now moved below it.
  // Previously duringReplay was cleared first, so an event published
  // mid-replay (buffered in pending AND present in the replay tail)
  // was delivered twice — NotificationToasts showed duplicate toasts.
  if (gap) enqueueSse(client, 'resync', { reason: 'replay_gap' });

  const queued = client.pending;
  client.pending = [];
  client.pendingBytes = 0;
  if (client.pendingOverflowed) {
    gap = true;
    client.pendingOverflowed = false;
    enqueueSse(client, 'resync', { reason: 'pending_overflow' });
  }
  if (!gap) {
    for (const item of queued) sendToClient(client, item.payload, item.id);
  }
  client.duringReplay = false;
  client.ready = true;
}

export function addNotificationStreamClient(
  userId: string,
  res: Response,
  opts: { lastEventId?: string } = {}
): () => void {
  void ensureRedisSub();

  // eslint-disable-next-line prefer-const -- referenced by the heartbeat closure, assigned once below
  let client: Client;
  const heartbeat = setInterval(() => {
    // Do not add heartbeat frames to an already blocked socket's queue.
    // The client watchdog will reconnect if the network remains half-open.
    if (client && !client.blocked && client.outbound.length === 0 && !res.destroyed && !res.writableEnded) {
      try {
        if (!res.write(': ping\n\n')) client.blocked = true;
      } catch {
        /* close cleanup removes the client */
      }
    }
  }, 25_000);

  client = {
    res,
    heartbeat,
    ready: false,
    pending: [],
    pendingBytes: 0,
    pendingOverflowed: false,
    duringReplay: true,
    outbound: [],
    outboundBytes: 0,
    blocked: false,
    resyncPending: false,
    onDrain: () => {
      client.blocked = false;
      flushOutbound(client);
    },
  };
  let set = localClients.get(userId);
  if (!set) {
    set = new Set();
    localClients.set(userId, set);
  }
  set.add(client);
  while (set.size > MAX_STREAMS_PER_USER) {
    const oldest = set.values().next().value as Client | undefined;
    if (!oldest || oldest === client) break;
    set.delete(oldest);
    clearInterval(oldest.heartbeat);
    logger.warn('notificationStream: per-user stream cap reached, closing the oldest stream', {
      limit: MAX_STREAMS_PER_USER,
    });
    try {
      oldest.res.end();
    } catch {
      /* socket already gone */
    }
  }
  res.on('drain', client.onDrain);

  enqueueSse(client, 'connected', { ok: true, resumed: Boolean(opts.lastEventId) });
  void replayThenGoLive(userId, client, opts.lastEventId);

  const cleanup = () => {
    clearInterval(heartbeat);
    res.removeListener('drain', client.onDrain);
    client.pending.length = 0;
    client.pendingBytes = 0;
    client.outbound.length = 0;
    client.outboundBytes = 0;
    const bucket = localClients.get(userId);
    if (!bucket) return;
    bucket.delete(client);
    if (bucket.size === 0) localClients.delete(userId);
  };

  res.on('close', cleanup);
  return cleanup;
}

export async function publishNotificationEvent(
  userId: string,
  event: LiveStreamEvent,
  opts: { buffer?: boolean; strict?: boolean } = {}
): Promise<void> {
  const strict = opts.strict === true;
  const id = opts.buffer !== false ? await bufferEvent(userId, event, strict) : null;

  // Best-effort callers deliver locally even when Redis is unavailable. Strict
  // durable fan-out callers wait for the cross-instance publish acknowledgement
  // first, avoiding a guaranteed duplicate local event when the durable owner
  // retries after a known Pub/Sub failure.
  if (!strict) deliverLocal(userId, event, id ?? undefined);

  try {
    await ensureRedisSub();
    const subscribers = await redis.publish(CHANNEL, JSON.stringify({ userId, event, id, origin: INSTANCE_ID }));
    if (strict && subscribers < 1) {
      throw new Error('notificationStream publish had no active Redis subscribers');
    }
    if (strict) deliverLocal(userId, event, id ?? undefined);
  } catch (err) {
    logger.warn('notificationStream publish failed', { err, userId });
    if (strict) throw err;
  }
}

/**
 * best-effort marker appended to a user's replay stream when
 * a fan-out is too large to buffer. Seeing it on reconnect, replayThenGoLive
 * emits `resync` (client refetches from Postgres) instead of trusting an
 * empty tail. Cost is one XADD per recipient, independent of fan-out size.
 */
async function appendBulkGapMarker(userId: string, strict = false): Promise<void> {
  try {
    const id = await withTimeout(
      appendReplayEvent(
        cacheRedis as unknown as ReplayRedis,
        userId,
        { __bulkGap: true },
        replayOptions()
      ),
      REPLAY_IO_TIMEOUT_MS
    );
    if (strict && !id) {
      throw new Error('notification replay buffer did not acknowledge the bulk resync marker');
    }
  } catch (err) {
    logger.warn('notificationStream bulk gap marker failed — client may miss the resync', {
      userId,
      err: err instanceof Error ? err.message : String(err),
    });
    if (strict) throw err;
  }
}

export async function publishNotificationEventsToMany(
  entries: Array<{ userId: string; event: LiveStreamEvent }>,
  opts: { strict?: boolean } = {}
): Promise<void> {
  if (entries.length === 0) return;
  const unique = Array.from(new Set(entries.map(entry => entry.userId)));
  const buffer = unique.length <= BULK_NO_BUFFER_THRESHOLD;
  if (!buffer) {
    await Promise.all(unique.map(userId => appendBulkGapMarker(userId, opts.strict === true)));
  }
  await Promise.all(
    entries.map(entry => publishNotificationEvent(entry.userId, entry.event, { buffer, strict: opts.strict }))
  );
}

/** Close the module-owned Redis subscriber when a short-lived maintenance
 * process publishes its final event. Long-lived API workers do not call this. */
export async function shutdownNotificationStream(): Promise<void> {
  const current = subscriber;
  subscriber = null;
  redisReady = null;
  if (!current) return;
  try {
    await current.quit();
  } catch {
    current.disconnect();
  }
}

export async function publishNotificationEventToMany(
  userIds: string[],
  event: LiveStreamEvent
): Promise<void> {
  const unique = Array.from(new Set(userIds));
  await publishNotificationEventsToMany(unique.map(userId => ({ userId, event })));
}
