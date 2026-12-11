/**
 * Axios client singleton.
 *
 * FIX AUTH-01: Access token read from auth store on every request.
 * FIX AUTH-02: Silent refresh with request queue to prevent race conditions.
 * FIX NEXT15-01: Replaced require() with ES module imports.
 *   require() breaks TypeScript path alias resolution (@/*) and is incompatible
 *   with Next.js 15 module bundler resolution. Dynamic imports with await are
 *   used instead to break the circular dependency: client ↔ auth.store ↔ client.
 *
 * Circular dependency chain:
 *   auth.api.ts → client.ts → auth.store.ts  (store doesn't import client — OK)
 *   client.ts → auth.api.ts (only inside catch block — lazy, not at module load)
 *
 * Resolution: import auth.store at module level (it doesn't import client).
 *             import auth.api lazily inside the interceptor catch block.
 *
 * PROD-FIX-15: withCredentials flipped to true — refreshToken is now an
 * httpOnly cookie the backend sets (see backend-v9's
 * shared/utils/authCookies.ts), not a value read from the auth store /
 * localStorage. Without withCredentials:true, the browser would never
 * attach that cookie to cross-origin requests (the frontend and
 * backend run on different origins/ports even in local dev), and the
 * backend would never see it on /auth/refresh or set it in the first
 * place on login/register (a Set-Cookie response header is also
 * ignored by the browser for a fetch/XHR that didn't opt into
 * credentials). Every state-changing request also gets an
 * X-CSRF-Token header — see getCsrfToken()'s own comment for why that
 * is the necessary other half of moving to a cookie-based refresh flow.
 */
// DEPRECATED: This file re-exports fetchClient for backward compatibility.
// Migrate all imports to: import { ... } from '@/lib/fetchClient'
import { recordRequestFailure, recordRequestTiming, recordRequestSuccess } from '@/lib/connectionQuality';
import { getNetworkPolicy } from '@/lib/networkPolicy';
import { computeUploadTimeoutMs, formDataFileBytes } from '@/lib/uploadTimeout';
// AXIOS-FETCH-02: the transport is now lib/httpTransport.ts (fetch) with an
// axios-compatible facade. HttpError carries the axios markers the app
// checks (isAxiosError, response.{status,data,headers}, __CANCEL__).
import {
  createHttpTransport,
  buildUrl,
  HttpError,
  isTransportCancel,
  type TransportConfig,
  type TransportResponse,
} from '@/lib/httpTransport';
import { useAuthStore }  from '@/store/auth.store';
import { parseApiError } from '@/lib/errorParser';
import { API_BASE_URL }  from '@/lib/constants';
import { dispatchViaApiWorker } from '@/lib/serverApiAdapter';
import { setCookie, deleteCookie, cookieMaxAgeFromExpiresIn, SESSION_HINT_COOKIE_MAX_AGE } from '@/lib/cookies';
import { getCsrfToken } from '@/lib/csrf';
import { isDefiniteSessionRejection } from '@/lib/authRestoreError';
import { hasPendingServerLogout } from '@/lib/pendingServerLogout';
import { QUEUE_UPDATED_EVENT } from '@/lib/offlineQueueEvents';
import { clearSensitiveLocalData, getSessionCleanupVersion } from '@/lib/authCleanup';
import { registerSessionRequest } from '@/lib/sessionRequestRegistry';
// PERF-BUNDLE-CLIENT-01: offlineQueue (~33 KB مصدر) يُحمَّل عند أول فشل شبكة فقط
// (انظر مسار queueFallbackEligible أدناه) بدل أن يدخل الحزمة الأولى لكل route.
import { OFFLINE_OP_ID_HEADER, newOfflineOperationId } from '@/lib/offlineOperationId';
import { recordRequestErrorCode, recordRequestRetry, recordRequestStarted } from '@/lib/networkObservability';
import { isNetworkFailure } from '@/lib/networkErrors';
import { getQueryClient } from '@/lib/queryClient';
import {
  getMaxAutoRetries,
  getRetryDelayMs,
  isColdStartStatus,
  isRetryableHttpStatus,
  isSafeHttpMethod,
  parseRetryAfterMs,
} from '@/lib/retryPolicy';
import { isDeviceOffline } from '@/lib/offlineError';
import {
  allowBackendRequest,
  isBackendWarmupSuspected,
  recordBackendSettled,
} from '@/lib/backendCircuit';

export type BatchGetRequest = {
  url: string;
  params?: Record<string, unknown>;
};

const NETWORK_RETRY_MARKER = '_networkRetryCount';

function parseForRequest(error: unknown, config?: ApiRequestConfig) {
  const parsed = parseApiError(error);
  const retryCount = Number(config?.[NETWORK_RETRY_MARKER] ?? 0);
  return retryCount > 0 ? { ...parsed, networkRetryCount: retryCount } : parsed;
}

function supportsOfflineOperationId(method: string, url: string): boolean {
  if (method !== 'post') return false;
  const path = url.split('?')[0] ?? url;
  return (
    /^\/ads$/.test(path) ||
    /^\/products$/.test(path) ||
    /^\/service-listings$/.test(path) ||
    // These create endpoints enforce X-Offline-Op-Id in the backend.
    // Keep them in this boundary allowlist so callers that do not pass an
    // explicit id still get one stable key on the Axios config/replay path.
    /^\/requests$/.test(path) ||
    /^\/service-requests$/.test(path) ||
    /^\/sales$/.test(path) ||
    /^\/conversations\/[^/]+\/messages(?:\/(?:image|file|audio))?$/.test(path)
  );
}

export type BatchGetResponse<T = unknown> = {
  data: T;
  status: number;
};

type ApiClientWithBatchGet = ApiClientFacade & {
  batchGet<T = unknown>(requests: BatchGetRequest[]): Promise<BatchGetResponse<T>[]>;
};

/**
 * AXIOS-FETCH-02: axios-style config carried through the pipeline. The
 * request/response interceptor bodies below mutate and replay this object
 * exactly as they did under axios — plain headers, no AxiosHeaders.
 */
export type ApiRequestConfig = Omit<TransportConfig, 'url' | 'headers'> & {
  url?: string;
  headers?: Record<string, string | undefined>;
  _retry?: boolean;
  skipServerErrorRetry?: boolean;
  metadata?: { start: number };
  [NETWORK_RETRY_MARKER]?: number;
  __sessionCleanupVersion?: number;
  __sessionUserId?: string | null;
  __sessionAbortCleanup?: () => void;
  /** Test seam (axios adapter parity): observe/replace the post-interceptor
   * dispatch. Unit tests in __tests__/unit/api/client.test.ts use it to
   * capture the prepared config (timeouts, FormData header handling). */
  adapter?: (config: ApiRequestConfig) => Promise<TransportResponse>;
};

export type ApiResponseWithConfig<T = any> = Omit<TransportResponse<T>, 'config'> & { config: ApiRequestConfig };

