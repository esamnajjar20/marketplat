/**
 * lib/httpTransport.ts — fetch-based HTTP transport with an
 * axios-instance-compatible facade (AXIOS-FETCH-01).
 *
 * This is the strangler layer for removing axios: it reproduces the
 * exact surface the app's api modules and api/client.ts rely on, so
 * call sites and the interceptor stack migrate without behavior
 * changes:
 *
 * - Verb helpers get/post/put/patch/delete + a callable request()
 *   taking an axios-style config ({ url, method, params, data, headers,
 *   signal, timeout, responseType }).
 * - Responses resolve as { data, status, statusText, headers }.
 * - Failures reject with HttpError, which deliberately carries the
 *   axios compatibility markers the app's error handling checks:
 *   isAxiosError === true (lib/errorParser.ts's isAxiosErrorValue
 *   guard), response.{status,data,headers}, code ERR_CANCELED and
 *   __CANCEL__ === true (axios.isCancel) for aborts/timeouts.
 * - params serialization matches axios's defaults exactly: plain
 *   objects skip null/undefined, arrays serialize as repeated
 *   `key[]=v` entries, Dates as ISO strings, nested objects as JSON;
 *   URLSearchParams (what buildFilterParams returns) is used verbatim.
 * - Body handling matches the axios instance: JSON bodies get
 *   'Content-Type: application/json'; a FormData body leaves
 *   Content-Type unset so the browser emits the multipart boundary
 *   (the BUG-IMG-CONTENTTYPE-01 invariant — the backend's multer
 *   silently sees zero files otherwise).
 * - credentials: 'include' mirrors withCredentials: true.
 * - timeout is enforced via AbortController (axios's timeout abort);
 *   an explicit caller signal still wins independently.
 *
 * What this module intentionally does NOT do (stays in api/client.ts):
 * CSRF attachment, 401 refresh, GET dedup, retry policy, offline queue
 * fallback, session binding. Those are application interceptors, not
 * transport.
 */

export interface TransportConfig {
  url: string;
  method?: string;
  params?: object;
  data?: unknown;
  headers?: Record<string, string | undefined>;
  signal?: AbortSignal | null;
  timeout?: number;
  responseType?: 'json' | 'blob' | 'arraybuffer' | 'text';
}

export interface TransportResponse<T = unknown> {
  data: T;
  status: number;
  statusText: string;
  headers: Record<string, string>;
  /** The config this response belongs to (axios response.config parity —
      api/client.ts's interceptors read response.config.{method,url}). */
  config: TransportConfig;
}

export class HttpError extends Error {
  /** axios compatibility: lib/errorParser.ts's guard requires this. */
  readonly isAxiosError = true;
  readonly code?: string;
  readonly status?: number;
  readonly response?: {
    status: number;
    statusText: string;
    data: unknown;
    headers: Record<string, string>;
  };
  /** axios compatibility: axios.isCancel(error) checks this flag. */
  readonly __CANCEL__?: boolean;
  readonly config?: TransportConfig;

  constructor(
    message: string,
    init: {
      code?: string;
      cancelled?: boolean;
      status?: number;
      response?: HttpError['response'];
      config?: TransportConfig;
    } = {},
  ) {
    super(message);
    this.name = init.cancelled ? 'CanceledError' : 'HttpError';
    this.code = init.code;
    this.status = init.status;
    this.response = init.response;
    this.config = init.config;
    if (init.cancelled) this.__CANCEL__ = true;
  }
}

export function isTransportCancel(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { __CANCEL__?: unknown }).__CANCEL__ === true
  );
}

function serializeParams(params: object): string {
  if (params instanceof URLSearchParams) return params.toString();
  const pairs: string[] = [];
  for (const [key, raw] of Object.entries(params as Record<string, unknown>)) {
    if (raw === null || raw === undefined) continue;
    const append = (k: string, v: unknown) => {
      if (v === null || v === undefined) return;
      const value =
        v instanceof Date
          ? v.toISOString()
          : typeof v === 'object'
            ? JSON.stringify(v)
            : String(v as string | number | boolean);
      pairs.push(`${encodeURIComponent(k)}=${encodeURIComponent(value)}`);
    };
    if (Array.isArray(raw)) {
      // axios default: repeated key[]= entries.
      for (const item of raw) append(`${key}[]`, item);
    } else {
      append(key, raw);
    }
  }
  return pairs.join('&');
}

export function buildUrl(
  baseUrl: string,
  url: string,
  params?: TransportConfig['params'],
): string {
  const full = baseUrl && !/^https?:\/\//i.test(url) ? `${baseUrl}${url}` : url;
  if (!params) return full;
  const query = serializeParams(params);
  if (!query) return full;
  return full.includes('?') ? `${full}&${query}` : `${full}?${query}`;
}

function headersToRecord(headers: Headers): Record<string, string> {
  const record: Record<string, string> = {};
  headers.forEach((value, key) => {
    record[key] = value;
  });
  return record;
}

