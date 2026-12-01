import { NextResponse, type NextRequest } from 'next/server';
import { PRODUCTION_API_ORIGIN } from '@/lib/constants';
import { getRawApiUrl, getRawServerApiBaseUrl } from '@/lib/env';
import {
  asRecord,
  callApiWorker,
  isSameOriginMutation,
  jsonError,
  NO_STORE_HEADERS,
  readLimitedText,
  roleFromPayload,
  runtimeBindings,
  type BaseRuntimeBindings,
} from '@/lib/server/gatewayRoute';

/**
 * Admin-only control surface for the Hyperdrive probe Worker
 * (tools/hyperdrive-probe).
 *
 * - The probe token and URL live ONLY in server-side secrets
 *   (HYPERDRIVE_PROBE_TOKEN / HYPERDRIVE_PROBE_URL). They are never sent to the
 *   browser and never stored in the database.
 * - This route runs the read-only `SELECT 1` probes and reports latency. It does
 *   NOT switch any production traffic to Hyperdrive.
 */
export const dynamic = 'force-dynamic';
export const revalidate = 0;

const UPSTREAM_TIMEOUT_MS = 12_000;
const MAX_BODY_BYTES = 8 * 1024;
const MAX_SAMPLES = 5;
const MIN_TOKEN_LENGTH = 32;

type ProbeEnv = BaseRuntimeBindings & { HYPERDRIVE_PROBE_URL?: string; HYPERDRIVE_PROBE_TOKEN?: string };
// Admin-managed, non-secret limits (platform_settings 'hyperdriveProbe.settings', edited from the panel).
type ProbeSettings = { enabled: boolean; maxSamples: number; cooldownSeconds: number };
type Mode = 'hyperdrive' | 'direct';
type Sample = { ok: boolean; status: number | null; error?: string; connectMs?: number; queryMs?: number; totalMs?: number; roundTripMs: number };

// Per-isolate guard: protects Aiven from an admin double-click storm. It is not
// a global rate limit (isolates are independent), which is acceptable here.
let lastRunAt = 0;

function readConfig(): { base: URL; token: string } | null {
  const bindings = runtimeBindings<ProbeEnv>();
  const rawUrl = (bindings.HYPERDRIVE_PROBE_URL || process.env.HYPERDRIVE_PROBE_URL || '').trim();
  const token = (bindings.HYPERDRIVE_PROBE_TOKEN || process.env.HYPERDRIVE_PROBE_TOKEN || '').trim();
  if (!rawUrl || token.length < MIN_TOKEN_LENGTH) return null;
  try {
    const base = new URL(rawUrl);
    if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) return null;
    base.pathname = '/';
    return { base, token };
  } catch {
    return null;
  }
}

/**
 * Reads the admin-managed limits through the API service binding using the
 * caller's own admin session. Returns null when they cannot be read or are
 * malformed: POST then fails closed instead of guessing the kill-switch state.
 */
async function loadSettings(request: NextRequest): Promise<ProbeSettings | null> {
  const cookieHeader = request.headers.get('cookie');
  if (!cookieHeader) return null;
  try {
    const response = await callApiWorker(
      '/api/v1/admin/hyperdrive-probe/setting',
      {
        method: 'GET',
        headers: { cookie: cookieHeader, accept: 'application/json' },
        cache: 'no-store',
        signal: AbortSignal.timeout(5_000),
      },
      runtimeBindings<ProbeEnv>(),
    );
    if (!response.ok) return null;
    const data = asRecord(asRecord(JSON.parse(await readLimitedText(response, MAX_BODY_BYTES)))?.data);
    const { enabled, maxSamples, cooldownSeconds } = data ?? {};
    if (
      typeof enabled !== 'boolean' ||
      typeof maxSamples !== 'number' || !Number.isInteger(maxSamples) || maxSamples < 1 || maxSamples > MAX_SAMPLES ||
      typeof cooldownSeconds !== 'number' || !Number.isInteger(cooldownSeconds) || cooldownSeconds < 4 || cooldownSeconds > 60
    ) {
      return null;
    }
    return { enabled, maxSamples, cooldownSeconds };
  } catch {
    return null;
  }
}

function apiAuthUrl(): URL | null {
  try {
    const configured = getRawServerApiBaseUrl()?.trim() || getRawApiUrl()?.trim() || PRODUCTION_API_ORIGIN;
    const url = new URL(configured);
    if (process.env.NODE_ENV === 'production' && url.protocol !== 'https:') return null;
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    const basePath = url.pathname.replace(/\/api\/v1\/?$/, '').replace(/\/+$/, '');
    return new URL(`${basePath}/api/v1/auth/me`, url.origin);
  } catch {
    return null;
  }
}

async function verifyAdmin(request: NextRequest): Promise<boolean> {
  const cookieHeader = request.headers.get('cookie');
  const url = apiAuthUrl();
  if (!cookieHeader || !url) return false;
  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: { Cookie: cookieHeader, Accept: 'application/json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) return false;
    const role = roleFromPayload(await response.json());
    return role === 'ADMIN' || role === 'SUPER_ADMIN';
  } catch {
    return false;
  }
}

