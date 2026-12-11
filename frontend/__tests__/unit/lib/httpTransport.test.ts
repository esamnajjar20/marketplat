/**
 * __tests__/unit/lib/httpTransport.test.ts
 *
 * AXIOS-FETCH-01: pins the axios-compatibility contract of the fetch
 * transport BEFORE api/client.ts migrates onto it. Every assertion
 * here is a behavior the interceptor stack or an api module relies on
 * today: response shape, axios-style error markers (isAxiosError,
 * response.{status,data}, __CANCEL__), params serialization identical
 * to axios defaults, FormData without a manual Content-Type
 * (BUG-IMG-CONTENTTYPE-01), timeout vs caller-abort codes, and
 * errorParser compatibility end to end.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  createHttpTransport,
  buildUrl,
  HttpError,
  isTransportCancel,
} from '@/lib/httpTransport';
import { parseApiError } from '@/lib/errorParser';

const BASE = 'https://api.test/v1';

function jsonResponse(
  body: unknown,
  init: { status?: number; statusText?: string; headers?: Record<string, string> } = {},
): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status: init.status ?? 200,
    statusText: init.statusText ?? 'OK',
    headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) },
  });
}

describe('httpTransport', () => {
  beforeEach(() => {
    vi.useRealTimers();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('serializes plain-object params the way axios does (arrays as key[], skip null/undefined, Date ISO, nested JSON)', () => {
    const url = buildUrl(BASE, '/ads', {
      a: 1,
      b: 'x y',
      skip: undefined,
      none: null,
      tags: ['t1', 't2'],
      when: new Date('2026-01-02T03:04:05.000Z'),
      nested: { k: 'v' },
    } as never);
    expect(url).toBe(
      `${BASE}/ads?a=1&b=x%20y&tags%5B%5D=t1&tags%5B%5D=t2&when=2026-01-02T03%3A04%3A05.000Z&nested=${encodeURIComponent('{"k":"v"}')}`,
    );
  });

  it('passes URLSearchParams through verbatim and merges with an existing query string', () => {
    const params = new URLSearchParams();
    params.set('q', 'هاتف');
    params.set('page', '2');
    expect(buildUrl(BASE, '/ads?city=gaza', params)).toBe(
      `${BASE}/ads?city=gaza&q=${encodeURIComponent('هاتف')}&page=2`,
    );
  });

  it('leaves absolute URLs untouched by the base URL', () => {
    expect(buildUrl(BASE, 'https://other.test/x', undefined)).toBe('https://other.test/x');
  });

  it('resolves 2xx JSON as { data, status, headers } and sends credentials + JSON content type', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);
    const transport = createHttpTransport(BASE);
    const res = await transport.get<{ ok: boolean }>('/ads');
    expect(res.data).toEqual({ ok: true });
    expect(res.status).toBe(200);
    const [calledUrl, init] = fetchMock.mock.calls[0]!;
    expect(calledUrl).toBe(`${BASE}/ads`);
    expect(init.credentials).toBe('include');
    expect(init.method).toBe('GET');
  });

  it('sets application/json for object bodies and preserves explicit headers', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);
    const transport = createHttpTransport(BASE);
    await transport.post('/ads', { title: 'x' }, { headers: { 'X-Test': '1', 'X-Skip': undefined } });
    const init = fetchMock.mock.calls[0]![1] as RequestInit;
    const headers = init.headers as Headers;
    expect(headers.get('Content-Type')).toBe('application/json');
    expect(headers.get('X-Test')).toBe('1');
    expect(headers.get('X-Skip')).toBeNull();
    expect(init.body).toBe(JSON.stringify({ title: 'x' }));
  });

  it('never sets Content-Type for FormData bodies (BUG-IMG-CONTENTTYPE-01)', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);
    const transport = createHttpTransport(BASE);
    const form = new FormData();
    form.append('images', new Blob(['x'], { type: 'image/webp' }), 'x.webp');
    await transport.post('/ads', form, { headers: { 'Content-Type': 'application/json' } });
    const init = fetchMock.mock.calls[0]![1] as RequestInit;
    expect((init.headers as Headers).get('Content-Type')).toBeNull();
    expect(init.body).toBe(form);
  });

  it('rejects non-2xx with an axios-shaped error carrying status, body and headers', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({ message: 'غير مصرح', code: 'FORBIDDEN' }, { status: 403, statusText: 'Forbidden' }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const transport = createHttpTransport(BASE);
    const error = await transport.get('/admin').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HttpError);
    const httpError = error as HttpError;
    expect(httpError.isAxiosError).toBe(true);
    expect(httpError.response?.status).toBe(403);
    expect((httpError.response?.data as { code: string }).code).toBe('FORBIDDEN');
    expect(httpError.code).toBe('ERR_BAD_REQUEST');
    expect(isTransportCancel(httpError)).toBe(false);
  });

  it('rejects 5xx with ERR_BAD_RESPONSE', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({}, { status: 503 })));
    const transport = createHttpTransport(BASE);
    const error = (await transport.get('/x').catch((e: unknown) => e)) as HttpError;
    expect(error.code).toBe('ERR_BAD_RESPONSE');
    expect(error.response?.status).toBe(503);
  });

  it('preserves gateway status when the error body is HTML', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<html>Unavailable</html>', { status: 503 })));
    await expect(createHttpTransport(BASE).get('/x')).rejects.toMatchObject({
      code: 'ERR_BAD_RESPONSE', response: { status: 503, data: undefined },
    });
  });

  it('surfaces transport failures as ERR_NETWORK with no response (isNetworkFailure shape)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));
    const transport = createHttpTransport(BASE);
    const error = (await transport.get('/x').catch((e: unknown) => e)) as HttpError;
    expect(error.code).toBe('ERR_NETWORK');
    expect(error.response).toBeUndefined();
  });

  it('aborts on timeout with ECONNABORTED', async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener('abort', () =>
              reject(new DOMException('The operation was aborted', 'AbortError')),
            );
          }),
      ),
    );
    const transport = createHttpTransport(BASE);
    const pending = transport.get('/slow', { timeout: 1000 }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(1100);
    const error = (await pending) as HttpError;
    expect(error.code).toBe('ECONNABORTED');
  });

  it('caller abort rejects as a cancellation (ERR_CANCELED + __CANCEL__)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener('abort', () =>
              reject(new DOMException('The operation was aborted', 'AbortError')),
            );
          }),
      ),
    );
    const transport = createHttpTransport(BASE);
    const caller = new AbortController();
    const pending = transport.get('/x', { signal: caller.signal }).catch((e: unknown) => e);
    caller.abort();
    const error = (await pending) as HttpError;
    expect(error.code).toBe('ERR_CANCELED');
    expect(isTransportCancel(error)).toBe(true);
    expect(error.name).toBe('CanceledError');
  });

  it('returns blobs for responseType blob', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('csv,data', { status: 200 })));
    const transport = createHttpTransport(BASE);
    const res = await transport.get<Blob>('/export.csv', { responseType: 'blob' });
    // Note: no instanceof check — Response.blob() in the test env comes
    // from a different Blob realm than jsdom's global.
    const data = res.data as Blob;
    expect(typeof data.text).toBe('function');
    expect(await data.text()).toBe('csv,data');
  });

  it('parseApiError reads a backend message from an HttpError (errorParser compatibility)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(jsonResponse({ message: 'الرسالة من الخادم' }, { status: 400 })),
    );
    const transport = createHttpTransport(BASE);
    const error = await transport.post('/ads', {}).catch((e: unknown) => e);
    expect(parseApiError(error).message).toBe('الرسالة من الخادم');
  });

  it('supports the callable request(config) form used by client.ts retries', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ ok: 1 }));
    vi.stubGlobal('fetch', fetchMock);
    const transport = createHttpTransport(BASE);
    const res = await transport.request<{ ok: number }>({ url: '/ads', method: 'get', params: { page: 3 } });
    expect(res.data).toEqual({ ok: 1 });
    expect(fetchMock.mock.calls[0]![0]).toBe(`${BASE}/ads?page=3`);
  });
});
