import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const { mockBindingFetch } = vi.hoisted(() => ({ mockBindingFetch: vi.fn() }));

vi.mock('@opennextjs/cloudflare', () => ({
  getCloudflareContext: () => ({
    env: {
      API_WORKER: { fetch: mockBindingFetch },
      GATEWAY_ADMIN_TOKEN: 'server-only-test-secret',
    },
  }),
}));

import { GET } from '@/app/api/admin/gateway/health-history/route';

const APP_ORIGIN = 'https://marketplat.example';

const REPORT_BODY = {
  ok: true,
  generatedAt: '2026-12-06T00:00:00.000Z',
  intervalSec: 900,
  retentionSec: 2592000,
  truncated: false,
  windows: {
    '24h': [{ serverId: 'origin-a', serverUrl: 'https://origin-a.example', samples: 90, coveragePct: 93.8, uptimePct: 98.9, p50Ms: 120, p95Ms: 480, errorRatePct: 1.1, maxFailures: 2, quarantinedSamples: 0, lastRecordedAt: 1_800_000, lastHealthy: true }],
    '7d': [{ serverId: 'origin-a', serverUrl: 'https://origin-a.example', samples: 640, coveragePct: 95.2, uptimePct: 99.1, p50Ms: 130, p95Ms: 500, errorRatePct: 0.9, maxFailures: 2, quarantinedSamples: 1, lastRecordedAt: 1_800_000, lastHealthy: true }],
  },
};

function request(options: { withSession?: boolean; accessToken?: string } = {}) {
  const headers = new Headers();
  if (options.withSession !== false) headers.set('cookie', 'session=valid-session');
  if (options.accessToken) headers.set('authorization', `Bearer ${options.accessToken}`);
  return new NextRequest(`${APP_ORIGIN}/api/admin/gateway/health-history`, { method: 'GET', headers });
}

function installAdminResponses(role = 'ADMIN') {
  mockBindingFetch.mockImplementation(async (incoming: Request) => {
    const url = new URL(incoming.url);
    if (url.pathname === '/api/v1/users/me') {
      return Response.json({ success: true, data: { user: { id: 'admin-1', role } } });
    }
    if (url.pathname === '/__gateway/health-history') {
      return Response.json(REPORT_BODY);
    }
    return new Response('Not Found', { status: 404 });
  });
}

describe('admin gateway health-history route security', () => {
  // NOTE: no mockReset/mockClear on the hoisted fetch mock — in this vitest
  // version a cleared hoisted mock receives a phantom zero-arg invocation
  // after the test body, which crashes the implementation. Each test installs
  // its own implementation; call history is reset by truncating the arrays.
  beforeEach(() => {
    mockBindingFetch.mock.calls.length = 0;
    mockBindingFetch.mock.results.length = 0;
  });

  it('fails closed when the request has no session cookie or access token', async () => {
    const response = await GET(request({ withSession: false }));
    expect(response.status).toBe(403);
    expect(mockBindingFetch).not.toHaveBeenCalled();
  });

  it('rejects MODERATOR even though the general admin panel is available to that role', async () => {
    installAdminResponses('MODERATOR');
    const response = await GET(request());
    expect(response.status).toBe(403);
    expect(mockBindingFetch).toHaveBeenCalledTimes(1);
  });

  it('proxies the report for an ADMIN without exposing the gateway token', async () => {
    installAdminResponses('ADMIN');
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toContain('no-store');
    expect(mockBindingFetch).toHaveBeenCalledTimes(2);
    const gatewayRequest = mockBindingFetch.mock.calls[1]![0] as Request;
    expect(new URL(gatewayRequest.url).pathname).toBe('/__gateway/health-history');
    expect(gatewayRequest.method).toBe('GET');
    expect(gatewayRequest.headers.get('x-gateway-admin-token')).toBe('server-only-test-secret');
    expect(gatewayRequest.headers.get('authorization')).toBeNull();
    const body = await response.text();
    expect(body).not.toContain('server-only-test-secret');
    expect(JSON.parse(body).windows['24h'][0].serverId).toBe('origin-a');
  });

  it('passes through the upstream status when the worker reports a problem', async () => {
    mockBindingFetch.mockImplementation(async (incoming: Request) => {
      const url = new URL(incoming.url);
      if (url.pathname === '/api/v1/users/me') {
        return Response.json({ success: true, data: { user: { id: 'admin-1', role: 'SUPER_ADMIN' } } });
      }
      return Response.json({ ok: false, error: 'GATEWAY_HEALTH_HISTORY_NOT_CONFIGURED' }, { status: 503 });
    });
    const response = await GET(request());
    expect(response.status).toBe(503);
    expect((await response.json()).error).toBe('GATEWAY_HEALTH_HISTORY_NOT_CONFIGURED');
  });

  it('maps a worker outage to 502', async () => {
    mockBindingFetch.mockImplementation(async (incoming: Request) => {
      const url = new URL(incoming.url);
      if (url.pathname === '/api/v1/users/me') {
        return Response.json({ success: true, data: { user: { id: 'admin-1', role: 'ADMIN' } } });
      }
      throw new Error('service binding unavailable');
    });
    const response = await GET(request());
    expect(response.status).toBe(502);
    expect((await response.json()).error).toBe('GATEWAY_WORKER_UNAVAILABLE');
  });
});
