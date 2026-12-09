import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockBindingFetch } = vi.hoisted(() => ({ mockBindingFetch: vi.fn() }));
vi.mock('@opennextjs/cloudflare', () => ({
  getCloudflareContext: () => ({ env: { API_WORKER: { fetch: mockBindingFetch } } }),
}));

import { POST } from '@/app/api/admin/debug-toggle/route';

const ORIGIN = 'https://app.example';
function req() {
  return new NextRequest(`${ORIGIN}/api/admin/debug-toggle`, {
    method: 'POST',
    headers: { origin: ORIGIN, 'sec-fetch-site': 'same-origin', cookie: 'session=ok' },
  });
}

describe('admin debug-toggle route', () => {
  beforeEach(() => {
    mockBindingFetch.mockReset();
  });

  it('checks the session at /api/v1/users/me through the service binding and enables for ADMIN', async () => {
    mockBindingFetch.mockImplementation(async (r: Request) =>
      new URL(r.url).pathname === '/api/v1/users/me'
        ? Response.json({ success: true, data: { user: { role: 'ADMIN' } } })
        : new Response('nf', { status: 404 }));
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toContain('mp_debug_console=1');
  });

  it('rejects non-admin users', async () => {
    mockBindingFetch.mockResolvedValue(Response.json({ data: { user: { role: 'USER' } } }));
    expect((await POST(req())).status).toBe(403);
  });
});
