import { withDistributedLease } from '../../../shared/jobs/distributedLease';
import { evalScript, hasBufferedWork } from '../../../shared/redis/evalScript';
import { reportBackgroundFailure } from '../../../shared/jobs/backgroundTask';
import { bufferRedis as redis } from '../../../config/redis';
import { prisma } from '../../../config/prisma';
import { env } from '../../../config/env';
import { logger } from '../../../shared/observability/logger';
import { AnalyticsEventType, Prisma } from '@prisma/client';
import crypto from 'crypto';
import {
  executeWithGoFallback,
  runAdvisoryLockedBatch,
  type GoWorkerOutcome,
} from '../../../shared/go-worker/executeWithFallback';

const PENDING_KEY = 'analytics_buffer:pending';
const INFLIGHT_KEY = 'analytics_buffer:inflight';
const DEAD_LETTER_KEY = 'analytics_buffer:dead_letter';
// Analytics is non-critical telemetry; batch it less frequently to reduce
// idle Redis/Go/PostgreSQL polling without affecting transactional writes.
const FLUSH_INTERVAL = 30_000;
const MAX_BATCH_PER_FLUSH = 500;
const MAX_BATCHES_PER_FLUSH = 5;
const MAX_INFLIGHT_BATCHES = 5;
const ANALYTICS_BUFFER_LOCK_ID = 731904305n;

