/**
 * __tests__/unit/lib/serverApiAdapter.test.ts
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AxiosError, type InternalAxiosRequestConfig } from 'axios';

const fallbackAdapter = vi.hoisted(() => vi.fn());
const getCloudflareContext = vi.hoisted(() => vi.fn());
const stripIdentityHeaders = vi.hoisted(() => vi.fn((h: Headers) => h));

vi.mock('axios', async (importOriginal) => {
  const actual = await importOriginal<typeof import('axios')>();
  return {
    ...actual,
    default: {
      ...actual.default,
      getAdapter: vi.fn(() => fallbackAdapter),
      getUri: vi.fn((config: { url?: string }) => config.url ?? ''),
    },
  };
});
vi.mock('@opennextjs/cloudflare', () => ({ getCloudflareContext }));
vi.mock('@/lib/edgeProxy', () => ({ stripIdentityHeaders }));

import { serverApiAdapter } from '@/lib/serverApiAdapter';

const cfg = (over: Partial<InternalAxiosRequestConfig> = {}): InternalAxiosRequestConfig =>
  ({
    url: 'https://marketplat-api.workers.dev/api/v1/users/9?x=1',
    method: 'get',
    headers: { get: () => null },
    ...over,
  }) as unknown as InternalAxiosRequestConfig;

describe('serverApiAdapter', () => {
  const originalEnv = process.env.NODE_ENV;

  beforeEach(() => {
    vi.clearAllMocks();
    fallbackAdapter.mockResolvedValue({ data: 'fallback' });
  });
  afterEach(() => {
    process.env.NODE_ENV = originalEnv;
  });

  it('uses the normal axios adapter outside production', async () => {
    process.env.NODE_ENV = 'development';
    const config = cfg();
    await serverApiAdapter(config);
    expect(fallbackAdapter).toHaveBeenCalledWith(config);
  });

  it('keeps credentialed requests on the normal path even in production', async () => {
    process.env.NODE_ENV = 'production';
    getCloudflareContext.mockReturnValue({ env: { API_WORKER: { fetch: vi.fn() } } });
    const config = cfg({ headers: { get: (k: string) => (k === 'Authorization' ? 'Bearer x' : null) } });
    await serverApiAdapter(config as never);
    expect(fallbackAdapter).toHaveBeenCalled();
  });

  it('keeps non-GET methods on the normal path', async () => {
    process.env.NODE_ENV = 'production';
    const config = cfg({ method: 'post' });
    await serverApiAdapter(config);
    expect(fallbackAdapter).toHaveBeenCalled();
  });

  it('falls back when the URL has no /api/v1/ marker', async () => {
    process.env.NODE_ENV = 'production';
    const config = cfg({ url: 'https://example.com/health' });
    await serverApiAdapter(config);
    expect(fallbackAdapter).toHaveBeenCalled();
  });

  it('falls back when no Cloudflare request context exists (plain Node deploy)', async () => {
    process.env.NODE_ENV = 'production';
    getCloudflareContext.mockImplementation(() => {
      throw new Error('no context');
    });
    const config = cfg();
    await serverApiAdapter(config);
    expect(fallbackAdapter).toHaveBeenCalled();
  });

  it('throws ERR_NETWORK when the binding is missing inside Cloudflare (never hops to workers.dev)', async () => {
    process.env.NODE_ENV = 'production';
    getCloudflareContext.mockReturnValue({ env: {} });
    await expect(serverApiAdapter(cfg())).rejects.toMatchObject({
      code: AxiosError.ERR_NETWORK,
      message: expect.stringContaining('API_WORKER'),
    });
    expect(fallbackAdapter).not.toHaveBeenCalled();
  });

  it('proxies anonymous GETs through the service binding and parses JSON', async () => {
    process.env.NODE_ENV = 'production';
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: 9 }), { status: 200, headers: { 'content-type': 'application/json' } }),
    );
    getCloudflareContext.mockReturnValue({ env: { API_WORKER: { fetch: fetchMock } } });

    const res = await serverApiAdapter(cfg());
    expect(res.data).toEqual({ id: 9 });
    expect(res.status).toBe(200);

    const request = fetchMock.mock.calls[0]![0] as Request;
    expect(request.url).toBe('https://api/api/v1/users/9?x=1');
    expect(request.method).toBe('GET');
    expect(request.redirect).toBe('manual');
  });

  it('keeps non-JSON bodies as raw text and honors validateStatus', async () => {
    process.env.NODE_ENV = 'production';
    const fetchMock = vi.fn().mockResolvedValue(new Response('plain ok', { status: 200 }));
    getCloudflareContext.mockReturnValue({ env: { API_WORKER: { fetch: fetchMock } } });
    const res = await serverApiAdapter(cfg());
    expect(res.data).toBe('plain ok');
  });

  it('rejects with AxiosError on a binding error status, including its response', async () => {
    process.env.NODE_ENV = 'production';
    const fetchMock = vi.fn().mockResolvedValue(new Response('{"e":1}', { status: 500 }));
    getCloudflareContext.mockReturnValue({ env: { API_WORKER: { fetch: fetchMock } } });
    await expect(serverApiAdapter(cfg())).rejects.toMatchObject({
      code: AxiosError.ERR_BAD_RESPONSE,
      response: expect.objectContaining({ status: 500, data: { e: 1 } }),
    });
  });

  it('maps a binding fetch failure to ERR_NETWORK', async () => {
    process.env.NODE_ENV = 'production';
    const fetchMock = vi.fn().mockRejectedValue(new Error('binding down'));
    getCloudflareContext.mockReturnValue({ env: { API_WORKER: { fetch: fetchMock } } });
    await expect(serverApiAdapter(cfg())).rejects.toMatchObject({
      code: AxiosError.ERR_NETWORK,
      message: expect.stringContaining('request failed'),
    });
  });
});
