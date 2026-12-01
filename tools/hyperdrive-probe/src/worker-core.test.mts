import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createHyperdriveProbeWorker,
  type ProbeDatabaseClient,
} from './worker-core.ts';

const token = 'marketplat-hyperdrive-probe-token-0123456789abcdef';
const env = {
  HYPERDRIVE: { connectionString: 'postgres://redacted.invalid/db' },
  HYPERDRIVE_PROBE_TOKEN: token,
};

function authorizedRequest(path = '/__internal/db-probe'): Request {
  return new Request(`https://probe.example${path}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
  });
}

function fakeClient(overrides: Partial<ProbeDatabaseClient> = {}) {
  const calls: string[] = [];
  const client: ProbeDatabaseClient = {
    connect: async () => { calls.push('connect'); },
    query: async (statement) => {
      calls.push(statement);
      return { rows: [{ ok: 1 }] };
    },
    end: async () => { calls.push('end'); },
    ...overrides,
  };
  return { client, calls };
}

test('health endpoint is independent of the database binding', async () => {
  let factoryCalls = 0;
  const worker = createHyperdriveProbeWorker(() => {
    factoryCalls += 1;
    throw new Error('must not be called');
  });
  const response = await worker.fetch(new Request('https://probe.example/health'), {});
  assert.equal(response.status, 200);
  assert.equal((await response.json() as { ok: boolean }).ok, true);
  assert.equal(factoryCalls, 0);
  assert.equal(response.headers.get('cache-control'), 'no-store, max-age=0');
});

test('database probe rejects unauthenticated requests before opening a client', async () => {
  let factoryCalls = 0;
  const worker = createHyperdriveProbeWorker(() => {
    factoryCalls += 1;
    throw new Error('must not be called');
  });
  const response = await worker.fetch(new Request('https://probe.example/__internal/db-probe', { method: 'POST' }), env);
  assert.equal(response.status, 401);
  assert.equal(factoryCalls, 0);
});

test('database probe requires a configured Hyperdrive binding', async () => {
  let factoryCalls = 0;
  const worker = createHyperdriveProbeWorker(() => {
    factoryCalls += 1;
    throw new Error('must not be called');
  });
  const response = await worker.fetch(authorizedRequest(), { HYPERDRIVE_PROBE_TOKEN: token });
  assert.equal(response.status, 503);
  assert.equal((await response.json() as { error: string }).error, 'HYPERDRIVE_NOT_CONFIGURED');
  assert.equal(factoryCalls, 0);
});


test('direct database probe requires its own configured secret before opening a client', async () => {
  let factoryCalls = 0;
  const worker = createHyperdriveProbeWorker(() => {
    factoryCalls += 1;
    throw new Error('must not be called');
  });
  const response = await worker.fetch(authorizedRequest('/__internal/direct-db-probe'), {
    HYPERDRIVE_PROBE_TOKEN: token,
  });
  assert.equal(response.status, 503);
  assert.equal((await response.json() as { error: string }).error, 'DIRECT_DATABASE_NOT_CONFIGURED');
  assert.equal(factoryCalls, 0);
});

test('database probe executes only SELECT 1 and closes the request client', async () => {
  const { client, calls } = fakeClient();
  let receivedConnectionString = '';
  let receivedMode = '';
  const worker = createHyperdriveProbeWorker((connectionString, mode) => {
    receivedConnectionString = connectionString;
    receivedMode = mode;
    return client;
  });
  const response = await worker.fetch(authorizedRequest(), env);
  const payload = await response.json() as {
    ok: boolean;
    database: string;
    probe: string;
    connectDurationMs: number;
    queryDurationMs: number;
    totalDurationMs: number;
    connectionMode: string;
  };
  assert.equal(response.status, 200);
  assert.equal(payload.ok, true);
  assert.equal(payload.database, 'reachable');
  assert.equal(payload.probe, 'read-only');
  assert.equal(payload.connectionMode, 'hyperdrive');
  assert.equal(typeof payload.connectDurationMs, 'number');
  assert.equal(typeof payload.queryDurationMs, 'number');
  assert.equal(typeof payload.totalDurationMs, 'number');
  assert.equal(receivedConnectionString, env.HYPERDRIVE.connectionString);
  assert.equal(receivedMode, 'hyperdrive');
  assert.deepEqual(calls, ['connect', 'SELECT 1::int AS ok', 'end']);
});


test('direct database probe uses only its dedicated secret and remains read-only', async () => {
  const { client, calls } = fakeClient();
  let receivedConnectionString = '';
  let receivedMode = '';
  const worker = createHyperdriveProbeWorker((connectionString, mode) => {
    receivedConnectionString = connectionString;
    receivedMode = mode;
    return client;
  });
  const response = await worker.fetch(authorizedRequest('/__internal/direct-db-probe'), {
    DIRECT_DATABASE_URL: 'postgres://direct-secret.invalid/db',
    HYPERDRIVE_PROBE_TOKEN: token,
  });
  const payload = await response.json() as { ok: boolean; connectionMode: string };
  assert.equal(response.status, 200);
  assert.equal(payload.ok, true);
  assert.equal(payload.connectionMode, 'direct');
  assert.equal(receivedConnectionString, 'postgres://direct-secret.invalid/db');
  assert.equal(receivedMode, 'direct');
  assert.deepEqual(calls, ['connect', 'SELECT 1::int AS ok', 'end']);
});


test('database probe sanitizes a synchronous driver construction failure', async () => {
  const worker = createHyperdriveProbeWorker(() => {
    throw new Error('private connection URL must not escape');
  });
  const response = await worker.fetch(authorizedRequest(), env);
  assert.equal(response.status, 503);
  const body = await response.text();
  assert.equal(body.includes('private connection URL'), false);
  assert.equal(body.includes('postgres://'), false);
});

test('database probe returns a sanitized failure and still closes the client', async () => {
  const { client, calls } = fakeClient({
    query: async () => {
      calls.push('query-failed');
      throw Object.assign(new Error('do not return this message'), { code: '08006' });
    },
  });
  const worker = createHyperdriveProbeWorker(() => client);
  const response = await worker.fetch(authorizedRequest(), env);
  const body = await response.text();
  assert.equal(response.status, 503);
  assert.equal(body.includes('do not return this message'), false);
  assert.equal(body.includes('08006'), false);
  assert.deepEqual(calls, ['connect', 'query-failed', 'end']);
});


test('database probe attempts cleanup when the connection handshake fails', async () => {
  const calls: string[] = [];
  const worker = createHyperdriveProbeWorker(() => ({
    connect: async () => { calls.push('connect'); throw Object.assign(new Error('private connection details'), { code: 'ECONNREFUSED' }); },
    query: async () => { calls.push('query'); return { rows: [{ ok: 1 }] }; },
    end: async () => { calls.push('end'); },
  }));
  const response = await worker.fetch(authorizedRequest(), env);
  assert.equal(response.status, 503);
  assert.deepEqual(calls, ['connect', 'end']);
  assert.equal((await response.text()).includes('private connection details'), false);
});

test('database probe hides unknown paths and rejects methods other than POST', async () => {
  const worker = createHyperdriveProbeWorker(() => {
    throw new Error('must not be called');
  });
  const missing = await worker.fetch(new Request('https://probe.example/private'), env);
  const wrongMethod = await worker.fetch(new Request('https://probe.example/__internal/db-probe'), env);
  assert.equal(missing.status, 404);
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.get('allow'), 'POST');
});

test('status endpoint requires the token and never opens a database client', async () => {
  let factoryCalls = 0;
  const worker = createHyperdriveProbeWorker(() => {
    factoryCalls += 1;
    throw new Error('must not be called');
  });

  const denied = await worker.fetch(new Request('https://probe.example/__internal/status'), env);
  assert.equal(denied.status, 401);

  const ok = await worker.fetch(new Request('https://probe.example/__internal/status', {
    headers: { authorization: `Bearer ${token}` },
  }), { ...env, DIRECT_DATABASE_URL: 'postgres://redacted.invalid/db' });
  assert.equal(ok.status, 200);
  const body = await ok.json() as Record<string, unknown>;
  assert.equal(body.hyperdriveConfigured, true);
  assert.equal(body.directConfigured, true);
  assert.equal(JSON.stringify(body).includes('redacted.invalid'), false);
  assert.equal(factoryCalls, 0);

  const missing = await worker.fetch(new Request('https://probe.example/__internal/status', {
    headers: { authorization: `Bearer ${token}` },
  }), { HYPERDRIVE_PROBE_TOKEN: token });
  const missingBody = await missing.json() as Record<string, unknown>;
  assert.equal(missingBody.hyperdriveConfigured, false);
  assert.equal(missingBody.directConfigured, false);
});

test('status endpoint is read-only: only GET is accepted', async () => {
  const worker = createHyperdriveProbeWorker(() => {
    throw new Error('must not be called');
  });
  for (const method of ['POST', 'PUT', 'DELETE']) {
    const response = await worker.fetch(new Request('https://probe.example/__internal/status', {
      method,
      headers: { authorization: `Bearer ${token}` },
    }), env);
    assert.equal(response.status, 405, method);
  }
});
