/**
 * __tests__/unit/lib/serverApiAdapter.test.ts
 *
 * AXIOS-FETCH-02: the adapter is now axios-free. Contract: returns a
 * TransportResponse when the request goes through the API_WORKER service
 * binding, or null when the caller should use the normal transport
 * (non-production, credentialed, non-GET, no /api/v1/ marker, no CF
 * context). Throws HttpError(ERR_NETWORK) when a Cloudflare context has
 * no usable binding — never hops Worker→Worker over workers.dev.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { HttpError } from '@/lib/httpTransport';

const getCloudflareContext = vi.hoisted(() => vi.fn());
const stripIdentityHeaders = vi.hoisted(() => vi.fn((h: Headers) => h));

vi.mock('@opennextjs/cloudflare', () => ({ getCloudflareContext }));
vi.mock('@/lib/edgeProxy', () => ({ stripIdentityHeaders }));

import { dispatchViaApiWorker } from '@/lib/serverApiAdapter';

const BASE = 'https://marketplat-api.workers.dev/api/v1';

const cfg = (over: Record<string, unknown> = {}) => ({
  url: `${BASE}/users/9?x=1`,
  method: 'get',
  ...over,
});

describe('dispatchViaApiWorker', () => {
  const originalEnv = process.env.NODE_ENV;

  beforeEach(() => {
    vi.clearAllMocks();
  });
  afterEach(() => {
    (process.env as Record<string, string | undefined>).NODE_ENV = originalEnv;
  });

  it('returns null outside production', async () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = 'development';
    expect(await dispatchViaApiWorker(cfg(), BASE)).toBeNull();
  });

  it('returns null for credentialed requests even in production', async () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
    getCloudflareContext.mockReturnValue({ env: { API_WORKER: { fetch: vi.fn() } } });
    expect(
      await dispatchViaApiWorker(cfg({ headers: { Authorization: 'Bearer x' } }), BASE),
    ).toBeNull();
    expect(
      await dispatchViaApiWorker(cfg({ headers: { cookie: 'app_has_session=1' } }), BASE),
    ).toBeNull();
  });

  it('returns null for non-GET methods', async () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
    expect(await dispatchViaApiWorker(cfg({ method: 'post' }), BASE)).toBeNull();
  });

  it('returns null when the URL has no /api/v1/ marker', async () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
    expect(await dispatchViaApiWorker(cfg({ url: 'https://example.com/health' }), BASE)).toBeNull();
  });

  it('returns null when no Cloudflare request context exists (plain Node deploy)', async () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
    getCloudflareContext.mockImplementation(() => {
      throw new Error('no context');
    });
    expect(await dispatchViaApiWorker(cfg(), BASE)).toBeNull();
  });

  it('throws ERR_NETWORK when the binding is missing inside Cloudflare (never hops to workers.dev)', async () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
    getCloudflareContext.mockReturnValue({ env: {} });
    await expect(dispatchViaApiWorker(cfg(), BASE)).rejects.toMatchObject({
      code: 'ERR_NETWORK',
      message: expect.stringContaining('API_WORKER'),
    });
  });

  it('proxies anonymous GETs through the service binding and parses JSON', async () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: 9 }), { status: 200, headers: { 'content-type': 'application/json' } }),
    );
    getCloudflareContext.mockReturnValue({ env: { API_WORKER: { fetch: fetchMock } } });

    const res = await dispatchViaApiWorker(cfg(), BASE);
    expect(res?.data).toEqual({ id: 9 });
    expect(res?.status).toBe(200);

    const request = fetchMock.mock.calls[0]![0] as Request;
    expect(request.url).toBe('https://api/api/v1/users/9?x=1');
    expect(request.method).toBe('GET');
    expect(request.redirect).toBe('manual');
  });

  it('keeps non-JSON bodies as raw text', async () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
    const fetchMock = vi.fn().mockResolvedValue(new Response('plain ok', { status: 200 }));
    getCloudflareContext.mockReturnValue({ env: { API_WORKER: { fetch: fetchMock } } });
    const res = await dispatchViaApiWorker(cfg(), BASE);
    expect(res?.data).toBe('plain ok');
  });

  it('rejects with HttpError on a binding error status, including its response', async () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
    const fetchMock = vi.fn().mockResolvedValue(new Response('{"e":1}', { status: 500 }));
    getCloudflareContext.mockReturnValue({ env: { API_WORKER: { fetch: fetchMock } } });
    await expect(dispatchViaApiWorker(cfg(), BASE)).rejects.toMatchObject({
      code: 'ERR_BAD_RESPONSE',
      response: expect.objectContaining({ status: 500, data: { e: 1 } }),
    });
  });

  it('maps a binding fetch failure to ERR_NETWORK', async () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
    const fetchMock = vi.fn().mockRejectedValue(new Error('binding down'));
    getCloudflareContext.mockReturnValue({ env: { API_WORKER: { fetch: fetchMock } } });
    await expect(dispatchViaApiWorker(cfg(), BASE)).rejects.toMatchObject({
      code: 'ERR_NETWORK',
      message: expect.stringContaining('request failed'),
    });
    const error = await dispatchViaApiWorker(cfg(), BASE).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HttpError);
  });
});
