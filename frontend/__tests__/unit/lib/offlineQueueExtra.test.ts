/**
 * Complements offlineQueue.test.ts: failure classification helpers, SW message
 * senders (retry/discard/cancel/operation retry/network hint/clear), and the
 * queued-operation listings (owner filtering, failed/cancelled exclusion).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const sw = vi.hoisted(() => ({ active: null as null | { postMessage: ReturnType<typeof vi.fn> } }));
vi.mock('@/lib/swReady', () => ({
  getActiveSW: vi.fn(async () => (sw.active ? { active: sw.active } : null)),
}));
vi.mock('@/lib/offlineUserScope', () => ({ getCurrentOfflineUserId: vi.fn(() => 'user-a') }));

import {
  isConflictFailure, describeQueueFailure, getQueueFailureGuidance, queueFailureAction,
  retryFailedRequest, discardFailedRequest, retryQueuedOperation, cancelQueuedOperation,
  syncQueueNetworkHint, listQueuedOperationIds, listQueuedOperationsWithAge,
  getQueuedRequestCounts, listFailedRequests, clearOfflineQueue, QUEUE_EVENT_TYPES,
  type QueuedRequestSummary,
} from '@/lib/offlineQueue';

const item = (status?: number, message?: string): QueuedRequestSummary => ({
  id: 1, url: '/api/v1/ads', method: 'POST', queuedAt: 1, status: 'failed',
  lastError: status === undefined ? undefined : { status, message },
});

type Req = { result: unknown; error: unknown; onsuccess: (() => void) | null; onerror: (() => void) | null; onupgradeneeded: (() => void) | null };

function mockDb(rows: unknown[]) {
  const mk = (result: unknown): Req => ({ result, error: null, onsuccess: null, onerror: null, onupgradeneeded: null });
  const getAllReq = mk(rows);
  const store = { getAll: vi.fn(() => { setTimeout(() => getAllReq.onsuccess?.(), 0); return getAllReq; }), clear: vi.fn() };
  const tx: Record<string, unknown> = { objectStore: () => store, oncomplete: null, onerror: null, onabort: null };
  const db = {
    objectStoreNames: { contains: () => true },
    transaction: vi.fn(() => { setTimeout(() => (tx.oncomplete as (() => void) | null)?.(), 0); return tx; }),
    close: vi.fn(),
  };
  const openReq = mk(db);
  Object.defineProperty(globalThis, 'indexedDB', {
    value: { open: vi.fn(() => { setTimeout(() => openReq.onsuccess?.(), 0); return openReq; }) },
    configurable: true, writable: true,
  });
  return { db, store };
}

const origIdb = globalThis.indexedDB;
beforeEach(() => {
  sw.active = { postMessage: vi.fn() };
  Object.defineProperty(navigator, 'serviceWorker', {
    value: { addEventListener: vi.fn(), removeEventListener: vi.fn() }, configurable: true,
  });
});
afterEach(() => {
  Object.defineProperty(globalThis, 'indexedDB', { value: origIdb, configurable: true, writable: true });
  vi.restoreAllMocks();
});

describe('failure classification', () => {
  it.each([[409, true], [412, true], [422, true], [403, true], [404, true], [410, true], [500, false], [429, false], [undefined, false]])(
    'isConflictFailure(%s) = %s', (s, expected) => {
      expect(isConflictFailure(item(s as number | undefined))).toBe(expected);
    });

  it.each([409, 412, 422, 403, 404, 410, 429, 500, 418])('describeQueueFailure(%s) prefers the server message', (s) => {
    expect(describeQueueFailure(item(s, 'custom'))).toBe('custom');
  });
  it.each([409, 422, 403, 404, 410, 429, 503, 418, undefined])('describeQueueFailure(%s) has a non-empty default', (s) => {
    expect(describeQueueFailure(item(s as number | undefined)).length).toBeGreaterThan(3);
  });
  it('describeQueueFailure(418) includes the status', () => {
    expect(describeQueueFailure(item(418))).toContain('418');
  });

  it.each([
    [401, 'session'], [409, 'conflict'], [412, 'conflict'], [422, 'invalid-data'], [403, 'permission'],
    [404, 'missing'], [410, 'missing'], [429, 'rate-limit'], [502, 'server'], [418, 'client'], [undefined, 'unknown'],
  ])('guidance for %s is %s', (s, cat) => {
    const g = getQueueFailureGuidance(item(s as number | undefined));
    expect(g.category).toBe(cat);
    expect(g.title).toBeTruthy();
    expect(g.nextStep).toBeTruthy();
  });

  it.each([
    [422, 'edit'], [403, 'none'], [404, 'discard'], [410, 'discard'], [409, 'edit'], [412, 'edit'],
    [500, 'retry'], [429, 'retry'], [418, 'discard'], [undefined, 'retry'],
  ])('suggested action for %s is %s', (s, action) => {
    expect(queueFailureAction(item(s as number | undefined))).toBe(action);
  });

  it('exposes the SW event names the UI listens to', () => {
    expect(QUEUE_EVENT_TYPES).toContain('QUEUE_REPLAYED');
    expect(QUEUE_EVENT_TYPES).toHaveLength(5);
  });
});

describe('SW message senders', () => {
  it('retry/discard post the id and owner; invalid ids are ignored', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await retryFailedRequest(7);
    await discardFailedRequest(8);
    expect(sw.active!.postMessage).toHaveBeenCalledWith({ type: 'RETRY_QUEUE_ITEM', id: 7, ownerUserId: 'user-a' });
    expect(sw.active!.postMessage).toHaveBeenCalledWith({ type: 'DISCARD_QUEUE_ITEM', id: 8, ownerUserId: 'user-a' });
    sw.active!.postMessage.mockClear();
    await retryFailedRequest(0);
    await retryFailedRequest(1.5);
    await discardFailedRequest(-1);
    expect(sw.active!.postMessage).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(3);
  });

  it('cancelQueuedOperation posts only with an operation id', async () => {
    await cancelQueuedOperation('');
    expect(sw.active!.postMessage).not.toHaveBeenCalled();
    await cancelQueuedOperation('op1');
    expect(sw.active!.postMessage).toHaveBeenCalledWith({ type: 'CANCEL_QUEUE_OPERATION', operationId: 'op1', ownerUserId: 'user-a' });
  });

  it('retryQueuedOperation resolves from the SW reply channel', async () => {
    expect(await retryQueuedOperation('')).toBe(false);
    sw.active!.postMessage.mockImplementation((_m: unknown, ports: MessagePort[]) => {
      ports[0].postMessage({ found: true });
    });
    // port2 is transferred; the reply goes through port2 -> port1.onmessage
    expect(await retryQueuedOperation('op1')).toBe(true);
  });

  it('retryQueuedOperation is false when there is no active worker', async () => {
    sw.active = null;
    expect(await retryQueuedOperation('op1')).toBe(false);
  });

  it('syncQueueNetworkHint forwards the policy and never throws', async () => {
    await syncQueueNetworkHint({ tier: 'slow', queueConcurrency: 1 });
    expect(sw.active!.postMessage).toHaveBeenCalledWith({ type: 'NETWORK_POLICY_UPDATE', tier: 'slow', queueConcurrency: 1 });
    sw.active!.postMessage.mockImplementation(() => { throw new Error('x'); });
    await expect(syncQueueNetworkHint({ tier: 'fast', queueConcurrency: 4 })).resolves.toBeUndefined();
  });
});

describe('queue listings', () => {
  const rows = [
    { id: 1, url: 'http://x.test/api/v1/ads', method: 'POST', queuedAt: 30, status: 'pending', operationId: 'op-a', ownerUserId: 'user-a' },
    { id: 2, url: 'http://x.test/api/v1/ads', method: 'POST', queuedAt: 20, status: 'failed', operationId: 'op-b', ownerUserId: 'user-a', lastError: { status: 422 } },
    { id: 3, url: 'http://x.test/api/v1/ads', method: 'POST', queuedAt: 10, status: 'cancelled', operationId: 'op-c', ownerUserId: 'user-a' },
    { id: 4, url: 'http://x.test/api/v1/ads', method: 'POST', queuedAt: 40, status: 'pending', operationId: 'op-d', ownerUserId: 'user-b' },
    { id: 5, url: 'http://x.test/api/v1/conversations/c1/messages', method: 'POST', queuedAt: 5, status: 'failed', ownerUserId: 'user-a' },
    { id: 6, url: 'http://x.test/api/v1/ads', method: 'POST', queuedAt: 1, status: 'failed', ownerUserId: 'user-a' },
  ];

  it('listQueuedOperationIds keeps only this user\'s pending operations', async () => {
    mockDb(rows);
    expect([...(await listQueuedOperationIds())]).toEqual(['op-a']);
  });

  it('listQueuedOperationsWithAge maps operation id to queuedAt', async () => {
    mockDb(rows);
    const map = await listQueuedOperationsWithAge();
    expect(map.get('op-a')).toBe(30);
    expect(map.size).toBe(1);
  });

  it('both listings fall back to empty when IndexedDB fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    Object.defineProperty(globalThis, 'indexedDB', { value: undefined, configurable: true, writable: true });
    expect((await listQueuedOperationIds()).size).toBe(0);
    expect((await listQueuedOperationsWithAge()).size).toBe(0);
  });

  it('getQueuedRequestCounts splits pending vs failed for the current owner', async () => {
    mockDb(rows);
    expect(await getQueuedRequestCounts()).toEqual({ pending: 1, failed: 4 });
  });

  it('listFailedRequests hides chat messages and other owners, oldest first', async () => {
    mockDb(rows);
    const failed = await listFailedRequests();
    expect(failed.map((f) => f.id)).toEqual([6, 2]);
    expect(failed[1].lastError).toEqual({ status: 422 });
  });
});

describe('clearOfflineQueue', () => {
  it('clears directly when the SW is unavailable', async () => {
    sw.active = null;
    const { store, db } = mockDb([]);
    await clearOfflineQueue();
    expect(store.clear).toHaveBeenCalled();
    expect(db.close).toHaveBeenCalled();
  });

  it('clears directly when there is no serviceWorker API', async () => {
    // @ts-expect-error remove for this test
    delete (navigator as unknown as Record<string, unknown>).serviceWorker;
    const { store } = mockDb([]);
    await clearOfflineQueue();
    expect(store.clear).toHaveBeenCalled();
  });

  it('resolves when the SW acknowledges QUEUE_CLEARED', async () => {
    let handler: ((e: MessageEvent) => void) | undefined;
    Object.defineProperty(navigator, 'serviceWorker', {
      value: { addEventListener: (_t: string, h: (e: MessageEvent) => void) => { handler = h; }, removeEventListener: vi.fn() },
      configurable: true,
    });
    const p = clearOfflineQueue();
    await vi.waitFor(() => expect(sw.active!.postMessage).toHaveBeenCalledWith({ type: 'CLEAR_QUEUE' }));
    handler!({ data: { type: 'QUEUE_CLEARED' } } as MessageEvent);
    await expect(p).resolves.toBeUndefined();
  });

  it('falls back to a direct clear when the SW reports failure', async () => {
    let handler: ((e: MessageEvent) => void) | undefined;
    Object.defineProperty(navigator, 'serviceWorker', {
      value: { addEventListener: (_t: string, h: (e: MessageEvent) => void) => { handler = h; }, removeEventListener: vi.fn() },
      configurable: true,
    });
    const { store } = mockDb([]);
    const p = clearOfflineQueue();
    await vi.waitFor(() => expect(sw.active!.postMessage).toHaveBeenCalled());
    handler!({ data: { type: 'QUEUE_CLEAR_FAILED' } } as MessageEvent);
    await p;
    expect(store.clear).toHaveBeenCalled();
  });
});
