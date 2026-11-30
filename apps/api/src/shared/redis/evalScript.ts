import { createHash } from 'crypto';

/**
 * BANDWIDTH-01: ioredis `eval` re-sends the whole Lua script (often 0.3-1.5 KB)
 * on every call, and Render bills every byte this service sends to Redis.
 * `evalScript` sends EVALSHA (40 bytes) instead and falls back to EVAL when Redis
 * answers NOSCRIPT (first call, restart, failover, SCRIPT FLUSH); that EVAL also
 * repopulates Redis's script cache. Clients without `evalsha` (test doubles) use
 * plain `eval`, so behaviour and arguments are otherwise identical.
 */
type EvalCapable = {
  eval: (...args: any[]) => Promise<unknown>;
  evalsha?: (...args: any[]) => Promise<unknown>;
};

const digests = new Map<string, string>();

function digestOf(script: string): string {
  let digest = digests.get(script);
  if (!digest) {
    digest = createHash('sha1').update(script).digest('hex');
    digests.set(script, digest);
  }
  return digest;
}

function isNoScript(error: unknown): boolean {
  return error instanceof Error && error.message.includes('NOSCRIPT');
}

export async function evalScript(
  redis: unknown,
  script: string,
  numKeys: number,
  ...args: Array<string | number>
): Promise<any> {
  const client = redis as EvalCapable;
  if (typeof client.evalsha !== 'function') {
    return client.eval(script, numKeys, ...args);
  }
  try {
    return await client.evalsha(digestOf(script), numKeys, ...args);
  } catch (error) {
    if (!isNoScript(error)) throw error;
    return client.eval(script, numKeys, ...args);
  }
}

/**
 * Cheap emptiness probe for a buffered queue (LLEN pending + HLEN inflight, a few
 * dozen bytes). Returns true whenever there is any doubt (error, unsupported client,
 * wrong key type) so callers fall back to the normal flush path.
 */
export async function hasBufferedWork(
  redis: unknown,
  pendingKey: string,
  inflightKey: string
): Promise<boolean> {
  try {
    const client = redis as {
      llen?: (key: string) => Promise<number>;
      hlen?: (key: string) => Promise<number>;
    };
    if (typeof client.llen !== 'function' || typeof client.hlen !== 'function') return true;
    const [pending, inflight] = await Promise.all([
      client.llen(pendingKey),
      client.hlen(inflightKey),
    ]);
    return !(Number(pending) === 0 && Number(inflight) === 0);
  } catch {
    return true;
  }
}