const STAGE_BATCH_SCRIPT = `
local pendingType = redis.call('TYPE', KEYS[1])
if type(pendingType) == 'table' then pendingType = pendingType.ok end
local inflightType = redis.call('TYPE', KEYS[2])
if type(inflightType) == 'table' then inflightType = inflightType.ok end
if pendingType ~= 'none' and pendingType ~= 'list' then
  return redis.error_reply('analytics pending key must be a Redis list')
end
if inflightType ~= 'none' and inflightType ~= 'hash' then
  return redis.error_reply('analytics inflight key must be a Redis hash')
end
local limit = tonumber(ARGV[2])
if not limit or limit < 1 then
  return redis.error_reply('analytics batch size must be positive')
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

type BufferedAnalyticsEvent = {
  event: AnalyticsEventType;
  eventId: string;
  sessionId: string;
  userId: string | null;
  metadata: Record<string, unknown> | null;
  path: string | null;
  referrer: string | null;
  createdAt: string;
};

type PendingBatch = { id: string; payload: string };

function isFlushResult(value: unknown): value is {
  popped: number;
  backlog: number;
  inserted: number;
  duplicates: number;
  invalid: number;
  batchesStaged: number;
  batchesRetried: number;
} {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const result = value as Record<string, unknown>;
  return [
    'popped', 'backlog', 'inserted', 'duplicates', 'invalid',
    'batchesStaged', 'batchesRetried',
  ].every(key => typeof result[key] === 'number' && Number.isFinite(result[key]));
}

async function persistInflightBatch(batch: PendingBatch): Promise<void> {
  const raw: unknown = JSON.parse(batch.payload);
  if (!Array.isArray(raw) || !raw.every(item => typeof item === 'string')) {
    throw new Error(`Analytics inflight batch ${batch.id} is not a string array`);
  }

  const valid: BufferedAnalyticsEvent[] = [];
  const deadLetters: Array<{ field: string; value: string }> = [];
  const seen = new Set<string>();
  let duplicateEvents = 0;
  for (let index = 0; index < raw.length; index += 1) {
    const encoded = raw[index] as string;
    let value: unknown;
    try {
      value = JSON.parse(encoded);
    } catch (error) {
      deadLetters.push({
        field: `${batch.id}:${index}`,
        value: JSON.stringify({ batchId: batch.id, reason: 'invalid JSON', payload: encoded }),
      });
      continue;
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      deadLetters.push({
        field: `${batch.id}:${index}`,
        value: JSON.stringify({ batchId: batch.id, reason: 'event must be an object', payload: encoded }),
      });
      continue;
    }
    const entry = value as Record<string, unknown>;
    const event = entry.event && typeof entry.event === 'object' && !Array.isArray(entry.event)
      ? (entry.event as Record<string, unknown>)
      : null;
    const createdAt = typeof entry.createdAt === 'string' ? entry.createdAt : '';
    const eventId = typeof event?.eventId === 'string' ? event.eventId : '';
    const eventType = typeof event?.event === 'string' ? event.event : '';
    const sessionId = typeof event?.sessionId === 'string' ? event.sessionId : '';
    const userId = entry.userId === null || typeof entry.userId === 'string' ? entry.userId : undefined;
    const metadata = event?.metadata === undefined ? null : event.metadata;
    const path = event?.path === undefined ? null : event.path;
    const referrer = event?.referrer === undefined ? null : event.referrer;
    const validMetadata =
      metadata === null ||
      (typeof metadata === 'object' && !Array.isArray(metadata) && JSON.stringify(metadata).length <= 10_000);
    const allowedEvent = Object.values(AnalyticsEventType).includes(eventType as AnalyticsEventType);
    if (
      !event ||
      !eventId.trim() || eventId.length > 100 ||
      !allowedEvent ||
      !sessionId.trim() || sessionId.length > 100 ||
      userId === undefined ||
      !Number.isFinite(Date.parse(createdAt)) ||
      !validMetadata ||
      (path !== null && (typeof path !== 'string' || path.length > 500)) ||
      (referrer !== null && (typeof referrer !== 'string' || referrer.length > 500))
    ) {
      deadLetters.push({
        field: `${batch.id}:${index}`,
        value: JSON.stringify({ batchId: batch.id, reason: 'invalid analytics event shape', payload: encoded }),
      });
      continue;
    }
    if (seen.has(eventId)) {
      // Stable event IDs may be enqueued again after an ambiguous API response.
      // Treat those entries as duplicates, not malformed data.
      duplicateEvents += 1;
      continue;
    }
    seen.add(eventId);
    valid.push({
      eventId,
      event: eventType as AnalyticsEventType,
      sessionId,
      userId: userId as string | null,
      metadata: metadata as Record<string, unknown> | null,
      path: path as string | null,
      referrer: referrer as string | null,
      createdAt,
    });
  }

  // Invalid events are preserved before the batch is acknowledged. This hash
  // has no TTL so telemetry is never silently discarded by cleanup.
  if (deadLetters.length > 0) {
    const args: string[] = [DEAD_LETTER_KEY];
    for (const item of deadLetters) args.push(item.field, item.value);
    await (redis as any).hset(...args);
    logger.warn('Analytics buffer preserved invalid events in dead-letter hash', {
      batchId: batch.id,
      invalid: deadLetters.length,
    });
  }

  if (valid.length > 0) {
    await prisma.analyticsEvent.createMany({
      data: valid.map(entry => ({
        id: entry.eventId,
        event: entry.event,
        sessionId: entry.sessionId,
        userId: entry.userId,
        ...(entry.metadata ? { metadata: entry.metadata as Prisma.InputJsonValue } : {}),
        path: entry.path ?? undefined,
        referrer: entry.referrer ?? undefined,
        createdAt: new Date(entry.createdAt),
      })),
      skipDuplicates: true,
    });
  }
  if (duplicateEvents > 0) {
    logger.debug('Analytics buffer skipped repeated event IDs', {
      batchId: batch.id,
      duplicates: duplicateEvents,
    });
  }

  // Stable event IDs and skipDuplicates make this replay-safe after an
  // ambiguous DB commit or an uncertain Redis acknowledgement.
  await (redis as any).hdel(INFLIGHT_KEY, batch.id);
}

async function processInflightBatches(): Promise<void> {
  const [cursor, fields] = (await (redis as any).hscan(
    INFLIGHT_KEY,
    '0',
    'COUNT',
    String(MAX_INFLIGHT_BATCHES)
  )) as [string, string[]];
  if (!Array.isArray(fields) || fields.length % 2 !== 0) {
    throw new Error('Redis HSCAN returned malformed analytics batches');
  }
  for (let index = 0; index < fields.length; index += 2) {
    await persistInflightBatch({ id: fields[index], payload: fields[index + 1] });
  }
  // A non-zero cursor is intentionally revisited on the next flush. Acknowledged
  // fields are removed; bounded scans prevent a long outage from causing one
  // unbounded request or transaction.
  void cursor;
}

let flushTimer: ReturnType<typeof setInterval> | null = null;
let flushInFlight: Promise<void> | null = null;
let workerFlushInFlight: Promise<GoWorkerOutcome> | null = null;

async function flushUsingWorker(): Promise<GoWorkerOutcome> {
  if (workerFlushInFlight) return workerFlushInFlight;
  const task = executeWithGoFallback({
    jobName: 'analytics-buffer-flush',
    path: '/internal/jobs/analytics-buffer-flush',
    body: {},
    validateResult: isFlushResult,
    timeoutMs: 20_000,
    runExpressFallback: async () => {
      const outcome = await runAdvisoryLockedBatch(
        prisma,
        ANALYTICS_BUFFER_LOCK_ID,
        async () => analyticsBuffer.flush(),
        { maxWaitMs: 2_000, transactionTimeoutMs: 95_000 }
      );
      return outcome.acquired ? 'completed' : 'busy';
    },
  });
  workerFlushInFlight = task;
  try {
    return await task;
  } finally {
    if (workerFlushInFlight === task) workerFlushInFlight = null;
  }
}

export const analyticsBuffer = {
  flush: async (): Promise<void> => {
    if (flushInFlight) return flushInFlight;
    const task = (async () => {
      try {
        await processInflightBatches();
        for (let batchNumber = 0; batchNumber < MAX_BATCHES_PER_FLUSH; batchNumber += 1) {
          const batchId = `api_${crypto.randomUUID()}`;
          const staged = await evalScript(
            redis,
            STAGE_BATCH_SCRIPT,
            2,
            PENDING_KEY,
            INFLIGHT_KEY,
            batchId,
            String(MAX_BATCH_PER_FLUSH)
          );
          if (typeof staged !== 'string') {
            throw new Error('Analytics buffer staging returned an unexpected Redis response');
          }
          const raw: unknown = JSON.parse(staged);
          if (!Array.isArray(raw) || !raw.every(item => typeof item === 'string')) {
            throw new Error('Analytics buffer staging returned an invalid batch');
          }
          if (raw.length === 0) break;
          await persistInflightBatch({ id: batchId, payload: JSON.stringify(raw) });
        }
      } catch (error) {
        logger.error('Analytics buffer flush failed; staged events remain available for retry', {
          error,
        });
        throw error;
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
      logger.info('Analytics buffer flush timer disabled (EXPRESS_BUFFER_FLUSH_ENABLED=false); the Go worker owns flushing');
      return;
    }
    if (flushTimer) return;
    flushTimer = setInterval(() => {
      // BANDWIDTH-01: an empty queue needs no lease, no Go-worker call and no Lua script.
      hasBufferedWork(redis, PENDING_KEY, INFLIGHT_KEY)
        .then(hasWork =>
          hasWork
            ? withDistributedLease(
                redis,
                'marketplat:lease:analytics-buffer-flush',
                () => flushUsingWorker(),
                { ttlMs: FLUSH_INTERVAL, renewEveryMs: 5_000, retainLeaseUntilExpiry: true }
              )
            : undefined
        )
        .catch(error =>
        reportBackgroundFailure('apps/api/src/modules/platform/analytics/analytics.buffer.ts', error)
      );
    }, FLUSH_INTERVAL);
    flushTimer.unref();
    logger.info(`Analytics buffer flush timer started (every ${FLUSH_INTERVAL / 1000}s)`);
  },

  stopFlushTimer: async (): Promise<void> => {
    if (flushTimer) {
      clearInterval(flushTimer);
      flushTimer = null;
    }
    await flushUsingWorker();
  },
};
