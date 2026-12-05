import { withDistributedLease } from '../../../shared/jobs/distributedLease';
import { evalScript, hasBufferedWork } from '../../../shared/redis/evalScript';
import { reportBackgroundFailure } from '../../../shared/jobs/backgroundTask';
import { bufferRedis as redis } from '../../../config/redis';
import { prisma } from '../../../config/prisma';
import { env } from '../../../config/env';
import { logger } from '../../../shared/observability/logger';
import crypto from 'crypto';
import type { CreateActivityInput } from './activity.repository';
import {
  executeWithGoFallback,
  runAdvisoryLockedBatch,
  type GoWorkerOutcome,
} from '../../../shared/go-worker/executeWithFallback';

// activityService.record() used to call
// activityRepository.create() directly — one INSERT per user action
// (ad view, page open, button click) across 36 call sites spread over
// 11 modules. Under real traffic that's an unbounded number of tiny
// writes competing with the app's actual transactional writes for the
// same Postgres connection pool/IOPS budget, and a burst of visitors
// can exhaust it well before any single "big" query would.
//
// Mirrors viewsBuffer.ts's buffer-in-Redis-then-flush-on-a-timer shape,
// with one deliberate difference: viewsBuffer accumulates a single
// integer per ad (INCR is enough, since only the *count* matters), but
// an activity row is a distinct record with its own type/title/
// metadata — there's nothing to numerically collapse, so this pushes
// each one as a serialized JSON string onto a single Redis list
// (RPUSH) and flushes the whole list to one createMany() per tick
// instead of accumulating per-key counters.
//
// Activity is user-visible, so keep its persistence lag lower than the
// analytics cadence while avoiding a database/HTTP round-trip every few
// seconds on idle API instances. The 15s interval is a bounded freshness
// trade-off; shutdown still performs a final drain.
const BUFFER_KEY = 'activity_buffer:pending';
const INFLIGHT_KEY = 'activity_buffer:inflight';
const FLUSH_INTERVAL = 15_000;
// Hard cap per flush so one runaway burst can't build a single
// createMany() call large enough to itself become a slow/blocking
// query — the same trade-off runWithQueryTimeout's callers make
// elsewhere in this codebase, just applied on the write side. Any
// remainder simply waits for the next tick instead of being dropped.
const MAX_BATCH_PER_FLUSH = 500;
// The pending list is allowed to expire after prolonged inactivity. Once a
// batch is staged, it lives in the inflight hash without a TTL until PostgreSQL
// confirms the write and the worker acknowledges it.
const BUFFER_TTL_SECONDS = 24 * 60 * 60;
// Upper bound on the shutdown drain loop (stopFlushTimer below).
// Without this, a persistently-failing DB (createMany throwing on
// every retry) leaves `remaining` permanently > 0 and the loop spins
// until server.ts's force-exit timer kills the process mid-shutdown
// (10s, exit 1) instead of letting it shut down cleanly. Any entries
// still unflushed after this many iterations remain in the shared
// Redis pending list or inflight hash and will be drained by another worker
// (or this one on next boot) once the DB recovers.
const MAX_DRAIN_ITERATIONS = 100;


// Atomically stages a list batch in Redis before trimming the source list.
// If the process dies after HSET but before LTRIM, duplicate source entries
// can occur, but their idempotency keys make replay harmless. The reverse
// order could permanently lose entries.
const STAGE_BATCH_SCRIPT = `
local pendingType = redis.call('TYPE', KEYS[1])
if type(pendingType) == 'table' then pendingType = pendingType.ok end
local inflightType = redis.call('TYPE', KEYS[2])
if type(inflightType) == 'table' then inflightType = inflightType.ok end
if pendingType ~= 'none' and pendingType ~= 'list' then
  return redis.error_reply('activity pending key must be a Redis list')
end
if inflightType ~= 'none' and inflightType ~= 'hash' then
  return redis.error_reply('activity inflight key must be a Redis hash')
end
local limit = tonumber(ARGV[2])
if not limit or limit < 1 then
  return redis.error_reply('activity batch size must be positive')
end
local entries = redis.call('LRANGE', KEYS[1], 0, limit - 1)
-- Redis Lua cjson encodes an empty table as an object; callers require a JSON array.
if #entries == 0 then return '[]' end
if #entries > 0 then
  redis.call('HSET', KEYS[2], ARGV[1], cjson.encode(entries))
  redis.call('LTRIM', KEYS[1], #entries, -1)
end
return cjson.encode(entries)
`;

type BufferedActivity = CreateActivityInput & {
  idempotencyKey: string;
  createdAt: string;
};

