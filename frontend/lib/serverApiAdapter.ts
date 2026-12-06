/**
 * lib/serverApiAdapter.ts — FIX SSR-BINDING-01 (axios-free, AXIOS-FETCH-02)
 *
 * Server-side (Cloudflare Worker SSR) API calls used to go to an absolute
 * https://marketplat-api.<account>.workers.dev URL. A Worker fetching another
 * Worker on the same *.workers.dev account is blocked (CF error 1042), so every
 * RSC / generateMetadata call failed -> "Minified React error #441" (same
 * digest on every page) and profile pages showing "user not found".
 *
 * This dispatcher routes anonymous GETs through the API_WORKER Service Binding
 * (same path app/api/v1/[...path]/route.ts already uses). Local Node development
 * returns null so the caller uses the normal fetch transport. In an active
 * Cloudflare request, a missing or failing Service Binding is treated as an
 * error: falling back to workers.dev from one Worker to another can trigger
 * Cloudflare error 1042.
 *
 * Contract (AXIOS-FETCH-02): returns a TransportResponse when the request was
 * served through the binding, or null when the caller should fall back to the
 * normal transport. Throws HttpError (ERR_NETWORK) for binding-unavailable /
 * binding-failure inside a Cloudflare context, and for non-2xx binding
 * responses (carrying the response, same as the transport).
 */
import {
  HttpError,
  buildUrl,
  type TransportConfig,
  type TransportResponse,
} from '@/lib/httpTransport';
import { stripIdentityHeaders } from '@/lib/edgeProxy';

type BindingFetcher = { fetch: typeof fetch };
type BindingContext = { contextAvailable: boolean; worker: BindingFetcher | null };

async function getApiWorkerContext(): Promise<BindingContext> {
  if (process.env.NODE_ENV !== 'production') {
    return { contextAvailable: false, worker: null };
  }

  try {
    const { getCloudflareContext } = await import('@opennextjs/cloudflare');
    const env = getCloudflareContext().env as unknown as { API_WORKER?: BindingFetcher };
    return { contextAvailable: true, worker: env.API_WORKER ?? null };
  } catch {
    // A non-Cloudflare Node deployment has no OpenNext request context.
    return { contextAvailable: false, worker: null };
  }
}

function toSegments(fullUrl: string): { segs: string[]; search: string } | null {
  try {
    const full = new URL(fullUrl);
    const marker = '/api/v1/';
    const i = full.pathname.indexOf(marker);
    if (i === -1) return null;
    const segs = full.pathname.slice(i + marker.length).split('/').filter(Boolean);
    return { segs, search: full.search };
  } catch {
    return null;
  }
}

function hasIdentityHeaders(config: TransportConfig): boolean {
  for (const [key, value] of Object.entries(config.headers ?? {})) {
    if (value === undefined) continue;
    const lower = key.toLowerCase();
    if (lower === 'authorization' || lower === 'cookie') return true;
  }
  return false;
}

export async function dispatchViaApiWorker(
  config: TransportConfig,
  baseUrl: string,
): Promise<TransportResponse | null> {
  const method = (config.method ?? 'get').toUpperCase();
  const fullUrl = buildUrl(baseUrl, config.url, config.params);
  const parts = method === 'GET' ? toSegments(fullUrl) : null;

  // FIX SSR-BINDING-02: SSR requests carry no viewer identity, so ANY anonymous
  // GET may use the binding (e.g. GET /users/:id, which is not in edgeProxy's
  // cacheable shapes but must still avoid the blocked workers.dev hop; the API
  // worker passes non-cacheable paths straight through to the backend).
  // A request that does carry credentials keeps the normal path.
  if (!parts || hasIdentityHeaders(config)) return null;

  const bindingContext = await getApiWorkerContext();
  if (!bindingContext.contextAvailable) return null;
  if (!bindingContext.worker) {
    throw new HttpError('API_WORKER service binding is unavailable in Cloudflare runtime', {
      code: 'ERR_NETWORK',
      config,
    });
  }

  let res: Response;
  try {
    const headers = new Headers();
    for (const [key, value] of Object.entries(config.headers ?? {})) {
      if (value !== undefined) headers.set(key, value);
    }
    res = await bindingContext.worker.fetch(
      new Request(`https://api/api/v1/${parts.segs.join('/')}${parts.search}`, {
        method: 'GET',
        headers: stripIdentityHeaders(headers),
        redirect: 'manual',
      }),
    );
  } catch {
    throw new HttpError('API_WORKER service binding request failed', {
      code: 'ERR_NETWORK',
      config,
    });
  }

  const text = await res.text();
  let data: unknown = text;
  try { data = text ? JSON.parse(text) : null; } catch { /* keep raw text */ }

  const headers: Record<string, string> = {};
  res.headers.forEach((v, k) => { headers[k] = v; });

  const response: TransportResponse = {
    data,
    status: res.status,
    statusText: res.statusText,
    headers,
    config,
  };
  if (res.status >= 200 && res.status < 300) return response;
  throw new HttpError(`Request failed with status code ${res.status}`, {
    code: res.status >= 500 ? 'ERR_BAD_RESPONSE' : 'ERR_BAD_REQUEST',
    status: res.status,
    response: {
      status: res.status,
      statusText: res.statusText,
      data,
      headers,
    },
    config,
  });
}