export function createHttpTransport(baseUrl: string) {
  async function request<T = unknown>(
    config: TransportConfig,
  ): Promise<TransportResponse<T>> {
    const method = (config.method ?? 'get').toUpperCase();
    const headers = new Headers();
    for (const [key, value] of Object.entries(config.headers ?? {})) {
      if (value !== undefined) headers.set(key, value);
    }

    let body: BodyInit | undefined;
    if (config.data !== undefined && config.data !== null) {
      if (typeof FormData !== 'undefined' && config.data instanceof FormData) {
        // Never set Content-Type: the browser adds the multipart boundary.
        headers.delete('Content-Type');
        body = config.data;
      } else if (
        typeof Blob !== 'undefined' && config.data instanceof Blob
      ) {
        body = config.data;
      } else if (typeof config.data === 'string') {
        body = config.data;
      } else {
        if (!headers.has('Content-Type')) {
          headers.set('Content-Type', 'application/json');
        }
        body = JSON.stringify(config.data);
      }
    }

    // Timeout: axios aborts the request and rejects with a cancellation-
    // style error carrying code ERR_CANCELED... actually ECONNABORTED.
    // Callers in this app treat both as cancellations of their own
    // request; keep axios's exact code so timeout-vs-cancel stays
    // distinguishable downstream.
    const controller = new AbortController();
    const callerSignal = config.signal ?? undefined;
    const abortFromCaller = () => controller.abort(callerSignal?.reason);
    if (callerSignal?.aborted) {
      controller.abort(callerSignal.reason);
    } else {
      callerSignal?.addEventListener('abort', abortFromCaller, { once: true });
    }
    let timedOut = false;
    const timer =
      config.timeout && config.timeout > 0
        ? setTimeout(() => {
            timedOut = true;
            controller.abort();
          }, config.timeout)
        : undefined;

    let response: Response;
    try {
      response = await fetch(buildUrl(baseUrl, config.url, config.params), {
        method,
        headers,
        body,
        credentials: 'include',
        signal: controller.signal,
      });
    } catch (cause) {
      if (timer) clearTimeout(timer);
      callerSignal?.removeEventListener('abort', abortFromCaller);
      if (timedOut) {
        throw new HttpError(`timeout of ${config.timeout}ms exceeded`, {
          code: 'ECONNABORTED',
          config,
        });
      }
      if (controller.signal.aborted) {
        throw new HttpError('canceled', {
          code: 'ERR_CANCELED',
          cancelled: true,
          config,
        });
      }
      // Transport-level failure (DNS, offline, CORS): axios surfaces this
      // as an error with no response — isNetworkFailure() downstream
      // keys on exactly that shape.
      throw new HttpError('Network Error', { code: 'ERR_NETWORK', config });
    } finally {
      if (timer) clearTimeout(timer);
      callerSignal?.removeEventListener('abort', abortFromCaller);
    }

    const responseHeaders = headersToRecord(response.headers);
    const responseType = config.responseType ?? 'json';
    let data: unknown;
    try {
      if (responseType === 'blob') {
        data = await response.blob();
      } else if (responseType === 'arraybuffer') {
        data = await response.arrayBuffer();
      } else if (responseType === 'text') {
        data = await response.text();
      } else {
        const text = await response.text();
        data = text ? JSON.parse(text) : undefined;
      }
    } catch (cause) {
      if (controller.signal.aborted) {
        throw new HttpError('canceled', {
          code: 'ERR_CANCELED',
          cancelled: true,
          config,
        });
      }
      throw new HttpError(
        cause instanceof Error ? cause.message : 'Failed to read response body',
        { code: 'ERR_BAD_RESPONSE', config },
      );
    }

    if (!response.ok) {
      throw new HttpError(`Request failed with status code ${response.status}`, {
        code: response.status >= 500 ? 'ERR_BAD_RESPONSE' : 'ERR_BAD_REQUEST',
        status: response.status,
        response: {
          status: response.status,
          statusText: response.statusText,
          data,
          headers: responseHeaders,
        },
        config,
      });
    }

    return {
      data: data as T,
      status: response.status,
      statusText: response.statusText,
      headers: responseHeaders,
      config,
    };
  }

  const facade = {
    request,
    get: <T = unknown>(url: string, config: Omit<TransportConfig, 'url' | 'method'> = {}) =>
      request<T>({ ...config, url, method: 'get' }),
    delete: <T = unknown>(url: string, config: Omit<TransportConfig, 'url' | 'method'> = {}) =>
      request<T>({ ...config, url, method: 'delete' }),
    post: <T = unknown>(url: string, data?: unknown, config: Omit<TransportConfig, 'url' | 'method' | 'data'> = {}) =>
      request<T>({ ...config, url, method: 'post', data }),
    put: <T = unknown>(url: string, data?: unknown, config: Omit<TransportConfig, 'url' | 'method' | 'data'> = {}) =>
      request<T>({ ...config, url, method: 'put', data }),
    patch: <T = unknown>(url: string, data?: unknown, config: Omit<TransportConfig, 'url' | 'method' | 'data'> = {}) =>
      request<T>({ ...config, url, method: 'patch', data }),
  };
  return facade;
}

export type HttpTransport = ReturnType<typeof createHttpTransport>;
