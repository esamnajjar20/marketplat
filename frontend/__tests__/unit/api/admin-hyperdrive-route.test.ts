import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const { mockBindingFetch } = vi.hoisted(() => ({ mockBindingFetch: vi.fn() }));

const PROBE_TOKEN = 'probe-server-secret-0123456789abcdef0123456789abcdef';

vi.mock('@opennextjs/cloudflare', () => ({
  getCloudflareContext: () => ({
    env: {
      API_WORKER: { fetch: mockBindingFetch },
      HYPERDRIVE_PROBE_URL: 'https://probe.example',
      HYPERDRIVE_PROBE_TOKEN: PROBE_TOKEN,
    },
  }),
}));

const APP_ORIGIN = 'https://marketplat.example';

type Settings = { enabled: boolean; maxSamples: number; cooldownSeconds: number };
const DEFAULT_SETTINGS: Settings = { enabled: true, maxSamples: 5, cooldownSeconds: 4 };

const fetchMock = vi.fn();
let sessionRole = 'ADMIN';

/**
 * `lastRunAt` (the cooldown guard) is module state, so every test imports a
 * fresh copy of the route instead of sharing one across tests.
 */
async function loadRoute() {
  vi.resetModules();
  return import('@/app/api/admin/hyperdrive/route');
}

function post(body: unknown, options: { origin?: string; cookie?: boolean } = {}) {
  const headers = new Headers({ 'content-type': 'application/json' });
  if (options.cookie !== false) headers.set('cookie', 'session=valid-session');
  const origin = options.origin ?? APP_ORIGIN;
  headers.set('origin', origin);
  if (origin === APP_ORIGIN) headers.set('sec-fetch-site', 'same-origin');
  return new NextRequest(`${APP_ORIGIN}/api/admin/hyperdrive`, { method: 'POST', headers, body: JSON.stringify(body) });
}

/** Global fetch: the probe Worker. The admin session check goes through the API binding. */
function installFetch(role = 'ADMIN') {
  sessionRole = role;
  fetchMock.mockImplementation(async (input: URL | string | Request) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (url.hostname === 'probe.example' && (url.pathname === '/__internal/db-probe' || url.pathname === '/__internal/direct-db-probe')) {
      return Response.json({ ok: true, connectDurationMs: 1, queryDurationMs: 1, totalDurationMs: 2 });
    }
    return new Response('Not Found', { status: 404 });
  });
}

/** API service binding: the admin-managed settings endpoint. */
function installSettings(settings: Partial<Settings> | 'error' | 'malformed' = {}) {
  mockBindingFetch.mockImplementation(async (incoming: Request) => {
    const url = new URL(incoming.url);
    if (url.pathname === '/api/v1/users/me') {
      return Response.json({ success: true, data: { user: { id: 'admin-1', role: sessionRole } } });
    }
    if (url.pathname !== '/api/v1/admin/hyperdrive-probe/setting') return new Response('Not Found', { status: 404 });
    if (settings === 'error') return new Response('boom', { status: 500 });
    if (settings === 'malformed') return Response.json({ success: true, data: { enabled: true, maxSamples: 99, cooldownSeconds: 4 } });
    return Response.json({ success: true, data: { ...DEFAULT_SETTINGS, ...settings } });
  });
}

const probeCalls = (path: string) =>
  fetchMock.mock.calls.filter(([input]) => new URL(String(input instanceof URL ? input.href : input)).pathname === path);

