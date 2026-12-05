/**
 * __tests__/unit/lib/offlineMessagesStore.test.ts
 *
 * اختبارات IndexedDB لمخزن الرسائل دون اتصال.
 * تستخدم fake-indexeddb إن وُجدت، وإلا polyfill خفيف مبني على Map.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { ConversationListItem, Message } from '@/types/conversation.types';

// ── Minimal IndexedDB polyfill (no extra dependency required) ─────
type StoreData = Map<IDBValidKey, unknown>;

function installMemoryIndexedDB() {
  const dbs = new Map<string, Map<string, StoreData>>();

  class MemRequest<T> implements Partial<IDBRequest<T>> {
    result!: T;
    error: DOMException | null = null;
    onsuccess: ((this: IDBRequest<T>, ev: Event) => unknown) | null = null;
    onerror: ((this: IDBRequest<T>, ev: Event) => unknown) | null = null;
    readyState: IDBRequestReadyState = 'pending';
    resolve(value: T) {
      this.result = value;
      this.readyState = 'done';
      // @ts-expect-error -- stale test typing, tracked as test-type debt (was non-blocking in CI)
      queueMicrotask(() => this.onsuccess?.call(this as IDBRequest<T>, {} as Event));
    }
    reject(err: DOMException) {
      this.error = err;
      this.readyState = 'done';
      // @ts-expect-error -- stale test typing, tracked as test-type debt (was non-blocking in CI)
      queueMicrotask(() => this.onerror?.call(this as IDBRequest<T>, {} as Event));
    }
  }

  class MemStore {
    constructor(private data: StoreData) {}
    put(value: unknown, key?: IDBValidKey) {
      const req = new MemRequest<IDBValidKey>();
      const k =
        key ??
        ((value as { id?: string; conversationId?: string; key?: string }).id ??
          (value as { conversationId?: string }).conversationId ??
          (value as { key?: string }).key);
      this.data.set(k as IDBValidKey, value);
      req.resolve(k as IDBValidKey);
      return req as unknown as IDBRequest<IDBValidKey>;
    }
    get(key: IDBValidKey) {
      const req = new MemRequest<unknown>();
      req.resolve(this.data.get(key));
      return req as unknown as IDBRequest<unknown>;
    }
    getAll() {
      const req = new MemRequest<unknown[]>();
      req.resolve([...this.data.values()]);
      return req as unknown as IDBRequest<unknown[]>;
    }
    delete(key: IDBValidKey) {
      const req = new MemRequest<undefined>();
      this.data.delete(key);
      req.resolve(undefined);
      return req as unknown as IDBRequest<undefined>;
    }
    clear() {
      const req = new MemRequest<undefined>();
      this.data.clear();
      req.resolve(undefined);
      return req as unknown as IDBRequest<undefined>;
    }
  }

  class MemTx {
    oncomplete: (() => void) | null = null;
    onerror: (() => void) | null = null;
    error: DOMException | null = null;
    private stores: Map<string, MemStore>;
    constructor(stores: Map<string, MemStore>) {
      this.stores = stores;
      setTimeout(() => this.oncomplete?.(), 0);
    }
    objectStore(name: string) {
      return this.stores.get(name)!;
    }
  }

  class MemDB {
    objectStoreNames: { contains: (n: string) => boolean };
    private stores: Map<string, StoreData>;
    constructor(stores: Map<string, StoreData>) {
      this.stores = stores;
      this.objectStoreNames = {
        contains: (n: string) => stores.has(n),
      };
    }
    createObjectStore(name: string) {
      if (!this.stores.has(name)) this.stores.set(name, new Map());
      return new MemStore(this.stores.get(name)!);
    }
    transaction(storeNames: string | string[], _mode?: IDBTransactionMode) {
      const names = Array.isArray(storeNames) ? storeNames : [storeNames];
      const map = new Map<string, MemStore>();
      for (const n of names) {
        if (!this.stores.has(n)) this.stores.set(n, new Map());
        map.set(n, new MemStore(this.stores.get(n)!));
      }
      return new MemTx(map) as unknown as IDBTransaction;
    }
  }

  const indexedDB = {
    open(name: string, _version?: number) {
      const req = new MemRequest<MemDB>() as MemRequest<MemDB> & {
        onupgradeneeded: ((this: IDBOpenDBRequest, ev: IDBVersionChangeEvent) => unknown) | null;
      };
      if (!dbs.has(name)) dbs.set(name, new Map());
      const stores = dbs.get(name)!;
      const db = new MemDB(stores);
      req.result = db;
      // macrotask so production code can assign onupgradeneeded/onsuccess
      // after open() returns (queueMicrotask races → hung promises/timeouts)
      setTimeout(() => {
        const upgradeTargets = ['conversations', 'messages', 'meta'];
        const needsUpgrade = upgradeTargets.some((s) => !stores.has(s));
        if (needsUpgrade) {
          for (const s of upgradeTargets) {
            if (!stores.has(s)) db.createObjectStore(s);
          }
          req.onupgradeneeded?.call(
            req as unknown as IDBOpenDBRequest,
            {} as IDBVersionChangeEvent,
          );
        }
        req.resolve(db);
      }, 0);
      return req as unknown as IDBOpenDBRequest;
    },
  };

  vi.stubGlobal('indexedDB', indexedDB);
  return () => {
    dbs.clear();
    vi.unstubAllGlobals();
  };
}

describe('offlineMessagesStore', () => {
  let cleanup: () => void;

  beforeEach(async () => {
    cleanup = installMemoryIndexedDB();
    // dynamic import after IDB is stubbed so openDb sees the polyfill
    vi.resetModules();
  });

  afterEach(() => {
    cleanup();
  });

  it('saves and reads conversations list including empty array', async () => {
    const {
      saveConversationsList,
      getConversationsList,
    } = await import('@/lib/offlineMessagesStore');

    const sample = [
      {
        id: 'c1',
        adId: null,
        serviceRequestId: null,
        buyerId: 'b1',
        sellerId: 's1',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        ad: null,
        serviceRequest: null,
        buyer: { id: 'b1', name: 'Buyer', avatarUrl: null },
        seller: { id: 's1', name: 'Seller', avatarUrl: null },
        unreadCount: 1,
        lastMessage: null,
      },
    ] as ConversationListItem[];

    await saveConversationsList(sample);
    const got = await getConversationsList();
    expect(got).toHaveLength(1);
    expect(got[0].id).toBe('c1');

    // empty list must clear previous data ()
    await saveConversationsList([]);
    const empty = await getConversationsList();
    expect(empty).toHaveLength(0);
  });

  it('saves and reads messages per conversation including empty', async () => {
    const {
      saveMessagesForConversation,
      getMessagesForConversation,
    } = await import('@/lib/offlineMessagesStore');

    const msgs = [
      {
        id: 'm1',
        conversationId: 'c1',
        senderId: 'b1',
        body: 'hello',
        readAt: null,
        deletedAt: null,
        createdAt: '2026-01-01T00:00:00Z',
      },
    ] as Message[];

    await saveMessagesForConversation('c1', msgs);
    const got = await getMessagesForConversation('c1');
    expect(got).toHaveLength(1);
    expect(got![0].body).toBe('hello');

    await saveMessagesForConversation('c1', []);
    const cleared = await getMessagesForConversation('c1');
    expect(cleared).toEqual([]);
  });

  it('preserves SSE read receipts and deletion tombstones when stale REST pages are saved', async () => {
    const {
      saveMessagesForConversation,
      getMessagesForConversation,
      markCachedMessagesRead,
      markCachedMessageDeleted,
    } = await import('@/lib/offlineMessagesStore');
    const base: Message = {
      id: 'm-state', conversationId: 'c-state', senderId: 's1', body: 'original',
      imageUrl: 'https://cdn.example/image', audioUrl: null, fileUrl: null,
      fileName: null, fileMimeType: null, fileSize: null,
      readAt: null, deletedAt: null, createdAt: '2026-01-01T00:00:00Z',
    };

    await saveMessagesForConversation('c-state', [base]);
    await markCachedMessagesRead('c-state', ['m-state'], '2026-01-01T00:01:00Z');
    await saveMessagesForConversation('c-state', [base]);
    expect((await getMessagesForConversation('c-state'))?.[0].readAt).toBe('2026-01-01T00:01:00Z');

    await markCachedMessageDeleted('c-state', 'm-state', '2026-01-01T00:02:00Z');
    await saveMessagesForConversation('c-state', [base]);
    const cached = (await getMessagesForConversation('c-state'))?.[0];
    expect(cached).toEqual(expect.objectContaining({
      body: '', imageUrl: null, fileUrl: null, fileName: null,
      deletedAt: '2026-01-01T00:02:00Z', readAt: '2026-01-01T00:01:00Z',
    }));
  });


  it('does not resurrect a deleted message when a replayed new-message event is cached', async () => {
    const {
      saveMessagesForConversation,
      getMessagesForConversation,
      markCachedMessageDeleted,
      upsertCachedMessage,
    } = await import('@/lib/offlineMessagesStore');
    const original: Message = {
      id: 'm-replay', conversationId: 'c-replay', senderId: 's1', body: 'private text',
      imageUrl: null, audioUrl: null, fileUrl: 'https://cdn.example/private.pdf',
      fileName: 'private.pdf', fileMimeType: 'application/pdf', fileSize: 100,
      readAt: null, deletedAt: null, createdAt: '2026-01-01T00:00:00Z',
    };

    await saveMessagesForConversation('c-replay', [original]);
    await markCachedMessageDeleted('c-replay', 'm-replay', '2026-01-01T00:02:00Z');
    await upsertCachedMessage('c-replay', original);

    expect((await getMessagesForConversation('c-replay'))?.[0]).toEqual(expect.objectContaining({
      body: '', fileUrl: null, fileName: null, fileMimeType: null, fileSize: null,
      deletedAt: '2026-01-01T00:02:00Z',
    }));
  });


  it('purges a deleted conversation from both offline list and message history', async () => {
    const {
      saveConversationsList,
      saveMessagesForConversation,
      getConversationsList,
      getMessagesForConversation,
      removeCachedConversation,
    } = await import('@/lib/offlineMessagesStore');
    const conversation = {
      id: 'c-remove', buyerId: 'b1', sellerId: 's1', createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z', ad: null, serviceRequest: null,
      buyer: { id: 'b1', name: 'Buyer', avatarUrl: null },
      seller: { id: 's1', name: 'Seller', avatarUrl: null }, unreadCount: 0, lastMessage: null,
    } as ConversationListItem;
    const message: Message = {
      id: 'm-remove', conversationId: 'c-remove', senderId: 's1', body: 'cached',
      imageUrl: null, audioUrl: null, fileUrl: null, readAt: null, deletedAt: null,
      createdAt: '2026-01-01T00:00:00Z',
    };
    await saveConversationsList([conversation]);
    await saveMessagesForConversation('c-remove', [message]);

    await removeCachedConversation('c-remove');

    expect(await getConversationsList()).toEqual([]);
    expect(await getMessagesForConversation('c-remove')).toBeNull();
  });

  it('persists and clears unread count via clearOfflineMessagesStore', async () => {
    const {
      saveUnreadConversationCount,
      getUnreadConversationCount,
      clearOfflineMessagesStore,
    } = await import('@/lib/offlineMessagesStore');

    await saveUnreadConversationCount(7);
    expect(await getUnreadConversationCount()).toBe(7);

    await clearOfflineMessagesStore();
    expect(await getUnreadConversationCount()).toBeNull();
  });
});
