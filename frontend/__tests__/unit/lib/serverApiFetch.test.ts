import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchServerApi, isNextProductionBuild, isPublicAccountBlockedError, ServerApiHttpError } from '@/lib/server/serverApiFetch';
import { getPublicApiCacheTags } from '@/lib/server/serverCacheTags';

const mocks = vi.hoisted(() => ({
  unstableCache: vi.fn((
    fn: (...args: unknown[]) => unknown,
    _keyParts?: string[],
    _options?: { revalidate?: number; tags?: string[] },
  ) => fn),
  getCloudflareContext: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ unstable_cache: mocks.unstableCache }));
vi.mock('@opennextjs/cloudflare', () => ({ getCloudflareContext: mocks.getCloudflareContext }));

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('fetchServerApi', () => {
  beforeEach(() => {
    vi.stubEnv('NODE_ENV', 'test');
    mocks.unstableCache.mockClear();
    mocks.getCloudflareContext.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('detects the production build phase so optional SSR seeds can be skipped', () => {
    vi.stubEnv('NEXT_PHASE', 'phase-production-build');
    expect(isNextProductionBuild()).toBe(true);

    vi.stubEnv('NEXT_PHASE', 'phase-production-server');
    expect(isNextProductionBuild()).toBe(false);
  });

  it('reads public API data using the unified transport and its registered tags', async () => {
    const responseBody = { success: true, message: 'ok', data: [{ id: 'c1' }] };
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(responseBody));
    vi.stubGlobal('fetch', fetchMock);

    const result = await fetchServerApi<{ id: string }[]>('/categories', {
      mode: 'public',
      revalidateSeconds: 300,
      tags: getPublicApiCacheTags('/categories'),
    });

    expect(result.data).toEqual([{ id: 'c1' }]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('/api/v1/categories');
    // Persistence is provided by unstable_cache, not browser/shared HTTP cache.
    expect(init.cache).toBe('no-store');
    expect((init.headers as Record<string, string>).accept).toBe('application/json');
  });

  it('attaches the requested revalidation period and invalidation tags to Next Data Cache', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      jsonResponse({ success: true, message: 'ok', data: [] }),
    ));

    await fetchServerApi('/categories', {
      mode: 'public',
      revalidateSeconds: 300,
      tags: getPublicApiCacheTags('/categories'),
    });

    expect(mocks.unstableCache).toHaveBeenCalledTimes(1);
    const options = mocks.unstableCache.mock.calls[0][2];
    expect(options).toMatchObject({ revalidate: 300, tags: ['route:categories', 'api'] });
  });

  it('uses the Cloudflare API_WORKER Service Binding in production SSR', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const bindingFetch = vi.fn(async (_request: Request) =>
      jsonResponse({ success: true, message: 'ok', data: [{ id: 'bound' }] }),
    );
    mocks.getCloudflareContext.mockReturnValue({ env: { API_WORKER: { fetch: bindingFetch } } });
    const originFetch = vi.fn();
    vi.stubGlobal('fetch', originFetch);

    const result = await fetchServerApi<{ id: string }[]>('/categories', {
      mode: 'public',
      revalidateSeconds: 300,
      tags: getPublicApiCacheTags('/categories'),
    });

    expect(result.data).toEqual([{ id: 'bound' }]);
    expect(bindingFetch).toHaveBeenCalledTimes(1);
    const request = bindingFetch.mock.calls[0][0] as Request;
    expect(request.url).toBe('https://api/api/v1/categories');
    expect(originFetch).not.toHaveBeenCalled();
  });

  it('fails closed when Cloudflare production has no API_WORKER binding', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    mocks.getCloudflareContext.mockReturnValue({ env: {} });
    const originFetch = vi.fn();
    vi.stubGlobal('fetch', originFetch);

    await expect(fetchServerApi('/categories', {
      mode: 'no-store',
    })).rejects.toThrow('فشل الاتصال بالخادم');
    expect(originFetch).not.toHaveBeenCalled();
  });

  it('does not allow a private endpoint to opt into public caching', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(fetchServerApi('/users/me', {
      mode: 'public',
      revalidateSeconds: 60,
      tags: ['api'],
    })).rejects.toThrow('No public Next cache policy is registered for API path');

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects an unregistered public path rather than caching it without an invalidation policy', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(fetchServerApi('/recommendations', {
      mode: 'public',
      revalidateSeconds: 60,
      tags: ['api'],
    })).rejects.toThrow('No public Next cache policy');

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keeps no-store reads available without requiring public tags', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      jsonResponse({ success: true, message: 'ok', data: { id: 'ad-1' } }),
    ));

    const result = await fetchServerApi<{ id: string }>('/ads/ad-1', { mode: 'no-store' });
    expect(result.data).toEqual({ id: 'ad-1' });
  });

  it('rejects an invalid API response envelope', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ data: [] })));

    await expect(fetchServerApi('/categories', {
      mode: 'public',
      revalidateSeconds: 300,
      tags: getPublicApiCacheTags('/categories'),
    })).rejects.toThrow('استجابة الخادم غير صالحة');
  });

  it('preserves PUBLIC_ACCOUNT_BLOCKED from the API error envelope for SSR routes', async () => {
    const errorBody = {
      success: false,
      message: 'This account is blocked or unavailable.',
      statusCode: 403,
      code: 'PUBLIC_ACCOUNT_BLOCKED',
    };
    const response = jsonResponse(errorBody, 403);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));

    const error = await fetchServerApi('/users/blocked-user', { mode: 'no-store' }).catch((value) => value);

    expect(error).toBeInstanceOf(ServerApiHttpError);
    expect(error).toMatchObject({ statusCode: 403, status: 403, code: 'PUBLIC_ACCOUNT_BLOCKED' });
    expect(isPublicAccountBlockedError(error)).toBe(true);
    // Parsing the clone must not consume the original response body.
    await expect(response.json()).resolves.toEqual(errorBody);
  });

  it('does not classify a generic HTTP 403 as a blocked account', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({
      success: false,
      message: 'Forbidden',
      statusCode: 403,
      code: 'FORBIDDEN',
    }, 403)));

    const error = await fetchServerApi('/users/private-resource', { mode: 'no-store' }).catch((value) => value);

    expect(error).toBeInstanceOf(ServerApiHttpError);
    expect(error).toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
    expect(isPublicAccountBlockedError(error)).toBe(false);
  });

  it('does not classify PUBLIC_ACCOUNT_BLOCKED returned with a non-403 status', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({
      success: false,
      message: 'Upstream error',
      statusCode: 503,
      code: 'PUBLIC_ACCOUNT_BLOCKED',
    }, 503)));

    const error = await fetchServerApi('/users/blocked-user', { mode: 'no-store' }).catch((value) => value);

    expect(error).toBeInstanceOf(ServerApiHttpError);
    expect(error).toMatchObject({ statusCode: 503, code: 'PUBLIC_ACCOUNT_BLOCKED' });
    expect(isPublicAccountBlockedError(error)).toBe(false);
  });

  it('keeps status-only classification for non-JSON proxy errors', async () => {
    const response = new Response('<html>upstream unavailable</html>', {
      status: 403,
      headers: { 'content-type': 'text/html' },
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));

    const error = await fetchServerApi('/users/blocked-user', { mode: 'no-store' }).catch((value) => value);

    expect(error).toBeInstanceOf(ServerApiHttpError);
    expect(error).toMatchObject({ statusCode: 403, status: 403 });
    expect((error as ServerApiHttpError).code).toBeUndefined();
    expect(isPublicAccountBlockedError(error)).toBe(false);
    await expect(response.text()).resolves.toContain('upstream unavailable');
  });

  it('preserves HTTP 404 status so public detail pages can render not-found states', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ success: false, message: 'not found' }, 404)));

    const error = await fetchServerApi('/service-listings/missing', { mode: 'no-store' }).catch((value) => value);

    expect(error).toBeInstanceOf(ServerApiHttpError);
    expect(error).toMatchObject({ statusCode: 404, status: 404 });
  });

  it('preserves server failures instead of converting them into missing-resource errors', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ success: false, message: 'unavailable' }, 503)));

    const error = await fetchServerApi('/service-providers/provider-1', { mode: 'no-store' }).catch((value) => value);

    expect(error).toBeInstanceOf(ServerApiHttpError);
    expect(error).toMatchObject({ statusCode: 503, status: 503 });
  });

  describe('Invalid JSON diagnostics', () => {
    async function failWith(response: Response) {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const error = await fetchServerApi('/products?limit=10', { mode: 'no-store' }).catch((value) => value);
      const line = errorSpy.mock.calls.map((call) => String(call[0])).find((text) => text.includes('Invalid JSON')) ?? '';
      return { error, line };
    }

    it('logs status/content-type/kind for an empty 2xx body', async () => {
      const { error, line } = await failWith(new Response('', { status: 200, headers: { 'content-type': 'application/json' } }));
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe('استجابة الخادم غير صالحة');
      expect(line).toContain('/products');
      expect(line).toContain('status=200');
      expect(line).toContain('content-type=application/json');
      expect(line).toContain('kind=empty');
      expect(line).toContain('bodyChars=0');
    });

    it('extracts a Cloudflare error code without logging arbitrary HTML content', async () => {
      const html = '<html><body>error code: 1042<br>user@example.com</body></html>';
      const { line } = await failWith(new Response(html, { status: 200, headers: { 'content-type': 'text/html' } }));
      expect(line).toContain('kind=non-json-text');
      expect(line).toContain('upstreamErrorCode=1042');
      expect(line).not.toContain('user@example.com');
      expect(line).not.toContain('preview=');
    });

    it('never logs the content of a truncated JSON body (could hold private data)', async () => {
      const { line } = await failWith(new Response('{"success":true,"data":{"email":"secret@example.com"', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }));
      expect(line).toContain('kind=truncated-or-malformed-json');
      expect(line).not.toContain('secret@example.com');
      expect(line).not.toContain('preview=');
    });
  });
});
