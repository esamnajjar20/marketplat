/**
 * __tests__/unit/lib/offlineDraftPublisher.test.ts
 * OFFLINE-DRAFT-PUBLISH-01: republishes pending drafts after reconnect —
 * user scoping (T690), SW-queue handoff (STALE-QUEUE-HANDOFF-01),
 * per-kind payload shaping, permanent-4xx handling
 * (DRAFT-PUBLISH-PERMANENT-4XX) and the internal sync mutex.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AdDraft } from '@/lib/offlineAdDrafts';

// ── Controllable module state ────────────────────────────────────
let offline = false;
let storeUser: { id: string } | null = { id: 'u1' };
let drafts: AdDraft[] = [];
let queueAges = new Map<string, number>();
const postMessage = vi.fn();

const adsCreate = vi.fn(async () => ({}));
const adsUpdate = vi.fn(async () => ({}));
const productsCreate = vi.fn(async () => ({}));
const productsUpdate = vi.fn(async () => ({}));
const servicesCreate = vi.fn(async () => ({}));
const servicesUpdate = vi.fn(async () => ({}));
const requestsCreateWithImages = vi.fn(async () => ({}));
const listAdDrafts = vi.fn(async () => drafts);
const deleteAdDraft = vi.fn(async () => {});
const saveAdDraft = vi.fn(async () => {});
const publishFilesToFiles = vi.fn(async (files: unknown[]) => files.map(() => 'FILE'));

vi.mock('@/lib/swReady', () => ({
  getActiveSW: vi.fn(async () => ({ active: { postMessage } })),
}));
vi.mock('@/store/auth.store', () => ({
  useAuthStore: { getState: () => ({ user: storeUser }) },
}));
vi.mock('@/api/ads.api', () => ({ adsApi: { create: adsCreate, update: adsUpdate } }));
vi.mock('@/api/products.api', () => ({ productsApi: { create: productsCreate, update: productsUpdate } }));
vi.mock('@/api/service-listings.api', () => ({ serviceListingsApi: { create: servicesCreate, update: servicesUpdate } }));
vi.mock('@/api/requests.api', () => ({ requestsApi: { createWithImages: requestsCreateWithImages } }));
vi.mock('@/lib/offlineAdDrafts', () => ({
  listAdDrafts, deleteAdDraft, saveAdDraft, publishFilesToFiles,
}));
vi.mock('@/lib/offlineQueue', () => ({
  listQueuedOperationsWithAge: vi.fn(async () => queueAges),
}));
vi.mock('@/lib/errorParser', () => ({
  parseApiError: (e: unknown) =>
    (e as { parsed?: { statusCode: number; message: string; code?: string } }).parsed
    ?? { statusCode: 0, message: String(e), code: undefined },
}));
vi.mock('@/lib/isNetworkLikeFailure', () => ({
  isNetworkLikeFailure: (p: { statusCode: number }) => p.statusCode === 0,
}));
vi.mock('@/lib/offlineError', () => ({ isDeviceOffline: () => offline }));

type Mod = typeof import('@/lib/offlineDraftPublisher');
const fresh = async (): Promise<Mod> => {
  vi.resetModules();
  return import('@/lib/offlineDraftPublisher');
};

const draft = (over: Record<string, unknown> = {}): AdDraft => ({
  id: 'd1',
  mode: 'create',
  kind: 'ad',
  payload: { title: 'إعلان تجريبي' },
  status: 'pending_sync',
  userId: 'u1',
  publishRetryCount: 0,
  ...over,
} as unknown as AdDraft);

const apiError = (statusCode: number, message = 'خطأ') =>
  Object.assign(new Error(message), { parsed: { statusCode, message, code: 'ERR' } });

beforeEach(() => {
  offline = false;
  storeUser = { id: 'u1' };
  drafts = [];
  queueAges = new Map();
  for (const fn of [adsCreate, adsUpdate, productsCreate, productsUpdate, servicesCreate,
    servicesUpdate, requestsCreateWithImages, deleteAdDraft, saveAdDraft, postMessage]) {
    fn.mockClear();
  }
  listAdDrafts.mockClear();
  publishFilesToFiles.mockClear();
});

describe('entry guards', () => {
  it('does nothing while the device is offline', async () => {
    offline = true;
    drafts = [draft()];
    const mod = await fresh();
    expect(await mod.syncPendingOfflineDrafts()).toEqual({ sent: 0, failed: 0, skipped: 0 });
    expect(listAdDrafts).not.toHaveBeenCalled();
  });

  it('bails out when nobody is logged in — a guest must never publish another user\'s drafts', async () => {
    storeUser = null;
    drafts = [draft()];
    const mod = await fresh();
    expect(await mod.syncPendingOfflineDrafts()).toEqual({ sent: 0, failed: 0, skipped: 0 });
    expect(listAdDrafts).not.toHaveBeenCalled();
    expect(adsCreate).not.toHaveBeenCalled();
  });

  it('scopes the draft list to the current store user by default', async () => {
    const mod = await fresh();
    await mod.syncPendingOfflineDrafts();
    expect(listAdDrafts).toHaveBeenCalledWith('u1');
  });

  it('honours an explicit userId override', async () => {
    const mod = await fresh();
    await mod.syncPendingOfflineDrafts({ userId: 'other-user' });
    expect(listAdDrafts).toHaveBeenCalledWith('other-user');
  });
});

describe('candidate selection', () => {
  it('publishes pending_sync drafts and failed drafts under the retry cap only', async () => {
    drafts = [
      draft({ id: 'p', status: 'pending_sync' }),
      draft({ id: 'f1', status: 'failed', publishRetryCount: 2 }),
      draft({ id: 'f2', status: 'failed', publishRetryCount: 5 }),
      draft({ id: 's', status: 'synced' }),
    ];
    const mod = await fresh();
    const res = await mod.syncPendingOfflineDrafts();
    expect(res).toEqual({ sent: 2, failed: 0, skipped: 0 });
    expect(adsCreate).toHaveBeenCalledTimes(2);
  });

  it('excludes failed drafts entirely when includeFailed is false', async () => {
    drafts = [draft({ id: 'f', status: 'failed', publishRetryCount: 1 })];
    const mod = await fresh();
    const res = await mod.syncPendingOfflineDrafts({ includeFailed: false });
    expect(res).toEqual({ sent: 0, failed: 0, skipped: 0 });
    expect(adsCreate).not.toHaveBeenCalled();
  });

  it('marks a draft with incomplete publishFiles as failed without calling the API', async () => {
    drafts = [draft({ id: 'inc', publishFilesIncomplete: true })];
    const mod = await fresh();
    const res = await mod.syncPendingOfflineDrafts();
    expect(res.failed).toBe(1);
    expect(adsCreate).not.toHaveBeenCalled();
    expect(saveAdDraft).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'inc', status: 'failed' }),
    );
  });

  it('skips a draft whose operationId is fresh in the SW queue', async () => {
    drafts = [draft({ id: 'q', operationId: 'op-1' })];
    queueAges = new Map([['op-1', Date.now() - 10_000]]);
    const mod = await fresh();
    const res = await mod.syncPendingOfflineDrafts();
    expect(res).toEqual({ sent: 0, failed: 0, skipped: 1 });
    expect(adsCreate).not.toHaveBeenCalled();
  });

  it('takes over a draft whose SW queue entry is stale (older than 60s)', async () => {
    drafts = [draft({ id: 'q2', operationId: 'op-2' })];
    queueAges = new Map([['op-2', Date.now() - 61_000]]);
    const mod = await fresh();
    const res = await mod.syncPendingOfflineDrafts();
    expect(res.sent).toBe(1);
    expect(adsCreate).toHaveBeenCalledTimes(1);
  });
});

describe('payload shaping per kind', () => {
  it('creates an ad with defaults: city fallback, trimmed storeId, images from publishFiles', async () => {
    drafts = [draft({
      payload: { title: 'ت', description: 5, price: '120', storeId: '  store-9  ' },
      publishFiles: [{ name: 'a.jpg' }, { name: 'b.jpg' }],
    })];
    const mod = await fresh();
    await mod.syncPendingOfflineDrafts();
    expect(publishFilesToFiles).toHaveBeenCalledTimes(1);
    expect(adsCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'ت', description: '5', city: 'غير محدد', price: 120,
        storeId: 'store-9', images: ['FILE', 'FILE'],
      }),
      undefined,
      undefined,
    );
    expect(deleteAdDraft).toHaveBeenCalledWith('d1');
  });

  it('omits storeId and images when absent', async () => {
    drafts = [draft({ payload: { title: 'ت', city: 'رام الله' } })];
    const mod = await fresh();
    await mod.syncPendingOfflineDrafts();
    const [payload] = adsCreate.mock.calls[0] as unknown as [Record<string, unknown>];
    expect(payload).not.toHaveProperty('storeId');
    expect(payload.images).toBeUndefined();
    expect(payload.city).toBe('رام الله');
  });

  it('creates a product with a numeric price defaulting to 0', async () => {
    drafts = [draft({ kind: 'product', payload: { categoryId: 'c1', name: 'منتج' } })];
    const mod = await fresh();
    await mod.syncPendingOfflineDrafts();
    expect(productsCreate).toHaveBeenCalledWith(
      expect.objectContaining({ categoryId: 'c1', name: 'منتج', price: 0, images: [] }),
      undefined,
      undefined,
    );
  });

  it('creates a service listing with NEGOTIABLE / AT_PROVIDER defaults', async () => {
    drafts = [draft({ kind: 'service', payload: { serviceTypeId: 's1', categoryId: 'c1', title: 'خدمة' } })];
    const mod = await fresh();
    await mod.syncPendingOfflineDrafts();
    expect(servicesCreate).toHaveBeenCalledWith(
      expect.objectContaining({ pricingType: 'NEGOTIABLE', serviceLocation: 'AT_PROVIDER' }),
      undefined,
      undefined,
    );
  });

  it('creates an open request via createWithImages with the preserved files and operationId', async () => {
    drafts = [draft({
      kind: 'open-request', operationId: 'op-req',
      payload: { categoryId: 'c1', title: 'طلب' },
      publishFiles: [{ name: 'x.png' }],
    })];
    const mod = await fresh();
    await mod.syncPendingOfflineDrafts();
    expect(requestsCreateWithImages).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'SERVICE', categoryId: 'c1', title: 'طلب' }),
      ['FILE'],
      'op-req',
    );
  });

  it('skips an unknown kind', async () => {
    drafts = [draft({ kind: 'mystery' })];
    const mod = await fresh();
    const res = await mod.syncPendingOfflineDrafts();
    expect(res.skipped).toBe(1);
    expect(deleteAdDraft).not.toHaveBeenCalled();
  });

  it('skips edit-mode drafts without a remoteAdId', async () => {
    drafts = [draft({ mode: 'edit', remoteAdId: undefined })];
    const mod = await fresh();
    const res = await mod.syncPendingOfflineDrafts();
    expect(res.skipped).toBe(1);
    expect(adsUpdate).not.toHaveBeenCalled();
  });

  it('updates an existing ad in edit mode and deletes the draft afterwards', async () => {
    drafts = [draft({
      mode: 'edit', remoteAdId: 'ad-77', operationId: 'op-edit',
      payload: { title: 'جديد', price: '55', city: '' },
    })];
    const mod = await fresh();
    const res = await mod.syncPendingOfflineDrafts();
    expect(res.sent).toBe(1);
    expect(adsUpdate).toHaveBeenCalledWith(
      'ad-77',
      expect.objectContaining({ title: 'جديد', price: 55, city: undefined }),
      'op-edit',
    );
    expect(deleteAdDraft).toHaveBeenCalledWith('d1');
  });

  it('updates a product in edit mode', async () => {
    drafts = [draft({
      mode: 'edit', kind: 'product', remoteAdId: 'p-1',
      payload: { name: 'اسم', price: 10 },
    })];
    const mod = await fresh();
    const res = await mod.syncPendingOfflineDrafts();
    expect(res.sent).toBe(1);
    expect(productsUpdate).toHaveBeenCalledWith(
      'p-1',
      expect.objectContaining({ name: 'اسم', price: 10 }),
      undefined,
    );
  });
});

describe('failure handling', () => {
  it('increments the retry counter on a transient failure and keeps the draft', async () => {
    drafts = [draft({ id: 't1', publishRetryCount: 1, operationId: 'op-t' })];
    adsCreate.mockRejectedValueOnce(apiError(503, 'Service Unavailable'));
    const mod = await fresh();
    const res = await mod.syncPendingOfflineDrafts();
    expect(res.failed).toBe(1);
    expect(saveAdDraft).toHaveBeenCalledWith(
      expect.objectContaining({ id: 't1', status: 'failed', publishRetryCount: 2 }),
    );
    expect(deleteAdDraft).not.toHaveBeenCalled();
    expect(postMessage).not.toHaveBeenCalled();
  });

  it('marks a permanent 4xx as terminal, discards the SW queue entry and stops retrying', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    drafts = [draft({ id: 'perm', operationId: 'op-dead', publishRetryCount: 0 })];
    adsCreate.mockRejectedValueOnce(apiError(422, 'بيانات غير صالحة'));
    const mod = await fresh();
    const res = await mod.syncPendingOfflineDrafts();
    expect(res.failed).toBe(1);
    expect(saveAdDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'perm', status: 'failed', publishRetryCount: 5,
        lastError: expect.stringContaining('422'),
        lastErrorStatus: 422,
      }),
    );
    expect(postMessage).toHaveBeenCalledWith({
      type: 'DISCARD_QUEUE_ITEM_BY_OP_ID', operationId: 'op-dead',
    });
    warn.mockRestore();
  });

  it('treats 429 as transient, not permanent', async () => {
    drafts = [draft({ id: 'rl', publishRetryCount: 0 })];
    adsCreate.mockRejectedValueOnce(apiError(429, 'rate limited'));
    const mod = await fresh();
    await mod.syncPendingOfflineDrafts();
    expect(saveAdDraft).toHaveBeenCalledWith(
      expect.objectContaining({ publishRetryCount: 1 }),
    );
    expect(postMessage).not.toHaveBeenCalled();
  });

  it('a permanent failure without an operationId skips the SW discard', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    drafts = [draft({ id: 'np', operationId: undefined })];
    adsCreate.mockRejectedValueOnce(apiError(400, 'bad request'));
    const mod = await fresh();
    await mod.syncPendingOfflineDrafts();
    expect(postMessage).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('mutex', () => {
  it('concurrent calls share one in-flight sync', async () => {
    drafts = [draft()];
    const mod = await fresh();
    const [a, b] = await Promise.all([
      mod.syncPendingOfflineDrafts(),
      mod.syncPendingOfflineDrafts(),
    ]);
    expect(a).toEqual(b);
    expect(listAdDrafts).toHaveBeenCalledTimes(1);
  });
});
