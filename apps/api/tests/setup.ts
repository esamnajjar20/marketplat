import { prisma } from '../src/config/prisma';

jest.mock('../src/config/redis', () => {
  const store = new Map<string, string>();
  const zsets = new Map<string, Map<string, number>>();
  const lists = new Map<string, string[]>();
  const hashes = new Map<string, Map<string, string>>();
  const sets = new Map<string, Set<string>>();
  const rateLimitCounters = new Map<string, { count: number; resetAt: number }>();

  // List commands (activityBuffer.ts: RPUSH via pipeline, LPOP/LLEN
  // directly). Kept in their own Map rather than reusing `store` since
  // list values aren't single strings.
  const rpush = jest.fn(async (key: string, value: string) => {
    const list = lists.get(key) ?? [];
    list.push(value);
    lists.set(key, list);
    return list.length;
  });
  const lpop = jest.fn(async (key: string, count?: number) => {
    const list = lists.get(key);
    if (!list || list.length === 0) return null;
    const n = count ?? 1;
    const popped = list.splice(0, n);
    if (list.length === 0) lists.delete(key);
    else lists.set(key, list);
    return popped;
  });
  // activityBuffer.ts's flush() re-pushes on createMany failure
  // (LPUSH ..., reversed array). Mirrored here so that retry path is
  // exercised the same way real Redis would.
  const lpush = jest.fn(async (key: string, ...values: string[]) => {
    const list = lists.get(key) ?? [];
    // LPUSH inserts each arg at the head in turn — so the first arg
    // passed ends up deepest. list.unshift(...values) mirrors Redis's
    // own ordering exactly (with N args, list head becomes
    // [values[N-1], ..., values[0], ...existing]).
    list.unshift(...values);
    lists.set(key, list);
    return list.length;
  });
  const llen = jest.fn(async (key: string) => lists.get(key)?.length ?? 0);
  const sadd = jest.fn(async (key: string, ...members: string[]) => {
    const values = sets.get(key) ?? new Set<string>();
    let added = 0;
    for (const member of members) {
      if (!values.has(member)) {
        values.add(member);
        added += 1;
      }
    }
    sets.set(key, values);
    return added;
  });
  const scard = jest.fn(async (key: string) => sets.get(key)?.size ?? 0);
  const hscan = jest.fn(
    async (key: string, _cursor = '0', _countToken?: string, _count?: string) => {
      const values = [...(hashes.get(key) ?? new Map<string, string>()).entries()].flat();
      return ['0', values] as [string, string[]];
    }
  );
  const hdel = jest.fn(async (key: string, field: string) => {
    const hash = hashes.get(key);
    if (!hash?.has(field)) return 0;
    hash.delete(field);
    if (hash.size === 0) hashes.delete(key);
    return 1;
  });
  const hset = jest.fn(async (key: string, field: string, value: string) => {
    const hash = hashes.get(key) ?? new Map<string, string>();
    const existed = hash.has(field);
    hash.set(field, value);
    hashes.set(key, hash);
    return existed ? 0 : 1;
  });

  const get = jest.fn(async (key: string) => store.get(key) ?? null);
  const setex = jest.fn(async (key: string, _ttl: number, value: string) => {
    store.set(key, value);
    return 'OK';
  });
  const del = jest.fn(async (...keys: string[]) => {
    let count = 0;
    for (const key of keys) {
      if (store.delete(key)) count += 1;
      if (zsets.delete(key)) count += 1;
    }
    return count;
  });
  const exists = jest.fn(async (key: string) => (store.has(key) ? 1 : 0));
  const incr = jest.fn(async (key: string) => {
    const next = Number.parseInt(store.get(key) ?? '0', 10) + 1;
    store.set(key, String(next));
    return next;
  });
  const zadd = jest.fn(async (key: string, score: number | string, member: string) => {
    const zset = zsets.get(key) ?? new Map<string, number>();
    zset.set(member, Number(score));
    zsets.set(key, zset);
    return 1;
  });
  const zrem = jest.fn(async (key: string, member: string) =>
    zsets.get(key)?.delete(member) ? 1 : 0
  );
  const zrange = jest.fn(async (key: string) =>
    [...(zsets.get(key) ?? new Map<string, number>()).entries()]
      .sort((a, b) => a[1] - b[1])
      .map(([member]) => member)
  );

  const redis: Record<string, any> = {
    get,
    incr,
    set: jest.fn(async (key: string, value: string, ...flags: unknown[]) => {
      // previously ignored all flags and unconditionally
      // overwrote the key — adLock.ts's withAdImagesLock relies on NX
      // (set-if-not-exists) to detect "another request already holds
      // this lock" and reject accordingly. Without honoring NX here,
      // every lock acquisition attempt always "succeeded" in tests,
      // making it impossible to test the actual mutual-exclusion
      // behavior the lock exists to provide.
      const hasNx = flags.some(f => typeof f === 'string' && f.toUpperCase() === 'NX');
      if (hasNx && store.has(key)) return null; // ioredis returns null when NX prevents the set
      store.set(key, value);
      return 'OK';
    }),
    setex,
    del,
    exists,
    ttl: jest.fn(async () => 604800),
    expire: jest.fn(async () => 1),
    mget: jest.fn(async (...keys: string[]) => keys.map(key => store.get(key) ?? null)),
    rpush,
    lpop,
    lpush,
    llen,
    sadd,
    scard,
    zadd,
    zrem,
    zrange,
    zcard: jest.fn(async (key: string) => zsets.get(key)?.size ?? 0),
    eval: jest.fn(async (script: string, keyCount: number, ...args: string[]) => {
      // previously discriminated which Lua script was
      // running purely by `keyCount`/`args.length` shape — but
      // ROTATE_SCRIPT (refreshLock.ts) and DELETE_ALL_SESSIONS_SCRIPT
      // (tokenStore.ts) both call eval with keyCount=1 and 4 trailing
      // args, so the old heuristic silently ran the wrong mock branch
      // for DELETE_ALL_SESSIONS_SCRIPT calls (misinterpreting them as a
      // token-rotation compare-and-swap). Discriminating by a stable,
      // unique substring each real script's source contains is
      // unambiguous and self-documenting — add a new `if` branch here
      // (matched on something only that script's source contains)
      // whenever a new Lua script needs mock support.
      //
      // ioredis's eval(script, numkeys, ...args) convention: the first
      // `numkeys` entries of args are KEYS[], the rest are ARGV[].
      const keys = args.slice(0, keyCount);
      const argv = args.slice(keyCount);

      if (script.includes('ZREMRANGEBYSCORE') && script.includes('ZCARD')) {
        const [key] = keys;
        const [token, nowValue, leaseValue, capacityValue] = argv;
        const now = Number(nowValue);
        const leaseMs = Number(leaseValue);
        const capacity = Number(capacityValue);
        const zset = zsets.get(key) ?? new Map<string, number>();
        for (const [member, expiry] of zset) {
          if (expiry <= now) zset.delete(member);
        }
        if (zset.size >= capacity) {
          zsets.set(key, zset);
          return 0;
        }
        zset.set(token, now + leaseMs);
        zsets.set(key, zset);
        return 1;
      }

      if (script.includes('ZSCORE') && script.includes("'XX'")) {
        const [key] = keys;
        const [token, nowValue, leaseValue] = argv;
        const zset = zsets.get(key);
        if (!zset?.has(token)) return 0;
        zset.set(token, Number(nowValue) + Number(leaseValue));
        return 1;
      }

      if (script.includes("return redis.call('ZREM', KEYS[1], ARGV[1])")) {
        const [key] = keys;
        const [token] = argv;
        return await zrem(key, token);
      }

      if (script.includes('pendingKey = KEYS[#KEYS]')) {
        // Durable view-buffer staging: save the inflight JSON batch before
        // deleting any source counter so worker crashes remain recoverable.
        const pendingKey = keys[keyCount - 1];
        const counterKeys = keys.slice(0, -1);
        const [batchId, prefix] = argv;
        const increments = counterKeys.flatMap(key => {
          const raw = store.get(key);
          const count = Number.parseInt(raw ?? '0', 10);
          if (count <= 0) return [];
          const suffix = key.slice(prefix.length);
          const separator = suffix.indexOf(':');
          // Keep old ad-only fixtures readable while matching the typed
          // production keys (TYPE:id) used by the shared view buffer.
          const entityType = separator >= 0 ? suffix.slice(0, separator) : 'AD';
          const entityId = separator >= 0 ? suffix.slice(separator + 1) : suffix;
          return [{ entityType, entityId, count }];
        });
        if (increments.length > 0) {
          const hash = hashes.get(pendingKey) ?? new Map<string, string>();
          hash.set(batchId, JSON.stringify(increments));
          hashes.set(pendingKey, hash);
        }
        for (const key of counterKeys) store.delete(key);
        return JSON.stringify(increments);
      }

      if (script.includes("local dedupEnabled = ARGV[1] == '1'")) {
        // Mirror the atomic viewsBuffer increment script: dedup claim and
        // counter increment succeed or fail together.
        const [counterKey, dedupKey] = keys;
        const [dedupEnabled, dedupTtl, bufferTtl] = argv;
        if (dedupEnabled === '1') {
          if (store.has(dedupKey)) return 0;
          await setex(dedupKey, Number(dedupTtl), '1');
        }
        await incr(counterKey);
        // TTLs are not modeled by this in-memory mock; the production Lua
        // script applies the buffer TTL atomically with the increment.
        void bufferTtl;
        return 1;
      }

      if (script.includes("'TOKEN_MISMATCH'")) {
        // ROTATE_SCRIPT (refreshLock.ts): KEYS[1]=key,
        // ARGV=[expectedOldHash, newHash, ttl]
        const [key] = keys;
        const [expected, newValue, ttl] = argv;
        const current = store.get(key);
        if (!current) return 'TOKEN_NOT_FOUND';
        if (current !== expected) return 'TOKEN_MISMATCH';
        await setex(key, Number(ttl), newValue);
        return 'SUCCESS';
      }

      if (script.includes("redis.call('ZREM', KEYS[3], ARGV[1])")) {
        // DELETE_SINGLE_SESSION_SCRIPT: revoke refresh, metadata, and the
        // user's sorted-set entry atomically.
        const [refreshKey, metadataKey, zsetKey] = keys;
        const [sessionId] = argv;
        await del(refreshKey);
        await del(metadataKey);
        await zrem(zsetKey, sessionId);
        return 1;
      }

      if (script.includes('metadata.lastSeen = ARGV[1]')) {
        // UPDATE_SESSION_LAST_SEEN_SCRIPT: never recreate a revoked metadata
        // key, and honor the shared 5-minute throttle.
        const [metadataKey, throttleKey] = keys;
        const [lastSeen] = argv;
        const raw = store.get(metadataKey);
        if (!raw) return 0;
        if (store.has(throttleKey)) return 2;
        const metadata = JSON.parse(raw) as Record<string, unknown>;
        metadata.lastSeen = lastSeen;
        await setex(metadataKey, 3600, JSON.stringify(metadata));
        await setex(throttleKey, 300, '1');
        return 1;
      }

      if (script.includes('maxSessions')) {
        // SAVE_SESSION_SCRIPT (tokenStore.ts):
        // KEYS=[zsetKey, metaKey, refreshKey]
        // ARGV=[sessionId, score, metaValue, tokenHash, ttl, maxSessions, userId]
        //
        // BUGFIX (found during a post-implementation code audit): this
        // mock previously ignored the real script's eviction logic
        // entirely (the `if count >= maxSessions then ... DEL oldest
        // ... end` block in tokenStore.ts's own SAVE_SESSION_SCRIPT
        // source) and just unconditionally added the new session. That
        // meant no test in this entire suite could actually catch a
        // regression in the MAX_SESSIONS_PER_USER cap — the real
        // protection against unbounded session growth per user — since
        // the mock always behaved as if the cap didn't exist. Mirrors
        // the real script's behavior: when at/over capacity, evict the
        // oldest session (lowest score = earliest Date.now()) before
        // adding the new one.
        const [zsetKey, metaKey, refreshKey] = keys;
        const [sessionId, score, metaValue, tokenHash, , maxSessionsArg, userId] = argv;
        const maxSessions = Number(maxSessionsArg);

        const zset = zsets.get(zsetKey) ?? new Map<string, number>();
        if (zset.size >= maxSessions) {
          const oldest = [...zset.entries()].sort((a, b) => a[1] - b[1])[0];
          if (oldest) {
            const [oldSid] = oldest;
            await del(`session_meta:${userId}:${oldSid}`);
            await del(`refresh:${userId}:${oldSid}`);
            await zrem(zsetKey, oldSid);
          }
        }

        await zadd(zsetKey, score, sessionId);
        await setex(metaKey, 3600, metaValue);
        await setex(refreshKey, 3600, tokenHash);
        return 'OK';
      }

      if (script.includes('refreshPrefix')) {
        // DELETE_ALL_SESSIONS_SCRIPT (tokenStore.ts): KEYS[1]=zsetKey,
        // ARGV=[userId, refreshPrefix, metaPrefix]
        const [zsetKey] = keys;
        const [userId, refreshPrefix, metaPrefix] = argv;
        const sessionIds = await zrange(zsetKey);
        for (const sid of sessionIds) {
          await del(`${refreshPrefix}${userId}:${sid}`);
          await del(`${metaPrefix}${userId}:${sid}`);
        }
        await del(zsetKey);
        return sessionIds.length;
      }

      if (script.includes('SWR_WRITE_IF_GENERATION_CURRENT')) {
        // WRITE_IF_GENERATION_CURRENT_LUA (shared/cache/swrCache.ts):
        // KEYS=[hardGenKey, softGenKey|hardGenKey, valueKey]
        // ARGV=[hardToken, softToken|'', envelopeJson, ttlSec]
        // Must be matched BEFORE the generic "redis.call('GET', KEYS[1])"
        // branch below — that one is the adLock compare-and-delete, and this
        // script's source contains the same substring, so without this branch
        // the double deleted the generation key and never wrote the envelope
        // (every SWR cache read then looked like a cold miss).
        const [hardKey, softKey, valueKey] = keys;
        const [hardToken, softToken, envelopeJson, ttl] = argv;
        if (store.get(hardKey) !== hardToken) return 0;
        if (softToken !== '' && store.get(softKey) !== softToken) return 0;
        await setex(valueKey, Number(ttl), envelopeJson);
        return 1;
      }

      if (script.includes("redis.call('get', KEYS[1]) == ARGV[1]")) {
        // RELEASE_LOCK_LUA (shared/cache/swrCache.ts): compare-and-delete of
        // the `<key>:refresh-lock` token (lowercase `get`, unlike adLock's).
        const [lockKey] = keys;
        const [token] = argv;
        if (store.get(lockKey) === token) return await del(lockKey);
        return 0;
      }

      if (script.includes("redis.call('GET', KEYS[1])")) {
        // RELEASE_SCRIPT (adLock.ts): KEYS[1]=lockKey, ARGV[1]=token.
        // Compare-and-delete: only releases the lock if the caller's
        // token still matches what's stored (i.e. this caller still
        // owns the lock — a stale/expired caller can't release a lock
        // someone else has since acquired).
        const [lockKey] = keys;
        const [token] = argv;
        if (store.get(lockKey) === token) {
          return await del(lockKey);
        }
        return 0;
      }

      return 'OK';
    }),
    call: jest.fn(async (...args: string[]) => {
      const command = args[0]?.toUpperCase();
      const subCommand = args[1]?.toUpperCase();

      if (command === 'SCRIPT' && subCommand === 'LOAD') return 'mock-script-sha';
      if (command === 'EVALSHA') {
        // rate-limit-redis v4's increment script is invoked as:
        //   EVALSHA <sha> 1 <key> <windowMs>
        // and must return [totalHits, resetInMs] — a real ATOMIC
        // increment against a per-key counter, not a value.
        // A hardcoded [1, ttl] here (the previous behavior) made
        // every single request look like the very first one ever
        // seen for that key, so express-rate-limit's configured max
        // could never actually be reached in any test.
        const key = args[3];
        const windowMs = Number.parseInt(args[4], 10) || 15 * 60 * 1000;
        const now = Date.now();
        const existing = rateLimitCounters.get(key);
        if (!existing || existing.resetAt <= now) {
          rateLimitCounters.set(key, { count: 1, resetAt: now + windowMs });
          return [1, windowMs];
        }
        existing.count += 1;
        return [existing.count, existing.resetAt - now];
      }
      if (command === 'DECR') return 1;
      if (command === 'DEL') return del(...args.slice(1));

      return 0;
    }),
    pipeline: jest.fn(() => {
      const queued: Array<() => Promise<unknown>> = [];
      const pipeline: Record<string, any> = {
        get: jest.fn((key: string) => {
          queued.push(() => get(key));
          return pipeline;
        }),
        exists: jest.fn((key: string) => {
          queued.push(() => exists(key));
          return pipeline;
        }),
        sadd: jest.fn((key: string, ...members: string[]) => {
          queued.push(() => sadd(key, ...members));
          return pipeline;
        }),
        scard: jest.fn((key: string) => {
          queued.push(() => scard(key));
          return pipeline;
        }),
        setex: jest.fn((key: string, ttl: number, value: string) => {
          queued.push(() => setex(key, ttl, value));
          return pipeline;
        }),
        del: jest.fn((...keys: string[]) => {
          queued.push(() => del(...keys));
          return pipeline;
        }),
        expire: jest.fn(() => {
          queued.push(async () => 1);
          return pipeline;
        }),
        zadd: jest.fn((key: string, score: number | string, member: string) => {
          queued.push(() => zadd(key, score, member));
          return pipeline;
        }),
        zrem: jest.fn((key: string, member: string) => {
          queued.push(() => zrem(key, member));
          return pipeline;
        }),
        incr: jest.fn((key: string) => {
          queued.push(() => incr(key));
          return pipeline;
        }),
        rpush: jest.fn((key: string, value: string) => {
          queued.push(() => rpush(key, value));
          return pipeline;
        }),
        exec: jest.fn(async () => Promise.all(queued.map(async op => [null, await op()]))),
      };
      return pipeline;
    }),
    scan: jest.fn(async () => ['0', []] as [string, string[]]),
    hscan,
    hdel,
    hset,
    flushall: jest.fn(async () => {
      store.clear();
      zsets.clear();
      lists.clear();
      hashes.clear();
      sets.clear();
      rateLimitCounters.clear();
      return 'OK';
    }),
    ping: jest.fn().mockResolvedValue('PONG'),
    // redisMemoryMonitor.ts calls redis.info('memory') to
    // read used_memory/maxmemory. Mocked here (rather than left
    // unmocked and letting individual test files spy on it, the way
    // healthCache.test.ts does for `ping`) because redisMemoryMonitor
    // starts its own setInterval poll loop that would otherwise call
    // this on every real test file that happens to import server.ts's
    // module graph, not just tests specifically about the monitor —
    // a safe, generic default here (well under WARNING_THRESHOLD_RATIO)
    // keeps every other test suite's output free of that monitor's
    // warning logs; redisMemoryMonitor.test.ts overrides this per-test
    // via jest.spyOn where it actually needs to test specific values.
    info: jest.fn().mockResolvedValue('used_memory:1048576\r\nmaxmemory:1073741824\r\n'),
    connect: jest.fn().mockResolvedValue(undefined),
    quit: jest.fn().mockResolvedValue(undefined),
    on: jest.fn(),
    // Cross-worker invalidation: userCache.ts, unreadNotificationsCache.ts,
    // and tokenStore.ts's blacklist subscriber all use redis.publish() and
    // redis.duplicate(). Mocked here (duplicate returns a harmless no-op
    // subscriber exposing exactly the methods those init functions call) so
    // importing a module that touches those paths never crashes tests.
    publish: jest.fn(async () => 0),
    duplicate: jest.fn(() => ({
      status: 'ready',
      connect: jest.fn().mockResolvedValue(undefined),
      subscribe: jest.fn().mockResolvedValue(undefined),
      quit: jest.fn().mockResolvedValue(undefined),
      on: jest.fn(),
    })),
    __clear: () => {
      store.clear();
      sets.clear();
      zsets.clear();
      lists.clear();
      rateLimitCounters.clear();
    },
  };

  const inspectRedisLogicalServices = jest.fn(async () => [
    {
      key: 'core',
      label: 'Redis الأساسي',
      dedicated: false,
      sharedWith: null,
      ok: true,
      latencyMs: 1,
    },
    { key: 'cache', label: 'الكاش', dedicated: false, sharedWith: 'core', ok: true, latencyMs: 1 },
    {
      key: 'sessions',
      label: 'الجلسات والرموز',
      dedicated: false,
      sharedWith: 'core',
      ok: true,
      latencyMs: 1,
    },
    {
      key: 'rateLimit',
      label: 'تحديد المعدل',
      dedicated: false,
      sharedWith: 'core',
      ok: true,
      latencyMs: 1,
    },
    {
      key: 'pubSub',
      label: 'Pub/Sub والإشعارات',
      dedicated: false,
      sharedWith: 'core',
      ok: true,
      latencyMs: 1,
    },
    {
      key: 'queue',
      label: 'الطوابير',
      dedicated: false,
      sharedWith: 'core',
      ok: true,
      latencyMs: 1,
    },
    {
      key: 'presence',
      label: 'الحضور',
      dedicated: false,
      sharedWith: 'core',
      ok: true,
      latencyMs: 1,
    },
    {
      key: 'buffer',
      label: 'مخازن Go / Activity / Views',
      dedicated: false,
      sharedWith: 'core',
      ok: true,
      latencyMs: 1,
    },
  ]);
  return {
    redis,
    cacheRedis: redis,
    sessionRedis: redis,
    rateLimitRedis: redis,
    pubSubRedis: redis,
    queueRedis: redis,
    presenceRedis: redis,
    bufferRedis: redis,
    criticalRedisServiceClients: [redis],
    inspectRedisLogicalServices,
    closeRedisServiceClients: jest.fn(async () => undefined),
    createBullMqConnection: jest.fn(() => redis),
  };
});

