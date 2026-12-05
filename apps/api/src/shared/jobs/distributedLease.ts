import { randomUUID } from 'crypto';
import type Redis from 'ioredis';
import { evalScript } from '../redis/evalScript';

const RELEASE_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
`;

const RENEW_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('PEXPIRE', KEYS[1], ARGV[2])
end
return 0
`;

const RETAIN_UNTIL_DEADLINE_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  local remaining = tonumber(ARGV[2])
  if not remaining or remaining <= 0 then
    return redis.call('DEL', KEYS[1])
  end
  return redis.call('PEXPIRE', KEYS[1], remaining)
end
return 0
`;

/**
 * Runs a task under a Redis lease shared by all API processes. By default,
 * the lease is released as soon as the task finishes (ordinary mutex mode).
 * Periodic schedulers can set retainLeaseUntilExpiry to keep the lease for the
 * remainder of its TTL, providing a cross-process cooldown: only one process
 * executes that scheduled tick even when other PM2 workers have staggered
 * timers. The lease is renewed only while work is running and expires after a
 * crash. PostgreSQL advisory locks remain the final correctness guard.
 *
 * Fail closed when Redis is unavailable: do not fan out duplicate work.
 * Buffered data remains in Redis and a later tick can retry.
 */
export async function withDistributedLease<T>(
  redis: Redis,
  key: string,
  task: () => Promise<T>,
  options: {
    ttlMs?: number;
    renewEveryMs?: number;
    /** Keep the key until its TTL expires instead of releasing it on completion. */
    retainLeaseUntilExpiry?: boolean;
  } = {}
): Promise<{ acquired: false } | { acquired: true; value: T }> {
  const ttlMs = Math.max(5_000, options.ttlMs ?? 15_000);
  const renewEveryMs = Math.max(1_000, Math.min(options.renewEveryMs ?? 5_000, ttlMs / 2));
  const token = randomUUID();
  const leaseStartedAt = Date.now();
  const acquired = await redis.set(key, token, 'PX', ttlMs, 'NX');
  if (acquired !== 'OK') return { acquired: false };

  const renewTimer = setInterval(() => {
    void evalScript(redis, RENEW_SCRIPT, 1, key, token, String(ttlMs)).catch(() => undefined);
  }, renewEveryMs);
  renewTimer.unref();

  try {
    return { acquired: true, value: await task() };
  } finally {
    clearInterval(renewTimer);
    if (options.retainLeaseUntilExpiry) {
      // Renewals keep a slow task protected from overlap. Once it finishes,
      // restore the original scheduler-window deadline rather than starting a
      // fresh full TTL after completion. A task that outlives the window can
      // release immediately; the next timer tick will attempt the next run.
      const remainingMs = Math.max(0, ttlMs - (Date.now() - leaseStartedAt));
      await evalScript(
        redis,
        RETAIN_UNTIL_DEADLINE_SCRIPT,
        1,
        key,
        token,
        String(remainingMs)
      ).catch(() => undefined);
    } else {
      await evalScript(redis, RELEASE_SCRIPT, 1, key, token).catch(() => undefined);
    }
  }
}
