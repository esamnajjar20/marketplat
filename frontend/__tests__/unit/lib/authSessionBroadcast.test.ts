/**
 * __tests__/unit/lib/authSessionBroadcast.test.ts
 * Cross-tab SESSION_ENDED signal: BroadcastChannel delivery, the self-tab
 * nonce filter (logout must not bounce the initiating tab to
 * "session expired"), the storage-event fallback and unsubscribe cleanup.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

type Handler = (e: { data: unknown }) => void;

class FakeBroadcastChannel {
  static registry = new Map<string, Set<FakeBroadcastChannel>>();
  private handlers = new Set<Handler>();
  closed = false;
  constructor(public name: string) {
    if (!FakeBroadcastChannel.registry.has(name)) FakeBroadcastChannel.registry.set(name, new Set());
    FakeBroadcastChannel.registry.get(name)!.add(this);
  }
  addEventListener(_: string, fn: Handler) { this.handlers.add(fn); }
  removeEventListener(_: string, fn: Handler) { this.handlers.delete(fn); }
  postMessage(data: unknown) {
    // Real channels deliver to every OTHER channel object on the name,
    // including others in the same tab.
    for (const peer of FakeBroadcastChannel.registry.get(this.name) ?? []) {
      if (peer !== this && !peer.closed) peer.handlers.forEach((h) => h({ data }));
    }
  }
  close() {
    this.closed = true;
    FakeBroadcastChannel.registry.get(this.name)?.delete(this);
  }
}

type Mod = typeof import('@/lib/authSessionBroadcast');
const fresh = async (): Promise<Mod> => {
  vi.resetModules();
  return import('@/lib/authSessionBroadcast');
};

beforeEach(() => {
  FakeBroadcastChannel.registry = new Map();
  vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel);
});
afterEach(() => vi.unstubAllGlobals());

describe('publishSessionEnded + subscribeToSessionEnded', () => {
  it('delivers the event to other tabs with the user id', async () => {
    const tabA = await fresh();
    const tabB = await fresh(); // separate module instance = separate tab
    const seen: Array<{ userId: string | null }> = [];
    const unsubscribe = tabA.subscribeToSessionEnded((e) => seen.push(e));
    tabB.publishSessionEnded('user-9');
    expect(seen).toHaveLength(1);
    expect(seen[0].userId).toBe('user-9');
    unsubscribe();
  });

  it('ignores the event in the tab that published it (nonce filter)', async () => {
    const mod = await fresh();
    const seen: unknown[] = [];
    // Same module instance = same tab: the subscriber shares ownNonces.
    mod.subscribeToSessionEnded((e) => seen.push(e));
    mod.publishSessionEnded(null);
    expect(seen).toHaveLength(0);
  });

  it('delivers a foreign-tab event even after a self event was filtered', async () => {
    const tabA = await fresh();
    const tabB = await fresh();
    const seen: unknown[] = [];
    tabA.subscribeToSessionEnded((e) => seen.push(e));
    tabA.publishSessionEnded(null); // self → filtered
    tabB.publishSessionEnded('other'); // foreign tab → delivered
    expect(seen).toHaveLength(1);
    expect((seen[0] as { userId: string }).userId).toBe('other');
  });

  it('drops messages of other types', async () => {
    const mod = await fresh();
    const seen: unknown[] = [];
    mod.subscribeToSessionEnded((e) => seen.push(e));
    const foreign = new FakeBroadcastChannel('marketplat-auth-session');
    foreign.postMessage({ type: 'SOMETHING_ELSE', nonce: 'n' });
    foreign.postMessage(null);
    foreign.close();
    expect(seen).toHaveLength(0);
  });

  it('unsubscribe stops delivery and closes the channel', async () => {
    const mod = await fresh();
    const seen: unknown[] = [];
    const unsubscribe = mod.subscribeToSessionEnded((e) => seen.push(e));
    unsubscribe();
    const foreign = new FakeBroadcastChannel('marketplat-auth-session');
    foreign.postMessage({ type: 'SESSION_ENDED', userId: 'u', nonce: 'x' });
    foreign.close();
    expect(seen).toHaveLength(0);
  });

  it('delivers through the storage-event fallback', async () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    const mod = await fresh();
    const seen: Array<{ userId: string | null }> = [];
    mod.subscribeToSessionEnded((e) => seen.push(e));
    window.dispatchEvent(new StorageEvent('storage', {
      key: 'marketplat:auth-session-event',
      newValue: JSON.stringify({ type: 'SESSION_ENDED', userId: 'u2', nonce: 'n2' }),
    }));
    expect(seen).toHaveLength(1);
    expect(seen[0].userId).toBe('u2');
  });

  it('ignores malformed storage events and unrelated keys', async () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    const mod = await fresh();
    const seen: unknown[] = [];
    mod.subscribeToSessionEnded((e) => seen.push(e));
    window.dispatchEvent(new StorageEvent('storage', { key: 'marketplat:auth-session-event', newValue: 'not-json' }));
    window.dispatchEvent(new StorageEvent('storage', { key: 'other-key', newValue: '{}' }));
    window.dispatchEvent(new StorageEvent('storage', { key: 'marketplat:auth-session-event', newValue: null }));
    expect(seen).toHaveLength(0);
  });

  it('publish still works without BroadcastChannel (storage pulse only)', async () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    const mod = await fresh();
    expect(() => mod.publishSessionEnded('u1')).not.toThrow();
    expect(localStorage.getItem('marketplat:auth-session-event')).toBeNull();
  });
});