describe('admin hyperdrive route: admin-managed settings enforcement', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    mockBindingFetch.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('rejects non-admin roles before touching settings or the probe', async () => {
    installFetch('USER');
    installSettings();
    const { POST } = await loadRoute();
    const response = await POST(post({ mode: 'hyperdrive', samples: 1 }));
    expect(response.status).toBe(403);
    const paths = mockBindingFetch.mock.calls.map(([r]) => new URL((r as Request).url).pathname);
    expect(paths).toEqual(['/api/v1/users/me']);
    expect(probeCalls('/__internal/db-probe')).toHaveLength(0);
  });

  it('rejects cross-origin mutations (CSRF) without calling anything', async () => {
    installFetch();
    installSettings();
    const { POST } = await loadRoute();
    const response = await POST(post({ mode: 'hyperdrive', samples: 1 }, { origin: 'https://attacker.example' }));
    expect(response.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mockBindingFetch).not.toHaveBeenCalled();
  });

  it('fails closed with SETTINGS_UNAVAILABLE when settings cannot be read', async () => {
    installFetch();
    installSettings('error');
    const { POST } = await loadRoute();
    const response = await POST(post({ mode: 'hyperdrive', samples: 1 }));
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: 'SETTINGS_UNAVAILABLE' });
    expect(probeCalls('/__internal/db-probe')).toHaveLength(0);
  });

  it('fails closed when the stored settings are malformed or out of range', async () => {
    installFetch();
    installSettings('malformed');
    const { POST } = await loadRoute();
    const response = await POST(post({ mode: 'hyperdrive', samples: 1 }));
    expect(response.status).toBe(503);
    expect(probeCalls('/__internal/db-probe')).toHaveLength(0);
  });

  it('returns PROBE_DISABLED and runs no probe when the admin switched it off', async () => {
    installFetch();
    installSettings({ enabled: false });
    const { POST } = await loadRoute();
    const response = await POST(post({ mode: 'hyperdrive', samples: 1 }));
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: 'PROBE_DISABLED' });
    expect(probeCalls('/__internal/db-probe')).toHaveLength(0);
  });

  it('reads settings through the API binding with the caller session cookie', async () => {
    installFetch();
    installSettings();
    const { POST } = await loadRoute();
    await POST(post({ mode: 'hyperdrive', samples: 1 }));
    expect(mockBindingFetch).toHaveBeenCalledTimes(2);
    const settingsRequest = mockBindingFetch.mock.calls[1]![0] as Request;
    expect(settingsRequest.method).toBe('GET');
    expect(settingsRequest.headers.get('cookie')).toBe('session=valid-session');
  });

  it('never runs more samples than the saved maxSamples, even when more are requested', async () => {
    installFetch();
    installSettings({ maxSamples: 2 });
    const { POST } = await loadRoute();
    const response = await POST(post({ mode: 'hyperdrive', samples: 5 }));
    expect(response.status).toBe(200);
    const body = (await response.json()) as { samples: number; results: { hyperdrive?: { samples: unknown[] } } };
    expect(body.samples).toBe(2);
    expect(body.results.hyperdrive?.samples).toHaveLength(2);
    expect(probeCalls('/__internal/db-probe')).toHaveLength(2);
  });

  it('applies maxSamples per mode in compare runs (sequential, bounded)', async () => {
    installFetch();
    installSettings({ maxSamples: 1 });
    const { POST } = await loadRoute();
    const response = await POST(post({ mode: 'compare', samples: 5 }));
    expect(response.status).toBe(200);
    expect(probeCalls('/__internal/db-probe')).toHaveLength(1);
    expect(probeCalls('/__internal/direct-db-probe')).toHaveLength(1);
  });

  it('enforces the saved cooldown between runs', async () => {
    installFetch();
    installSettings({ cooldownSeconds: 10 });
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const { POST } = await loadRoute();

    expect((await POST(post({ mode: 'hyperdrive', samples: 1 }))).status).toBe(200);

    now += 9_000;
    const tooSoon = await POST(post({ mode: 'hyperdrive', samples: 1 }));
    expect(tooSoon.status).toBe(429);
    expect(await tooSoon.json()).toMatchObject({ error: 'COOLDOWN' });

    now += 2_000; // 11s since the first run
    expect((await POST(post({ mode: 'hyperdrive', samples: 1 }))).status).toBe(200);
  });

  it('never returns the probe token or URL in the response', async () => {
    installFetch();
    installSettings();
    const { POST } = await loadRoute();
    const text = await (await POST(post({ mode: 'hyperdrive', samples: 1 }))).text();
    expect(text.includes(PROBE_TOKEN)).toBe(false);
    expect(text.includes('probe.example')).toBe(false);
  });
});