async function persistInflightBatch(batchId: string, encoded: string): Promise<void> {
  const raw: unknown = JSON.parse(encoded);
  if (!Array.isArray(raw) || !raw.every(item => typeof item === 'string')) {
    throw new Error(`Activity inflight batch ${batchId} is not a string array`);
  }

  let parseFailures = 0;
  const entries = (raw as string[])
    .map(item => {
      try {
        const value: unknown = JSON.parse(item);
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
          parseFailures++;
          return null;
        }
        const entry = value as Record<string, unknown>;
        if (
          typeof entry.userId !== 'string' ||
          typeof entry.type !== 'string' ||
          typeof entry.title !== 'string' ||
          typeof entry.idempotencyKey !== 'string' ||
          typeof entry.createdAt !== 'string' ||
          Number.isNaN(new Date(entry.createdAt).getTime())
        ) {
          parseFailures++;
          return null;
        }
        return entry as unknown as BufferedActivity;
      } catch {
        parseFailures++;
        return null;
      }
    })
    .filter((entry): entry is BufferedActivity => entry !== null);

  if (parseFailures > 0) {
    logger.warn('Activity buffer: dropped invalid staged entries', {
      batchId,
      parseFailures,
    });
  }

  if (entries.length > 0) {
    await prisma.userActivity.createMany({
      data: entries.map(({ createdAt, ...rest }) => ({
        ...rest,
        createdAt: new Date(createdAt),
      })),
      skipDuplicates: true,
    });
  }

  // Only acknowledge after the database insert succeeds. If HDEL's response
  // is ambiguous, the next flush safely retries with skipDuplicates.
  await redis.hdel(INFLIGHT_KEY, batchId);
}

async function processInflightBatches(): Promise<void> {
  const batches = await redis.hgetall(INFLIGHT_KEY);
  for (const [batchId, encoded] of Object.entries(batches)) {
    await persistInflightBatch(batchId, encoded);
  }
}

async function getActivityBufferBacklogCount(): Promise<number> {
  const [pending, inflight] = await Promise.all([
    redis.llen(BUFFER_KEY).catch(() => 0),
    redis.hlen(INFLIGHT_KEY).catch(() => 0),
  ]);
  return pending + inflight;
}

let flushTimer: ReturnType<typeof setInterval> | null = null;
let flushInFlight: Promise<void> | null = null;
let workerFlushInFlight: Promise<GoWorkerOutcome> | null = null;
const ACTIVITY_BUFFER_LOCK_ID = 731904294n;

function isActivityFlushResult(
  value: unknown
): value is { popped: number; inserted: number; invalid: number; requeued: number } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const result = value as Record<string, unknown>;
  return ['popped', 'inserted', 'invalid', 'requeued'].every(
    key => typeof result[key] === 'number' && Number.isFinite(result[key])
  );
}

async function flushUsingWorker(): Promise<GoWorkerOutcome> {
  if (workerFlushInFlight) return workerFlushInFlight;
  const task = (async () => {
    return executeWithGoFallback({
      jobName: 'activity-buffer-flush',
      path: '/internal/jobs/activity-buffer-flush',
      body: {},
      validateResult: isActivityFlushResult,
      timeoutMs: 8_000,
      runExpressFallback: async () => {
        const outcome = await runAdvisoryLockedBatch(
          prisma,
          ACTIVITY_BUFFER_LOCK_ID,
          async () => activityBuffer.flush(),
          { maxWaitMs: 2_000, transactionTimeoutMs: 95_000 }
        );
        return outcome.acquired ? 'completed' : 'busy';
      },
    });
  })();
  workerFlushInFlight = task;
  try {
    return await task;
  } finally {
    if (workerFlushInFlight === task) workerFlushInFlight = null;
  }
}