type ApiClientFacade = {
  <T = any>(config: ApiRequestConfig): Promise<ApiResponseWithConfig<T>>;
  request<T = any>(config: ApiRequestConfig): Promise<ApiResponseWithConfig<T>>;
  get<T = any>(url: string, config?: Partial<ApiRequestConfig>): Promise<ApiResponseWithConfig<T>>;
  delete<T = any>(url: string, config?: Partial<ApiRequestConfig>): Promise<ApiResponseWithConfig<T>>;
  post<T = any>(url: string, data?: unknown, config?: Partial<ApiRequestConfig>): Promise<ApiResponseWithConfig<T>>;
  put<T = any>(url: string, data?: unknown, config?: Partial<ApiRequestConfig>): Promise<ApiResponseWithConfig<T>>;
  patch<T = any>(url: string, data?: unknown, config?: Partial<ApiRequestConfig>): Promise<ApiResponseWithConfig<T>>;
  getUri(config: ApiRequestConfig): string;
};

const transport = createHttpTransport(API_BASE_URL);

/** FIX SSR-BINDING-01: on the server, route anonymous GETs through the
 * API_WORKER Service Binding; everything else uses the fetch transport. */
async function dispatchRaw(config: ApiRequestConfig): Promise<TransportResponse> {
  if (config.adapter) return config.adapter(config);
  if (typeof window === 'undefined') {
    const viaBinding = await dispatchViaApiWorker(config as TransportConfig, API_BASE_URL);
    if (viaBinding) return viaBinding;
  }
  return transport.request(config as TransportConfig);
}

/** RESILIENCE-CIRCUIT-01: marker attached to fail-fast rejections produced
 * while the backend circuit breaker is open, so parseApiError can word the
 * message as "backend busy" and the retry policy knows not to auto-retry
 * (retrying a fail-fast rejection would defeat the breaker). */
type CircuitOpenError = HttpError & { circuitOpen?: boolean };

/** The full pipeline: request interceptor -> dispatch -> response handlers.
 * Replays (`apiClient(original)` inside the 401/refresh flow) re-enter here,
 * re-running the request interceptor exactly as axios re-ran its request
 * interceptors on a re-dispatched config. */
async function dispatchWithInterceptors<T>(config: ApiRequestConfig): Promise<ApiResponseWithConfig<T>> {
  // RESILIENCE-CIRCUIT-01: when the backend is known to be down/warming,
  // fail fast instead of piling another 20–32s hanging request onto it.
  // The rejection is network-shaped (no response, ERR_NETWORK) so every
  // downstream path treats it exactly like a connectivity failure: safe
  // reads surface the "backend busy" message via parseApiError, and the
  // offline mutation fallback below still queues writes locally. Test
  // adapters bypass the gate so unit tests keep full control. In offline
  // mode, let the worker serve cached reads or handle outbox writes.
  const trackBackend = typeof window !== 'undefined' && !config.adapter && !isDeviceOffline();
  const permit = trackBackend ? allowBackendRequest() : true;
  if (permit === false) {
    const circuitError: CircuitOpenError = new HttpError(
      'Backend unavailable — circuit open, failing fast',
      { code: 'ERR_NETWORK', config: config as TransportConfig },
    );
    circuitError.circuitOpen = true;
    return handleRejected(circuitError, config) as unknown as Promise<ApiResponseWithConfig<T>>;
  }
  const probe = typeof permit === 'symbol' ? permit : undefined;
  let prepared = config;
  try {
    prepared = prepareRequest(config);
    const response = await dispatchRaw(prepared);
    // A cached/queued worker response does not prove the origin is awake.
    if (trackBackend) {
      const workerFallback = response.headers['x-sw-cached-at'] ||
        (response.status === 202 && (response.data as { queued?: boolean } | undefined)?.queued);
      recordBackendSettled(workerFallback ? {} : null, probe);
    }
    return handleFulfilled({ ...response, config: prepared }) as Promise<ApiResponseWithConfig<T>>;
  } catch (error) {
    if (trackBackend) recordBackendSettled(error, probe);
    return handleRejected(error as HttpError, prepared) as unknown as Promise<ApiResponseWithConfig<T>>;
  }
}

export const apiClient = Object.assign(
  <T,>(config: ApiRequestConfig) => dispatchWithInterceptors<T>(config),
  {
    request: <T,>(config: ApiRequestConfig) => dispatchWithInterceptors<T>(config),
    get: <T,>(url: string, config: Partial<ApiRequestConfig> = {}) =>
      dispatchWithInterceptors<T>({ ...config, headers: { ...(config.headers ?? {}) }, url, method: 'get' }),
    delete: <T,>(url: string, config: Partial<ApiRequestConfig> = {}) =>
      dispatchWithInterceptors<T>({ ...config, headers: { ...(config.headers ?? {}) }, url, method: 'delete' }),
    post: <T,>(url: string, data?: unknown, config: Partial<ApiRequestConfig> = {}) =>
      dispatchWithInterceptors<T>({ ...config, headers: { ...(config.headers ?? {}) }, url, method: 'post', data }),
    put: <T,>(url: string, data?: unknown, config: Partial<ApiRequestConfig> = {}) =>
      dispatchWithInterceptors<T>({ ...config, headers: { ...(config.headers ?? {}) }, url, method: 'put', data }),
    patch: <T,>(url: string, data?: unknown, config: Partial<ApiRequestConfig> = {}) =>
      dispatchWithInterceptors<T>({ ...config, headers: { ...(config.headers ?? {}) }, url, method: 'patch', data }),
    getUri: (config: ApiRequestConfig) => buildUrl(API_BASE_URL, config.url ?? '', config.params),
  },
) as ApiClientWithBatchGet;

const SAFE_METHODS = new Set(['get', 'head', 'options']);

const inflightGetRequests = new Map<string, Promise<unknown>>();

// Capture the session boundary at dispatch time. Late responses from a prior
// login/logout cycle must never be consumed by the current UI or trigger refresh.
type SessionBoundConfig = ApiRequestConfig;

function isStaleSessionRequest(config?: ApiRequestConfig): boolean {
  if (!config) return false;
  const bound = config as SessionBoundConfig;
  if (typeof bound.__sessionCleanupVersion === 'number' &&
      bound.__sessionCleanupVersion !== getSessionCleanupVersion()) return true;
  if (typeof bound.__sessionUserId !== 'undefined' &&
      bound.__sessionUserId !== (useAuthStore.getState().user?.id ?? null)) return true;
  return false;
}

function releaseSessionRequest(config?: ApiRequestConfig): void {
  const bound = config as SessionBoundConfig | undefined;
  bound?.__sessionAbortCleanup?.();
  if (bound) bound.__sessionAbortCleanup = undefined;
}


function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, stableValue(item)]),
    );
  }
  return value;
}

function getDedupKey(url: string, config?: Partial<ApiRequestConfig>): string {
  const userId = useAuthStore.getState().user?.id ?? 'anonymous';
  return `${userId}|session:${getSessionCleanupVersion()}|${url}|${JSON.stringify([config?.params instanceof URLSearchParams ? config.params.toString() : stableValue(config?.params ?? null), stableValue(config?.headers ?? null), config?.timeout, config?.skipServerErrorRetry])}|${config?.responseType ?? 'json'}`;
}

const rawGet = apiClient.get.bind(apiClient);

/** RESILIENCE-DEDUP-01: a cancel-style rejection for one caller of a shared
 * in-flight GET. Matches the transport's own cancel shape so React Query and
 * friends treat it exactly like their own abort. */
function newSharedGetCancel(): HttpError {
  return new HttpError('canceled', { code: 'ERR_CANCELED', cancelled: true });
}