async function callProbe(
  config: { base: URL; token: string },
  path: string,
  method: 'GET' | 'POST',
): Promise<{ status: number | null; body: Record<string, unknown> | null; roundTripMs: number }> {
  const startedAt = Date.now();
  try {
    const response = await fetch(new URL(path, config.base), {
      method,
      headers: { authorization: `Bearer ${config.token}`, accept: 'application/json' },
      redirect: 'manual',
      cache: 'no-store',
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
    let body: Record<string, unknown> | null = null;
    try {
      body = asRecord(JSON.parse(await readLimitedText(response, MAX_BODY_BYTES)));
    } catch {
      body = null;
    }
    return { status: response.status, body, roundTripMs: Date.now() - startedAt };
  } catch {
    return { status: null, body: null, roundTripMs: Date.now() - startedAt };
  }
}

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

async function runSample(config: { base: URL; token: string }, mode: Mode): Promise<Sample> {
  const path = mode === 'hyperdrive' ? '/__internal/db-probe' : '/__internal/direct-db-probe';
  const result = await callProbe(config, path, 'POST');
  const body = result.body;
  const ok = result.status === 200 && body?.ok === true;
  // Only whitelisted fields are forwarded to the browser.
  const errorCode = typeof body?.error === 'string' && /^[A-Z0-9_]{1,40}$/.test(body.error) ? body.error : undefined;
  return {
    ok,
    status: result.status,
    ...(ok ? {} : { error: errorCode ?? (result.status === null ? 'UNREACHABLE' : 'UNEXPECTED_RESPONSE') }),
    connectMs: num(body?.connectDurationMs),
    queryMs: num(body?.queryDurationMs),
    totalMs: num(body?.totalDurationMs),
    roundTripMs: result.roundTripMs,
  };
}

function summarize(samples: Sample[]) {
  const good = samples.filter((s) => s.ok && typeof s.totalMs === 'number');
  const totals = good.map((s) => s.totalMs as number).sort((a, b) => a - b);
  const round = (n: number) => Math.round(n * 100) / 100;
  return {
    attempts: samples.length,
    successes: good.length,
    failures: samples.length - good.length,
    minMs: totals.length ? round(totals[0]!) : null,
    medianMs: totals.length ? round(totals[Math.floor((totals.length - 1) / 2)]!) : null,
    maxMs: totals.length ? round(totals[totals.length - 1]!) : null,
    avgMs: totals.length ? round(totals.reduce((a, b) => a + b, 0) / totals.length) : null,
  };
}

export async function GET(request: NextRequest) {
  if (!(await verifyAdmin(request))) return jsonError('Forbidden', 403);
  const config = readConfig();
  if (!config) {
    return NextResponse.json(
      { ok: true, configured: false, reason: 'HYPERDRIVE_PROBE_URL / HYPERDRIVE_PROBE_TOKEN missing or invalid (https URL, token >= 32 chars)' },
      { headers: NO_STORE_HEADERS },
    );
  }
  const health = await callProbe(config, '/health', 'GET');
  const status = await callProbe(config, '/__internal/status', 'GET');
  const statusBody = status.body;
  return NextResponse.json(
    {
      ok: true,
      configured: true,
      host: config.base.hostname,
      workerReachable: health.status === 200 && health.body?.ok === true,
      tokenAccepted: status.status === 200,
      hyperdriveConfigured: statusBody?.hyperdriveConfigured === true,
      directConfigured: statusBody?.directConfigured === true,
      checkedAt: new Date().toISOString(),
    },
    { headers: NO_STORE_HEADERS },
  );
}

export async function POST(request: NextRequest) {
  if (!isSameOriginMutation(request)) return jsonError('CSRF_REJECTED', 403);
  if (!(await verifyAdmin(request))) return jsonError('Forbidden', 403);

  const config = readConfig();
  if (!config) return jsonError('PROBE_NOT_CONFIGURED', 503);

  let payload: Record<string, unknown> | null = null;
  try {
    payload = asRecord(await request.json());
  } catch {
    payload = null;
  }
  const modeInput = payload?.mode;
  if (modeInput !== 'hyperdrive' && modeInput !== 'direct' && modeInput !== 'compare') {
    return jsonError('INVALID_MODE', 400);
  }
  const settings = await loadSettings(request);
  if (!settings) return jsonError('SETTINGS_UNAVAILABLE', 503);
  if (!settings.enabled) return jsonError('PROBE_DISABLED', 403);

  const requested = Number(payload?.samples ?? 1);
  const valid = Number.isInteger(requested) && requested >= 1 && requested <= MAX_SAMPLES ? requested : 1;
  const samples = Math.min(valid, settings.maxSamples);

  const now = Date.now();
  if (now - lastRunAt < settings.cooldownSeconds * 1000) return jsonError('COOLDOWN', 429);
  lastRunAt = now;

  const modes: Mode[] = modeInput === 'compare' ? ['hyperdrive', 'direct'] : [modeInput];
  const results: Partial<Record<Mode, { samples: Sample[]; summary: ReturnType<typeof summarize> }>> = {};
  for (const mode of modes) {
    const collected: Sample[] = [];
    // Sequential on purpose: at most one probe connection in flight at a time.
    for (let index = 0; index < samples; index += 1) collected.push(await runSample(config, mode));
    results[mode] = { samples: collected, summary: summarize(collected) };
  }

  return NextResponse.json(
    { ok: true, mode: modeInput, samples, ranAt: new Date().toISOString(), results },
    { headers: NO_STORE_HEADERS },
  );
}