export const activityBuffer = {
  /**
   * Push one activity write onto the buffer instead of writing it to
   * Postgres immediately. Never throws — same fire-and-forget contract
   * activityService.record() already promises its callers (15+ call
   * sites with no `.catch()`), just moved one layer down.
   */
  push: async (input: CreateActivityInput): Promise<void> => {
    // T452 — idempotencyKey is generated once in the producer and carried
    // through Redis staging and PostgreSQL. If a process crashes after the
    // database commit but before acknowledging the inflight batch, replay
    // uses the same key and createMany(skipDuplicates) prevents duplicates.
    const idempotencyKey = crypto.randomUUID();
    try {
      // T454 — pipeline().exec() only rejects on transport-level failure.
      // Command-level errors resolve as [err, result] pairs, so inspect each
      // command and use the direct-write fallback if any command failed.
      const results = await redis
        .pipeline()
        .rpush(
          BUFFER_KEY,
          JSON.stringify({ ...input, idempotencyKey, createdAt: new Date().toISOString() })
        )
        .expire(BUFFER_KEY, BUFFER_TTL_SECONDS)
        .exec();
      const commandError = results?.find(([err]) => err)?.[0];
      if (commandError) {
        throw commandError;
      }
    } catch (err) {
      // Redis unavailable — fall back to a direct write so a Redis
      // outage degrades to "back to today's per-row insert cost"
      // rather than silently dropping the activity entirely.
      logger.warn('activityBuffer push failed, falling back to direct write', { err });
      await prisma.userActivity.create({ data: { ...input, idempotencyKey } }).catch(createErr => {
        logger.error('Failed to write user activity (buffer + direct fallback both failed)', {
          err: createErr,
          userId: input.userId,
          type: input.type,
        });
      });
    }
  },

  /**
   * Drain up to MAX_BATCH_PER_FLUSH buffered entries and insert them
   * in one createMany() call. Called on a timer and on graceful
   * shutdown (see server.ts's shutdown/uncaughtException handlers,
   * mirroring viewsBuffer.stopFlushTimer()'s final-flush convention).
   */
  flush: async (): Promise<void> => {
    // setInterval callbacks may overlap when Redis/Postgres is slow. Share
    // one in-flight drain promise across timer and shutdown callers.
    if (flushInFlight) return flushInFlight;
    const task = (async (): Promise<void> => {
      try {
        // Recover any batch that was staged by a previous process first.
        await processInflightBatches();

        const batchId = crypto.randomUUID();
        const staged = await evalScript(
          redis,
          STAGE_BATCH_SCRIPT,
          2,
          BUFFER_KEY,
          INFLIGHT_KEY,
          batchId,
          String(MAX_BATCH_PER_FLUSH)
        );
        if (typeof staged !== 'string') {
          throw new Error('Activity buffer staging returned an unexpected Redis response');
        }
        const raw: unknown = JSON.parse(staged);
        if (!Array.isArray(raw) || !raw.every(item => typeof item === 'string')) {
          throw new Error('Activity buffer staging returned an invalid batch');
        }
        if (raw.length > 0) {
          await persistInflightBatch(batchId, JSON.stringify(raw));
        }
      } catch (err) {
        // A failed insert or acknowledgement leaves the batch in the inflight
        // hash; the next scheduled flush will retry it without data loss.
        logger.error('Activity buffer flush failed; staged entries remain durable for retry', {
          err,
        });
      }
    })();
    flushInFlight = task;
    try {
      await task;
    } finally {
      if (flushInFlight === task) flushInFlight = null;
    }
  },

  startFlushTimer: (): void => {
    if (!env.buffers.flushTimersEnabled) {
      logger.info('Activity buffer flush timer disabled (EXPRESS_BUFFER_FLUSH_ENABLED=false); the Go worker owns flushing');
      return;
    }
    if (flushTimer) return;
    flushTimer = setInterval(() => {
      // BANDWIDTH-01: an empty queue needs no lease, no Go-worker call and no Lua script.
      hasBufferedWork(redis, BUFFER_KEY, INFLIGHT_KEY)
        .then(hasWork =>
          hasWork
            ? withDistributedLease(
                redis,
                'marketplat:lease:activity-buffer-flush',
                () => flushUsingWorker(),
                { ttlMs: FLUSH_INTERVAL, renewEveryMs: 5_000, retainLeaseUntilExpiry: true }
              )
            : undefined
        )
        .catch(error =>
          reportBackgroundFailure(
            'apps/api/src/modules/engagement/activity/activity.buffer.ts',
            error
          )
        );
    }, FLUSH_INTERVAL);
    flushTimer.unref(); // don't keep process alive
    logger.info(`Activity buffer flush timer started (every ${FLUSH_INTERVAL / 1000}s)`);
  },

  stopFlushTimer: async (): Promise<void> => {
    if (flushTimer) {
      clearInterval(flushTimer);
      flushTimer = null;
    }
    // Final flush on shutdown, same convention as viewsBuffer.
    // Loop until both the pending list and inflight hash are empty rather
    // than making a single flush() call. Capped so a wedged DB cannot spin
    // here past the caller's force-exit timeout. Inflight batches have no TTL
    // and remain available for another worker or a later process restart.
    let remaining = await getActivityBufferBacklogCount();
    let iterations = 0;
    while (remaining > 0 && iterations < MAX_DRAIN_ITERATIONS) {
      const outcome = await flushUsingWorker();
      if (outcome === 'busy') break;
      remaining = await getActivityBufferBacklogCount();
      iterations++;
    }
    if (remaining > 0) {
      logger.warn(
        'Activity buffer drain hit MAX_DRAIN_ITERATIONS before emptying — remaining entries stay buffered for next worker/boot',
        { remaining, iterations }
      );
    }
  },
};