const skipDb = process.env.SKIP_DB === '1';
beforeAll(async () => {
  if (!skipDb) await prisma.$connect();
});
afterAll(async () => {
  if (!skipDb) await prisma.$disconnect();
});
afterEach(async () => {
  const { redis } = await import('../src/config/redis');
  (redis as any)?.__clear?.();
  // the cache circuit breaker is module state —
  // close it so one test's simulated Redis failures never bleed into the next.
  const { resetCacheGuard } = await import('../src/shared/resilience/cacheGuard');
  resetCacheGuard();
  // Clear in-process L1 caches so unit tests that populate them do not
  // leak state into subsequent cases (or suites that share the module).
  try {
    const { clearUserCacheL1ForTests } = await import('../src/shared/cache/userCache');
    clearUserCacheL1ForTests();
  } catch {
    /* module may not be loaded */
  }
  try {
    const { clearUnreadNotificationsCacheL1ForTests } =
      await import('../src/shared/cache/unreadNotificationsCache');
    clearUnreadNotificationsCacheL1ForTests();
  } catch {
    /* module may not be loaded */
  }
  if (skipDb) return;

  // audit_logs is intentionally append-only at the DB level (see
  // migration 20260807130000_audit_logs_append_only's own header): a
  // BEFORE UPDATE OR DELETE trigger unconditionally rejects both, with
  // deliberately no toggle from application code — the migration's own
  // rollback note says this must only ever be lifted by an operator
  // running DROP TRIGGER directly.
  //
  // That trigger fires even for the UPDATE ... SET "userId" = NULL that
  // Postgres itself issues under the hood for AuditLog.userId's
  // `ON DELETE SET NULL` FK action — so user.deleteMany() below doesn't
  // just skip auditLog cleanup, it fails outright the moment it tries
  // to delete a user any audit_logs row still references. There is no
  // ordering of these deleteMany() calls that avoids this: the trigger
  // is unconditional, not conditional on which column changed.
  //
  // `session_replication_role = replica` makes Postgres treat this
  // session as a replication target for the duration of the
  // transaction: ALL triggers (including audit_logs_prevent_update_delete,
  // and ordinary FK-enforcement triggers) are skipped, but the actual
  // DELETEs and the resulting SET NULL still happen — this only
  // silences the trigger firing, not the underlying operation. Reset to
  // 'origin' before commit so nothing about the trigger's protection is
  // weakened outside this one cleanup transaction. This is local to the
  // test-runner's own DB session; the trigger itself is never touched,
  // dropped, or altered, and production is completely unaffected — see
  // the two options weighed in chat before this change for why altering
  // the trigger itself (rather than this session-local bypass) was
  // rejected.
  await prisma.$transaction(async tx => {
    await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
    await tx.passwordResetToken.deleteMany();
    await tx.report.deleteMany();
    await tx.favorite.deleteMany();
    await tx.ad.deleteMany();
    await tx.category.deleteMany();
    await tx.user.deleteMany();
    await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'origin'`);
  });
});

// ---------------------------------------------------------------------------
// Background task drain
//
// Fire-and-forget tasks (e.g. fraud.service.scoreAd) may still be running
// after the last test in a file finishes. Without waiting, their logs surface
// after Jest considers the suite done → "Cannot log after tests are done" →
// exit 1. See src/shared/jobs/background.ts.
// ---------------------------------------------------------------------------
import { drainBackground } from '../src/shared/jobs/background';

afterEach(async () => {
  await drainBackground(2000);
});

afterAll(async () => {
  await drainBackground(2000);
});