/**
 * Attach one caller to a shared in-flight GET. The caller's AbortSignal
 * rejects only that caller's promise — the underlying request keeps running
 * for the other callers and is never cancelled by a single subscriber
 * (React StrictMode unmounts one of two identical mounts within 1–2ms;
 * before this, that abort tore down the request the surviving mount needed,
 * which is how /products/me and /ads/me fired in duplicate pairs).
 */
function attachToSharedGet<T>(
  shared: Promise<ApiResponseWithConfig<T>>,
  signal: AbortSignal | null | undefined,
): Promise<ApiResponseWithConfig<T>> {
  if (!signal) return shared;
  if (signal.aborted) return Promise.reject(newSharedGetCancel());
  return new Promise<ApiResponseWithConfig<T>>((resolve, reject) => {
    const onAbort = () => reject(newSharedGetCancel());
    signal.addEventListener('abort', onAbort, { once: true });
    shared.then(
      (response) => {
        signal.removeEventListener('abort', onAbort);
        if (signal.aborted) reject(newSharedGetCancel());
        else resolve(response);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

apiClient.get = ((url: string, config?: Partial<ApiRequestConfig>) => {
  // Blob downloads are excluded because they are usually user-initiated
  // media actions. Requests carrying an AbortSignal ARE now deduplicated
  // too (RESILIENCE-DEDUP-01): the shared underlying request runs without a
  // caller signal (session cleanup can still abort it), and each caller's
  // signal only detaches that caller via attachToSharedGet.
  const responseType = config?.responseType;
  if (config?.signal?.aborted) return Promise.reject(newSharedGetCancel());
  if (config?.adapter || responseType === 'blob' || responseType === 'arraybuffer') {
    return rawGet(url, config);
  }

  const key = getDedupKey(url, config);
  const existing = inflightGetRequests.get(key);
  if (existing) {
    return attachToSharedGet(existing as Promise<ApiResponseWithConfig<unknown>>, config?.signal) as ReturnType<typeof rawGet>;
  }

  const request = rawGet(url, { ...config, signal: undefined }).finally(() => {
    if (inflightGetRequests.get(key) === request) inflightGetRequests.delete(key);
  });
  inflightGetRequests.set(key, request);
  return attachToSharedGet(request as Promise<ApiResponseWithConfig<unknown>>, config?.signal) as ReturnType<typeof rawGet>;
}) as typeof apiClient.get;

// ── Request interceptor — attach access token + CSRF token ────────
// AXIOS-FETCH-02: same body as the old axios request interceptor, now a
// plain function in the dispatch pipeline (headers are a plain object).
function prepareRequest(config: ApiRequestConfig): ApiRequestConfig {
  recordRequestStarted();
  config.headers = { ...(config.headers ?? {}) };
  const boundConfig = config as SessionBoundConfig;
  boundConfig.__sessionCleanupVersion = getSessionCleanupVersion();
  boundConfig.__sessionUserId = useAuthStore.getState().user?.id ?? null;

  const method = (config.method ?? 'get').toLowerCase();

  // OFFLINE-FIRST MUTATIONS: never reject a write merely because
  // navigator.onLine is false. The browser's Service Worker owns the
  // durable IndexedDB outbox and must receive the request so it can
  // persist the exact method, URL, body, and account scope. Rejecting
  // here bypassed the outbox entirely: edits, favorites, sales actions,
  // and message sends could fail before the Service Worker saw them.
  // When offline, SW handleMutation responds with 202 { queued: true };
  // the response interceptor below converts that into OFFLINE_QUEUED,
  // preventing UI code from falsely claiming the server already changed.

  // Keep defaults above the API Worker's 45s upstream deadline, and give
  // the first recovery probe a bounded 60s window. Keep explicit budgets
  // and the existing adaptive limits for ordinary mutations.
  if (!config.timeout) {
    const path = (config.url ?? '').split('?')[0] ?? '';
    const policyTimeout = getNetworkPolicy().requestTimeoutMs;
    const safeRead = isSafeHttpMethod(method);
    const effectivePolicyTimeout = policyTimeout > 0 ? policyTimeout : (safeRead ? 15_000 : 8_000);
    const warmupBudget = isBackendWarmupSuspected() ? 60_000 : 50_000;
    // VISUAL-BATCH1-03: auth requests are excluded from the warmup budget.
    // /auth/refresh is capped at ~25s: it runs behind a single-flight gate,
    // so a 50-60s budget pinned every waiting request (and the whole app
    // shell) on one hung refresh. A cold-start miss is retried by the
    // refresh backoff instead of holding the gate. Other /auth/* calls keep
    // their fixed 20s. The warmup budget now applies only to non-auth safe
    // reads.
    const isAuthRequest = path.includes('/auth/');
    config.timeout = path.endsWith('/auth/refresh')
      ? 25_000
      : isAuthRequest
        ? 20_000
        : safeRead
          ? Math.max(effectivePolicyTimeout, warmupBudget)
          : effectivePolicyTimeout;

    // FIX WEAK-NET-UPLOAD-02: طلبات الكتابة المتعددة الأجزاء (نشر إعلان/منتج/خدمة،
    // صور الدردشة، الأفاتار...) كانت تأخذ مهلة الكتابة التكيفية (12–25s) مهما كان
    // حجم الصور، فتُقطع على 2G/3G قبل أن يكتمل الرفع. نمدّد المهلة بحسب حجم
    // الملفات الفعلي (لا نخفّضها أبدًا). الكتابة لا تُعاد تلقائيًا، لذلك هذه هي
    // الفرصة الوحيدة لإكمالها دون إنشاء تكرار.
    if (!isSafeHttpMethod(method)) {
      const uploadBytes = formDataFileBytes(config.data);
      if (uploadBytes > 0) {
        config.timeout = computeUploadTimeoutMs(uploadBytes, {
          tier: getNetworkPolicy().tier,
          uploadTimeoutMs: config.timeout,
        });
      }
    }
  }

  // PHASE-1 UX: sample RTT for connection quality indicator
  config.metadata = {
    start: typeof performance !== 'undefined' ? performance.now() : Date.now(),
  };

  // For create operations whose backend already enforces X-Offline-Op-Id,
  // generate the id at the request boundary when the caller did not provide
  // one. The same Axios config is reused by manual retries and SW replay, so
  // the id remains stable and a late server response cannot turn into a
  // duplicate create. We deliberately do not add this header to mutations
  // whose backend has no matching idempotency contract.
  if (supportsOfflineOperationId(method, config.url ?? '')) {
    const headers = config.headers as Record<string, string | undefined>;
    if (!headers[OFFLINE_OP_ID_HEADER] && !headers[OFFLINE_OP_ID_HEADER.toLowerCase()]) {
      headers[OFFLINE_OP_ID_HEADER] = newOfflineOperationId();
    }
  }

  // useAuthStore.getState() is synchronous — safe outside React components.
  const token = useAuthStore.getState().accessToken;
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }

  // PROD-FIX-15: only needed on state-changing requests — matches
  // csrf.middleware.ts's own method allowlist on the backend (GET/HEAD/
  // OPTIONS are exempt there too). Harmless to omit on safe methods,
  // but adding it unconditionally would mean every single GET request
  // pays a document.cookie read for no reason.
  if (!SAFE_METHODS.has(method)) {
    const csrfToken = getCsrfToken();
    if (csrfToken) {
      config.headers['X-CSRF-Token'] = csrfToken;
    }
  }

  // FIX BUG-IMG-CONTENTTYPE-01: apiClient is created with a default
  // 'Content-Type: application/json' header (see axios.create() above).
  // That default is a real, explicitly-set header — not just axios's
  // own internal placeholder — so it survives even for calls that pass
  // a FormData body (ads.api.ts/products.api.ts/service-listings.api.ts's
  // create/addImages, and every avatar/logo/cover upload). Axios only
  // lets the browser generate the correct
  // 'multipart/form-data; boundary=...' header when Content-Type is
  // NOT already set; with the instance default present, requests were
  // going out as 'Content-Type: application/json' with a FormData body,
  // which the backend's multer can't parse as multipart at all — it
  // silently sees zero files (not a parse error), so createAd's
  // IMAGE_REQUIRED check fires even though the user did attach a
  // photo. Deleting it here (only when the body is actually FormData)
  // lets the browser set the real multipart Content-Type/boundary for
  // every upload endpoint in one place, instead of patching each of
  // the ~10 FormData call sites individually.
  if (typeof FormData !== 'undefined' && config.data instanceof FormData) {
    // AXIOS-FETCH-02: headers are a plain object now; the fetch transport
    // only adds application/json for non-FormData bodies, so deleting the
    // header here is sufficient — the browser emits the multipart boundary.
    delete config.headers['Content-Type'];
    delete config.headers['content-type'];
  }

  // Wrap (rather than replace semantically) a caller's signal so session
  // cleanup can abort every request while React Query/callers can still abort
  // their own request independently.
  const callerSignal = config.signal;
  const sessionController = new AbortController();
  const abortFromCaller = () => sessionController.abort();
  if (callerSignal?.aborted) sessionController.abort();
  else callerSignal?.addEventListener?.('abort', abortFromCaller, { once: true });
  const unregister = registerSessionRequest(sessionController);
  boundConfig.__sessionAbortCleanup = () => {
    unregister();
    callerSignal?.removeEventListener?.('abort', abortFromCaller);
  };
  config.signal = sessionController.signal;

  return config;
}


// READ-BATCH: explicit opt-in only.
// Individual GETs keep their normal Axios semantics. Pages/components that have
// several independent reads can call apiClient.batchGet([...]) explicitly.

type BatchResponseItem = {
  status: number;
  body?: unknown;
  error?: string;
  headers?: Record<string, string | string[]>;
};

const MAX_BATCH_GETS = 8;

// AXIOS-FETCH-02: HttpError carrying the same {status, data, headers} shape
// consumers read through errorParser (response.status / response.data).
function makeBatchHttpError(
  item: BatchResponseItem,
  config: ApiRequestConfig,
): HttpError {
  return new HttpError(item.error || `Request failed with status ${item.status}`, {
    code: item.status >= 500 ? 'ERR_BAD_RESPONSE' : 'ERR_BAD_REQUEST',
    config: config as TransportConfig,
    response: {
      data: item.body,
      status: item.status,
      statusText: '',
      headers: (item.headers ?? {}) as Record<string, string>,
    },
  });
}

apiClient.batchGet = async function batchGet<T = unknown>(
  requests: BatchGetRequest[],
): Promise<BatchGetResponse<T>[]> {
  if (requests.length === 0) return [];
  if (requests.length > MAX_BATCH_GETS) {
    throw new Error(`batchGet supports at most ${MAX_BATCH_GETS} requests.`);
  }

  if (requests.length === 1) {
    const single = requests[0]!;
    const response = await apiClient.get<T>(single.url, { params: single.params });
    return [{ data: response.data, status: response.status }];
  }

  const envelope = await apiClient.post<{
    success: boolean;
    data?: { responses: Record<string, BatchResponseItem> };
  }>('/batch', {
    requests: requests.map((request, index) => ({
      id: String(index),
      url: request.url,
      params: request.params,
    })),
  });

  const responses = envelope.data.data?.responses ?? {};

  return Promise.all(
    requests.map(async (request, index) => {
      const item = responses[String(index)];
      if (!item) {
        throw new HttpError('Missing batched response', {
          code: 'ERR_BAD_RESPONSE',
          config: { method: 'GET', url: request.url },
        });
      }

      // Keep 401 on the normal GET path so the existing response interceptor
      // can perform the application's shared refresh flow.
      if (item.status === 401) {
        const response = await apiClient.get<T>(request.url, {
          params: request.params,
        });
        return { data: response.data, status: response.status };
      }

      if (item.status < 200 || item.status >= 300) {
        throw makeBatchHttpError(item, {
          method: 'GET',
          url: request.url,
          params: request.params,
        });
      }

      return {
        data: item.body as T,
        status: item.status,
      };
    }),
  );
};


// ── Response interceptor — silent refresh ─────────────────────────
let isRefreshing  = false;
type QueueItem    = { resolve: (token: string) => void; reject: (err: unknown) => void };
let refreshQueue: QueueItem[] = [];

// FIX REFRESH-QUEUE-LOGOUT: set to true by invalidateRefreshSession()
// when the local session ends (logout / logout-all / password change /
// account deletion). While true, the 401 handler short-circuits to
// rejection instead of firing /auth/refresh — the refresh cookie is
// gone, and a doomed refresh would land in the failure branch below
// and surface a "session expired" toast + hard redirect to /login for
// a user who just clicked Logout. Reset by resumeSession() when a new
// session starts (see useAuthMutations.ts's setAuthCookies).
let sessionRevoked = false;

/**
 * FIX REFRESH-QUEUE-LOGOUT: called from lib/authCleanup.ts's
 * clearSensitiveLocalData, which every session-ending path routes
 * through (useClearLocalSession, useChangePassword, useDeleteAccount).
 * Rejects every request currently parked in refreshQueue so their
 * retry doesn't ship the revoked access token to the server (getting
 * another 401 and re-entering this same refresh path against a
 * refresh cookie that just got deleted), and flips the sessionRevoked
 * flag so any 401 arriving after this point rejects immediately.
 */
export function invalidateRefreshSession(): void {
  sessionRevoked = true;
  const queued = refreshQueue;
  refreshQueue = [];
  for (const item of queued) {
    item.reject(new Error('Session ended — request cancelled'));
  }
}

/**
 * FIX REFRESH-QUEUE-LOGOUT: called from useAuthMutations.ts's
 * setAuthCookies when a new session is established (login/register).
 * Clears the sessionRevoked flag so subsequent 401s resume the normal
 * /auth/refresh path.
 */
export function resumeSession(): void {
  sessionRevoked = false;
  refreshBackoff = null;
}

/**
 * T735 — read accessor for the session-revoked flag. Exported so a
 * caller outside this module's own response interceptor (currently
 * AuthHydrationProvider's mount-time /auth/refresh flow) can check
 * whether a logout ran between the request going out and its response
 * coming back. Without this, a refresh response that resolved AFTER
 * the user clicked Logout would re-establish the session the user just
 * ended — the exact failure T651 fixed inside the interceptor, in a
 * different code path with the same consequence (session leak on a
 * shared device).
 */
export function isSessionRevoked(): boolean {
  return sessionRevoked;
}

function processQueue(error: unknown, token: string | null) {
  refreshQueue.forEach(({ resolve, reject }) =>
    error ? reject(error) : resolve(token!),
  );
  refreshQueue = [];
}

// A healthy gateway or unrelated endpoint may still answer while refresh is
// impaired. Keep its cooldown separate from the origin-wide circuit.
let refreshBackoff: { failures: number; nextAttemptAt: number; error: ReturnType<typeof parseApiError> } | null = null;
type RefreshPromise = ReturnType<typeof import('@/api/auth.api')['authApi']['refresh']>;
let sharedRefreshPromise: RefreshPromise | null = null;

export async function refreshSessionShared(opts?: { bootstrap?: boolean }) {
  if (sharedRefreshPromise) {
    return sharedRefreshPromise;
  }

  sharedRefreshPromise = (async () => {
    // FIX WEB-PENDING-LOGOUT-01: every "restore the session from the cookie"
    // path funnels through here (page-load hydration, the 401 interceptor,
    // the restore-stalled retry). While a server-side logout is still owed
    // the cookie belongs to a session the user ended, so none of them may
    // revive it — hydration finishes the logout first and clears the marker.
    // A plain Error (no HTTP status) is classified as "no verdict on the
    // session" by every caller, so this never signs anyone out by itself.
    if (hasPendingServerLogout()) {
      throw new Error('Server-side logout pending; refusing to restore the session');
    }
    const { authApi } = await import('@/api/auth.api');
    if (refreshBackoff && Date.now() < refreshBackoff.nextAttemptAt) {
      throw refreshBackoff.error;
    }
    const sessionVersion = getSessionCleanupVersion();
    let res: Awaited<RefreshPromise>;
    try {
      res = await authApi.refresh(undefined, opts);
      refreshBackoff = null;
    } catch (error) {
      const parsed = parseApiError(error);
      if (sessionVersion === getSessionCleanupVersion() && !sessionRevoked && !isTransportCancel(error)) {
        if (isDefiniteSessionRejection(error)) {
          refreshBackoff = null;
        } else if (!isDeviceOffline() && (parsed.statusCode === 0 || parsed.statusCode === 408 || parsed.statusCode === 429 || parsed.statusCode >= 500)) {
          const failures = Math.min((refreshBackoff?.failures ?? 0) + 1, 6);
          const delay = Math.max(Math.min(60_000, 3_000 * 2 ** (failures - 1)), (parsed.retryAfterSeconds ?? 0) * 1000);
          refreshBackoff = { failures, nextAttemptAt: Date.now() + delay, error: parsed };
        }
      }
      throw error;
    }

    if (sessionRevoked) {
      throw new Error('Session ended during refresh');
    }

    const { accessToken, expiresIn } = res.data.data!.tokens;

    useAuthStore.getState().setAccessToken(accessToken);
    useAuthStore.getState().setCsrfToken(res.data.data!.csrfToken);
    setCookie(
      'app_access_token',
      accessToken,
      cookieMaxAgeFromExpiresIn(expiresIn),
    );
    setCookie('app_has_session', '1', SESSION_HINT_COOKIE_MAX_AGE);

    return res;
  })().finally(() => {
    sharedRefreshPromise = null;
  });

  return sharedRefreshPromise;
}

// AXIOS-FETCH-02: same fulfilled/rejected bodies as the old axios response
// interceptor, now plain functions in the dispatch pipeline.
function newSessionCancel(message: string): HttpError {
  return new HttpError(message, { code: 'ERR_CANCELED', cancelled: true });
}

async function handleFulfilled(response: ApiResponseWithConfig): Promise<ApiResponseWithConfig> {
    releaseSessionRequest(response.config);
    if (isStaleSessionRequest(response.config)) {
      // This response belongs to an earlier session/account. Treat it as a
      // cancellation so query/mutation consumers cannot commit stale data.
      return Promise.reject(newSessionCancel('Response belongs to a previous session'));
    }
    try {
      const start = (response.config as { metadata?: { start?: number } }).metadata?.start;
      if (typeof start === 'number') {
        const end = typeof performance !== 'undefined' ? performance.now() : Date.now();
        recordRequestTiming(end - start);
      }
      const measuredMs = typeof start === 'number'
        ? ((typeof performance !== 'undefined' ? performance.now() : Date.now()) - start)
        : null;
      if (measuredMs != null && measuredMs >= 80) recordRequestSuccess();
    } catch { /* ignore */ }

    // FIX QUEUE-UX-01: sw.js queues an offline mutation (POST/PUT/PATCH/
    // DELETE it couldn't send) and answers the page with 202
    // {queued: true, message}, precisely so the request doesn't fail
    // silently. But axios treats any 2xx as success, so without this every
    // mutation hook's onSuccess ran as if the operation actually reached
    // the server: "تم نشر الإعلان بنجاح" toasts, redirects to the new
    // resource's page, cache invalidation for data that was never written —
    // for a request that, offline, never left the device. Centralising the
    // fix here (the one place already responsible for cross-cutting
    // response handling, e.g. the 401 refresh flow below) means every
    // existing `onError: (err) => toast.error(parseApiError(err).message)`
    // in every mutation hook picks this up automatically and shows the
    // SW's own honest "queued, will retry" message instead — no per-hook
    // changes needed, and no false success state anywhere in the app.
    const body = response.data as Record<string, unknown> | undefined;
    if (response.status === 202 && body?.queued === true) {
      // FIX QUEUE-BADGE-01: هذه اللحظة الوحيدة بالصفحة التي "تعرف" أن طلبًا
      // جديدًا دخل طابور sw.js — الطابور نفسه (IndexedDB) يُدار بالكامل
      // داخل الـ SW ولا يبعث أي رسالة عند الإضافة (فقط عند QUEUE_REPLAYED).
      // نطلق حدثًا مخصصًا هنا ليقرأه useQueuedRequestCount ويحدّث أي شارة
      // "N بالانتظار" بالواجهة فورًا، بدل انتظار تنقّل المستخدم لصفحة /offline.
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent(QUEUE_UPDATED_EVENT));
      }
      return Promise.reject({
        message:    typeof body.message === 'string' ? body.message : 'لا يوجد اتصال — سيُعاد إرسال العملية تلقائيًا عند عودة الاتصال.',
        statusCode: 202,
        code:       'OFFLINE_QUEUED',
        queued:     true,
      });
    }
    // CACHE-W4: successful mutations resolve invalidation from the canonical
    // URL contract. Only active React Query observers refetch immediately.
    const method = (response.config.method ?? 'get').toLowerCase();
    if (typeof window !== 'undefined' && !['get', 'head', 'options'].includes(method)) {
      // PERF: load the invalidation contract (and queryKeys) lazily — only
      // successful mutations need it, never the first paint.
      const mutationUrl = response.config.url ?? '';
      void import('@/lib/cache/queryCacheInvalidation')
        .then((m) => m.invalidateReactQueryForMutation(getQueryClient(), mutationUrl))
        .catch(() => undefined);
    }
    return response;
}

async function handleRejected(error: HttpError, fallbackConfig?: ApiRequestConfig): Promise<ApiResponseWithConfig> {
    const failedConfig = (error.config ?? fallbackConfig) as SessionBoundConfig | undefined;
    releaseSessionRequest(failedConfig);
    if (isTransportCancel(error)) {
      return Promise.reject(error);
    }
    const circuitOpenError = (error as CircuitOpenError).circuitOpen === true;
    if (isStaleSessionRequest(failedConfig)) {
      // In particular, don't let a late 401 from the previous account start
      // /auth/refresh or trigger the session-expired redirect.
      return Promise.reject(newSessionCancel('Request belongs to a previous session'));
    }
    if ((error as { code?: string } | undefined)?.code !== 'OFFLINE_QUEUED') {
      const start = (error.config as { metadata?: { start?: number } } | undefined)?.metadata?.start;
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const duration = typeof start === 'number' ? Math.max(0, now - start) : undefined;
      recordRequestFailure(duration, isNetworkFailure(error) ? 'network' : 'http');
      const rawCode = (error.response?.data as { code?: unknown } | undefined)?.code;
      if (typeof rawCode === 'string') recordRequestErrorCode(rawCode);
    }
    const original = error.config as ApiRequestConfig | undefined;
    // Headers are always set by prepareRequest before dispatch; guard for
    // replay paths that pass a hand-built config.
    if (original) original.headers = original.headers ?? {};

    // Last-resort outbox path for a mutation that failed before a controlling
    // Service Worker could return its normal 202 { queued: true } response.
    // This is deliberately after OFFLINE_QUEUED/stale-session checks and only
    // runs for transport failures or the SW's explicit queue-storage failure;
    // ordinary validation/permission errors are never converted into queued work.
    const methodForFallback = (original?.method ?? 'get').toLowerCase();
    const responseCode = (error.response?.data as { code?: unknown } | undefined)?.code;
    const queueFallbackEligible = Boolean(
      original &&
      !SAFE_METHODS.has(methodForFallback) &&
      (isNetworkFailure(error) || (error.response?.status === 503 && responseCode === 'QUEUE_STORE_FAILED')) &&
      responseCode !== 'QUEUE_BODY_TOO_LARGE' &&
      !original.url?.includes('/auth/')
    );
    if (queueFallbackEligible && original) {
      const userId = useAuthStore.getState().user?.id ?? null;
      try {
        // AXIOS-FETCH-02: headers are a plain object (no AxiosHeaders.toJSON).
        const headerObject: Record<string, unknown> = { ...(original.headers ?? {}) };
        const operationHeader = String(
          headerObject['X-Offline-Op-Id'] ?? headerObject['x-offline-op-id'] ?? '',
        ) || null;
        const { enqueueOfflineMutationFallback } = await import('@/lib/offlineQueue');
        const queued = await enqueueOfflineMutationFallback({
          url: apiClient.getUri(original),
          method: methodForFallback,
          headers: headerObject,
          body: original.data,
          ownerUserId: userId,
          needsAuth: Boolean(useAuthStore.getState().accessToken),
          needsCsrf: !SAFE_METHODS.has(methodForFallback),
          operationId: operationHeader,
        });
        if (!queued.queued && queued.reason === 'body-too-large' && typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('marketplat:local-error', {
            detail: { key: 'offline-queue', reason: 'body-too-large' },
          }));
        }
        if (queued.queued) {
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent(QUEUE_UPDATED_EVENT));
          }
          return Promise.reject({
            message: 'تعذّر الوصول إلى الشبكة؛ حُفظت العملية محليًا وستُرسل عند عودة الاتصال.',
            statusCode: 202,
            code: 'OFFLINE_QUEUED',
            queued: true,
            operationId: queued.operationId,
          });
        }
      } catch (queueError) {
        console.warn('[queue] page-side mutation fallback failed:', queueError);
      }
    }

    // If both the Service Worker and page fallback could not persist the
    // mutation because the origin quota is full, tell the user explicitly.
    // Do this only after fallback has had a chance to save it successfully.
    if (
      queueFallbackEligible && original &&
      error.response?.status === 503 && responseCode === 'QUEUE_STORE_FAILED' &&
      (error.response?.data as { reason?: unknown } | undefined)?.reason === 'quota'
    ) {
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('marketplat:local-error', {
          detail: { key: 'offline-queue', reason: 'quota' },
        }));
      }
    }

    // A full queue is a distinct, actionable failure: the SW has deliberately
    // preserved existing pending/failed entries and rejected this new mutation.
    // Do not retry into the page fallback here, because that would bypass the
    // shared queue capacity guard and create inconsistent limits between stores.
    if (responseCode === 'QUEUE_LIMIT_EXCEEDED' && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('marketplat:local-error', {
        detail: { key: 'offline-queue', reason: 'queue-full' },
      }));
    }

    // Oversized offline mutations are not persisted by the Service Worker.
    // Tell the user explicitly; never imply a local draft was saved.
    if (responseCode === 'QUEUE_BODY_TOO_LARGE' && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('marketplat:local-error', {
        detail: { key: 'offline-queue', reason: 'body-too-large' },
      }));
    }

    // Phase 2: automatically retry only safe/idempotent HTTP methods.
    // Mutations are intentionally excluded: a client-side timeout does not
    // prove that the server failed to commit the mutation. Supported create
    // flows already carry X-Offline-Op-Id for server-side idempotency.
    const skipServerErrorRetry = Boolean(
      (original as (typeof original & { skipServerErrorRetry?: boolean }) | undefined)?.skipServerErrorRetry,
    );
    const retryableStatus = isRetryableHttpStatus(error.response?.status) &&
      !(skipServerErrorRetry && error.response?.status === 500);
    // RESILIENCE-CIRCUIT-01: never auto-retry the breaker's own fail-fast
    // rejection — the next real attempt happens when the breaker admits a
    // probe, driven by the caller's own retry surfaces.
    const requestTimedOut = error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT';
    if (!circuitOpenError && !requestTimedOut && original && isSafeHttpMethod(original.method) && (isNetworkFailure(error) || retryableStatus)) {
      const policy = getNetworkPolicy();
      const maxRetries = getMaxAutoRetries(policy.tier, error.response?.status);
      const attempt = Number(original[NETWORK_RETRY_MARKER] ?? 0);
      if (attempt < maxRetries && !isTransportCancel(error)) {
        original[NETWORK_RETRY_MARKER] = attempt + 1;
        recordRequestRetry();
        // COLD-START-01: tell the UI the server is waking up instead of silently waiting.
        if (typeof window !== 'undefined' && isColdStartStatus(error.response?.status)) {
          window.dispatchEvent(new CustomEvent('marketplat:server-waking'));
        }
        await new Promise<void>((resolve) => setTimeout(resolve, getRetryDelayMs(attempt + 1, parseRetryAfterMs(error.response?.headers?.['retry-after']))));
        if (original.signal?.aborted) return Promise.reject(parseForRequest(error, original));
        return apiClient(original);
      }
    }

    const isRefreshCall = original?.url?.includes('/auth/refresh');
    // BUG-FIX: a wrong email/password on /auth/login (and a rejected
    // /auth/register, e.g. duplicate email) also returns 401 —
    // see auth.service.ts's UnauthorizedError('Invalid email or
    // password', 'INVALID_CREDENTIALS'). Before this check, that 401
    // was indistinguishable here from a real expired-session 401, so
    // every wrong-password attempt on the login form triggered this
    // same silent-refresh path: a doomed /auth/refresh call (no
    // session exists yet to refresh), which itself then failed and
    // fell into the catch block below — clearing cookies, showing the
    // wrong toast ("انتهت جلستك" / "your session expired", which makes
    // no sense for someone who was never logged in), and hard-
    // redirecting via window.location.href back to /login after 1.2s.
    // That hard navigation is what looked like "the page refreshes
    // every time I type the wrong password" — it also wiped whatever
    // the user had already typed into the form. LoginForm/RegisterForm
    // already handle their own 401s via useLogin/useRegister's onError
    // (a toast with the real "invalid email or password" message, no
    // navigation) — this exclusion lets that existing handling run
    // instead of the session-refresh path hijacking it.
    const isAuthEntryCall = original?.url?.includes('/auth/login') || original?.url?.includes('/auth/register');

    // FIX CSRF-403-REFRESH-01: backend's csrfProtection answers 403
    // ("Invalid or missing CSRF token") when the browser still holds the
    // csrfToken cookie but this page's in-memory copy is empty/stale —
    // e.g. a request fired right after an offline → online transition
    // (offline visual session) or before AuthHydrationProvider's
    // /auth/refresh finished. Without this, offline-draft publishing
    // treated that 403 as a *permanent* rejection and parked the draft
    // in the terminal "failed / needs manual review" state. /auth/refresh
    // is CSRF-exempt and re-issues the token, so route this case through
    // the same refresh-and-replay path below as a 401 (the replay strips
    // the stale X-CSRF-Token so the interceptor re-attaches the fresh one).
    const rawBody = error.response?.data as { message?: unknown } | undefined;
    const isCsrfRejection =
      error.response?.status === 403 &&
      typeof rawBody?.message === 'string' &&
      /csrf/i.test(rawBody.message);

    if (
      (error.response?.status !== 401 && !isCsrfRejection) ||
      // Some synthetic/cancelled errors do not carry Axios config.
      // Keep the guard explicit so refresh handling never dereferences
      // an absent request config.
      !original ||
      original._retry ||
      isRefreshCall ||
      isAuthEntryCall
    ) {
      return Promise.reject(parseForRequest(error, original));
    }

    // FIX REFRESH-QUEUE-LOGOUT: if the session was just ended, don't
    // even try /auth/refresh. See sessionRevoked's own comment.
    if (sessionRevoked) {
      return Promise.reject(parseForRequest(error, original));
    }

    // FIX AUTH-401-STORM-01: بلا accessToken والجهاز أوفلاين — لا تُحاول
    // refresh (سيفشل شبكة) ولا logout. ارفض بهدوء؛ الـ UI يعتمد على الكاش.
    const currentToken = useAuthStore.getState().accessToken;
    if (
      !currentToken &&
      typeof navigator !== 'undefined' &&
      isDeviceOffline()
    ) {
      return Promise.reject(parseForRequest(error, original));
    }

    if (isRefreshing) {
      return new Promise<ApiResponseWithConfig>((resolve, reject) => {
        refreshQueue.push({
          resolve: (token) => {
            original.headers!.Authorization = `Bearer ${token}`;
            // BUG-FIX CSRF-01: `original` is the axios config object from
            // BEFORE the 401 — its X-CSRF-Token header was set by the
            // request interceptor using whatever `csrfToken` cookie
            // existed at that time. setCsrfCookie() (authCookies.ts)
            // issues a brand-new random token on every /auth/refresh
            // success, so by the time this queued request replays, the
            // browser's actual csrfToken cookie has already rotated out
            // from under the header baked into `original`. Deleting it
            // here forces the request interceptor to re-read
            // document.cookie fresh (see getCsrfToken()) instead of
            // resending the now-stale value — axios does not re-run
            // interceptors on a manually re-invoked config object with
            // headers already set, so this has to be done explicitly.
            delete original.headers!['X-CSRF-Token'];
            resolve(apiClient(original));
          },
          reject,
        });
      });
    }

    original._retry = true;
    isRefreshing    = true;
    // SW-FIX-REFRESH-RACE: capture the access token before the refresh
    // call. If a concurrent refresh (another tab / SW queue replay /
    // an earlier F5 whose request is still on the wire) wins the
    // rotation race while ours is in flight, the store will show a NEW
    // token when we land in the catch block below — that's our signal
    // to retry the original request with that token instead of treating
    // the 401 as a session end.
    const tokenBeforeRefresh = useAuthStore.getState().accessToken;

    try {
      // PROD-FIX-15: no longer reads a refreshToken from the auth
      // store — there isn't one to read anymore. The httpOnly cookie
      // the browser already holds is sent automatically by
      // withCredentials:true above; the backend reads it directly
      // (see auth.controller.ts's refresh handler) rather than
      // expecting it in the request body.
      //
      // Lazy import breaks the circular dependency:
      // authApi → client → authApi would be circular at module load time,
      // but importing it here (inside the interceptor callback) is safe because
      // the module is already fully initialised by the time any 401 fires.
      const res = await refreshSessionShared();

      // T651 — invalidateRefreshSession() (logout / logout-all /
      // password change / account deletion) sets sessionRevoked and
      // rejects refreshQueue, but it CANNOT cancel an already in-flight
      // authApi.refresh(). Without this check, that pending refresh
      // completes successfully and re-establishes the session the user
      // just ended: setAccessToken restores the in-memory token,
      // setCookie('app_access_token') + setCookie('app_has_session')
      // restore the middleware-visible cookies. sessionRevoked stays
      // true (so the NEXT 401 short-circuits as intended), but the
      // user looks authenticated — a real security issue on a shared
      // device. Discard the refresh result and reject instead.
      if (sessionRevoked) {
        processQueue(new Error('Session ended during refresh'), null);
        return Promise.reject(parseForRequest(error, original));
      }

      const { accessToken: newAccess, expiresIn } = res.data.data!.tokens;

      useAuthStore.getState().setAccessToken(newAccess);
      // CROSS-ORIGIN-CSRF-FIX: capture the fresh csrfToken from the
      // refresh response body — see lib/csrf.ts's header comment for
      // why this in-memory value (not document.cookie) is now the
      // primary source getCsrfToken() reads from.
      useAuthStore.getState().setCsrfToken(res.data.data!.csrfToken);
      // FIX AUTH-03: previously only AuthHydrationProvider/useAuthMutations
      // wrote the app_access_token cookie (at login/initial hydration).
      // A silent refresh updated the in-memory token but left the cookie's
      // own 14-min max-age ticking down independently, so middleware.ts
      // could see an expired cookie and redirect a still-authenticated
      // user to /login even though their access token was valid and had
      // just been refreshed. Re-set the cookie on every silent refresh too.
      // FIX BUG-06: derives from the backend's own tokens.expiresIn
      // instead of the old fixed AUTH_COOKIE_MAX_AGE constant.
      setCookie('app_access_token', newAccess, cookieMaxAgeFromExpiresIn(expiresIn));
      // AUDIT-FIX C-1: re-assert the session hint too, same reasoning as
      // AuthHydrationProvider's own refresh success path — the backend
      // already refreshed its own copy via Set-Cookie on this same
      // /auth/refresh response.
      setCookie('app_has_session', '1', SESSION_HINT_COOKIE_MAX_AGE);
      processQueue(null, newAccess);

      original.headers!.Authorization = `Bearer ${newAccess}`;
      // BUG-FIX CSRF-01: same stale-header problem as the queued-request
      // path above — the refresh that just succeeded also rotated the
      // csrfToken cookie via setCsrfCookie(), so the X-CSRF-Token this
      // original request was built with is now the old value. Strip it
      // so the request interceptor re-attaches the current cookie value.
      delete original.headers!['X-CSRF-Token'];
      return apiClient(original);
    } catch (refreshError) {
      processQueue(refreshError, null);

      // FIX AUTH-OFFLINE-01 / AUTH-OFFLINE-SESSION-01:
      // فشل التجديد بدون رد من السيرفر (انقطاع نت، DNS، timeout) أو والجهاز
      // أوفلاين صراحةً ≠ جلسة منتهية. لا نسجّل خروجًا ولا نحوّل لـ/login.
      // فقط رفض حقيقي من الباك-إند (HTTP status) ينهي الجلسة.
      const parsedRefreshError = parseApiError(refreshError);
      // statusCode === 0 means network error (no HTTP response from server).
      // isDeviceOffline() means explicitly offline.
      // Any other statusCode (including 401, 403, 500) means the backend
      // responded — that is a real session rejection, not an offline event.
      const offlineOrNoResponse =
        parsedRefreshError.statusCode === 0 ||
        isDeviceOffline();

      if (offlineOrNoResponse) {
        return Promise.reject(parsedRefreshError);
      }

      // FIX AUTH-REFRESH-TRANSIENT-01: the comment above used to claim that
      // ANY HTTP status from /auth/refresh (500 included) is a real session
      // rejection. It is not: only 401/403 are a verdict on the session
      // (see lib/authRestoreError.ts — the same rule AuthHydrationProvider,
      // useAuthRestoreRetry and the mobile app already follow, and the
      // backend's own refresh handler deliberately keeps the cookies on
      // anything but a 401). A 502/503/504 (cold start, deploy, Redis blip)
      // or 429 used to fall through to logout() + a full local data wipe +
      // a hard redirect to /login for a perfectly valid session. Reject the
      // original request instead and keep the session; the next request
      // retries the refresh once the server answers again.
      if (!isDefiniteSessionRejection(refreshError)) {
        return Promise.reject(parsedRefreshError);
      }

      // FIX REFRESH-QUEUE-LOGOUT: if the user already logged out while
      // this refresh was in flight, don't redundantly log them out
      // again or surface a "session expired" toast + hard redirect
      // they didn't ask for. Just reject.
      if (!useAuthStore.getState().isAuthenticated) {
        return Promise.reject(parseForRequest(error, original));
      }

      // SW-FIX-REFRESH-RACE: before treating this 401 as a session end,
      // check whether a concurrent refresh won the rotation race.
      //
      // Cause: the backend rotates the refreshToken cookie atomically
      // (rotation-in-Redis). When two refresh requests are in flight at
      // the same time — rapid F5 reloads, a second tab, the SW's queue
      // replay, or AuthHydrationProvider racing the 401 interceptor —
      // one wins and rotates, the other sees TOKEN_MISMATCH (401).
      // With no retry the loser treats it as "session expired" and
      // logs the user out on every rapid refresh. Reported symptom:
      // F5 × 5 → logout.
      //
      // Fix strategy (cheap, no cross-context lock needed):
      //   1. Wait ~700ms — enough for the winner's Set-Cookie to land
      //      in the browser's cookie jar.
      //   2. Re-read the store: if a concurrent refresh succeeded, the
      //      store now has a NEW access token — replay the original
      //      request with it (no second network round-trip needed).
      //   3. Otherwise retry /auth/refresh ourselves with the (now
      //      freshly rotated) cookie. If it succeeds → continue.
      //   4. Only if the retry ALSO 401s do we treat it as a real end.
      await new Promise((r) => setTimeout(r, 700));

      const liveToken = useAuthStore.getState().accessToken;
      if (liveToken && liveToken !== tokenBeforeRefresh) {
        original.headers!.Authorization = `Bearer ${liveToken}`;
        delete original.headers!['X-CSRF-Token'];
        return apiClient(original);
      }

      try {
        const retryRes = await refreshSessionShared();
        if (sessionRevoked) {
          return Promise.reject(parseForRequest(error, original));
        }
        const { accessToken: retryAccess, expiresIn: retryExp } = retryRes.data.data!.tokens;
        useAuthStore.getState().setAccessToken(retryAccess);
        useAuthStore.getState().setCsrfToken(retryRes.data.data!.csrfToken);
        setCookie('app_access_token', retryAccess, cookieMaxAgeFromExpiresIn(retryExp));
        setCookie('app_has_session', '1', SESSION_HINT_COOKIE_MAX_AGE);
        processQueue(null, retryAccess);
        original.headers!.Authorization = `Bearer ${retryAccess}`;
        delete original.headers!['X-CSRF-Token'];
        return apiClient(original);
      } catch (retryError) {
        // FIX AUTH-REFRESH-TRANSIENT-01: the retry's own failure must be
        // classified too. A network error / 5xx / 429 here is still not a
        // verdict on the session — only a second 401/403 is.
        if (!isDefiniteSessionRejection(retryError)) {
          return Promise.reject(parseApiError(retryError));
        }
        // Retry also definitively rejected — fall through to real logout.
      }

      useAuthStore.getState().logout();
      // FIX AUTH-401-CLEANUP: نفس التنظيف الشامل الذي يفعله logout العادي
      // (انظر useAuthMutations.ts). بدونه: بيانات المستخدم السابق
      // (offline-lists، offline-json، notifications، messages-store،
      // كاش SW) تبقى على الجهاز بعد انتهاء الجلسة → تسريب فعلي على أي
      // جهاز مشترك يسجّل عليه حساب آخر بعده. هذا مسار مستقل عن
      // useLogout (يُطلَق من response interceptor، ليس mutation)، فيجب
      // أن يمسح بنفسه بدل الاعتماد على أن useLogout سيتولى الأمر.
      clearSensitiveLocalData();
      // AUDIT-FIX C-1: clear the session hint too — the refresh
      // genuinely failed (session revoked, expired, or backend
      // disagrees for any reason), so leaving a stale '1' behind would
      // make middleware assume a session still exists on the very next
      // full-page navigation this triggers below.
      deleteCookie('app_has_session');

      if (typeof window !== 'undefined') {
        // UX-FIX P0-1: previously redirected instantly with zero feedback,
        // silently discarding any unsaved form state (e.g. a long ad draft).
        // Show a toast first, then give it a brief moment to actually be
        // seen before the hard navigation tears the page down.
        // PERF: sonner is loaded on demand (this is the only static use in
        // the API client). Failure to load must never block the redirect.
        void import('sonner')
          .then(({ toast }) => toast.error('انتهت جلستك، الرجاء تسجيل الدخول مجددًا'))
          .catch(() => undefined);

        const from = encodeURIComponent(
          window.location.pathname + window.location.search,
        );
        // UX-FIX P0-2: `reason=session_expired` lets the login page (and
        // LoginForm) distinguish "you were logged out" from an ordinary
        // visit, instead of only ever using `from` for the post-login
        // redirect target.
        setTimeout(() => {
          window.location.href = `/login?from=${from}&reason=session_expired`;
        }, 1200);
      }

      return Promise.reject(parseForRequest(error, original));
    } finally {
      isRefreshing = false;
    }
}
