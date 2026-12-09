import { Client } from 'pg';
import { handle, type HotEnv, type Queryable } from './src/handler.ts';

interface Env extends HotEnv {
  HYPERDRIVE: { connectionString: string };
  /** Service binding to the gateway Worker. A plain fetch() to another workers.dev Worker on the same account returns 404, so the binding is required for the Express fallback. */
  UPSTREAM_SERVICE?: { fetch(request: Request): Promise<Response> };
}

/** One short-lived client per request: Hyperdrive does the pooling, never the Worker. */
async function withDb<T>(env: Env, fn: (db: Queryable) => Promise<T>): Promise<T> {
  const client = new Client({
    connectionString: env.HYPERDRIVE.connectionString,
    application_name: 'marketplat-hot-api',
    connectionTimeoutMillis: 3000,
    query_timeout: 5000,
  });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end().catch(() => undefined);
  }
}

function forward(env: Env, request: Request): Promise<Response> {
  const src = new URL(request.url);
  const target = new URL(src.pathname + src.search, env.UPSTREAM_ORIGIN);
  if (target.origin === src.origin) {
    return Promise.resolve(new Response('Upstream loop', { status: 508 }));
  }
  const upstream = new Request(target, request);
  return env.UPSTREAM_SERVICE ? env.UPSTREAM_SERVICE.fetch(upstream) : fetch(upstream);
}

export default {
  async fetch(request: Request, env: Env, ctx: { waitUntil(p: Promise<unknown>): void }): Promise<Response> {
    return handle(request, env, {
      withDb: fn => withDb(env, fn),
      forward: r => forward(env, r),
      afterResponse: w => ctx.waitUntil(w),
    });
  },
};
